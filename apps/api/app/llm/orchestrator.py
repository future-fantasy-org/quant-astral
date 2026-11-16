"""Agent tool-loop orchestrator: real LLM path + deterministic offline fallback."""
from __future__ import annotations

import json
import time
from typing import Any, Callable, Optional

from ..core import synthetic_market as mkt
from ..core.config import COST_LLM_CALL
from ..core.envelope import ApiError
from ..engine.validator import validate_factor_code, validate_strategy_code
from ..llm import client, offline
from ..llm.templates import STRATEGY_DOC, STRATEGY_EXAMPLE
from ..models.db import db
from ..services import assets_service, chat_service as cs, runs_service, skill_service


class Cancelled(Exception):
    pass


def _chk_cancel(run_id: str) -> None:
    if cs.cancel_requested(run_id):
        raise Cancelled()


# ---------------------------------------------------------------- run context

class RunCtx:
    def __init__(self, row, opts: dict):
        self.run_id = row["id"]
        self.conversation_id = row["conversation_id"]
        self.user_id = row["user_id"]
        self.user = {"id": row["user_id"]}
        self.input = row["input"] or ""
        self.approval_mode = row["approval_mode"] or "ask"
        self.skill_ids = opts.get("skill_ids") or []
        self.active_strategy_id = opts.get("active_strategy_id")
        self.active_factor_id = opts.get("active_factor_id")
        self.template_id = opts.get("template_id")
        self.translate_ctx = opts.get("translate_ctx")
        self.provider = "offline"
        self.message_id = opts.get("output_message_id") or cs.output_message_id(self.run_id)

    # ---- part helpers -------------------------------------------------
    def text(self, text: str) -> None:
        part = cs.add_part(self.run_id, self.message_id, "text", "text/plain", "done", text,
                           {"provider": self.provider})
        cs.append_text(self.run_id, self.message_id, part["part_id"], "")

    def card(self, type_: str, data: dict) -> None:
        cs.add_part(self.run_id, self.message_id, "card", type_, "done", "", data)

    def activity(self, tool: str, args: dict) -> str:
        part = cs.add_part(self.run_id, self.message_id, "activity", f"activity/{tool}", "running", "",
                           {"tool": tool, "args": args})
        return part["part_id"]

    def activity_done(self, part_id: str, tool: str, args: dict, result_summary: str, ok: bool = True) -> None:
        cs.update_part(self.run_id, self.message_id, part_id, status=("done" if ok else "failed"),
                       data={"tool": tool, "args": args, "result_summary": result_summary})


# ---------------------------------------------------------------- approval gate

def _approve(ctx: RunCtx, action: str, target: str, payload: dict, summary: str) -> str:
    if ctx.approval_mode == "auto":
        return "approved"
    aid = cs.create_approval(ctx.run_id, action, payload, summary)
    cs.emit(ctx.run_id, "approval_required", {"approval_id": aid, "action": action, "target": target, "summary": summary})
    part = cs.add_part(ctx.run_id, ctx.message_id, "approval", f"approval/{action}", "pending", "",
                       {"approval_id": aid, "action": action, "target": target, "summary": summary})
    st = cs.wait_approval(ctx.run_id, aid)
    cs.update_part(ctx.run_id, ctx.message_id, part["part_id"], status=st,
                   data={"approval_id": aid, "action": action, "target": target, "summary": summary, "result": st})
    if st == "expired":
        raise Cancelled()
    return st


# ---------------------------------------------------------------- tools

def tool_validate_code(ctx: RunCtx, args: dict) -> dict:
    code = args.get("code") or ""
    if args.get("code_type") or args.get("asset_type") == "factor":
        v = validate_factor_code(code, args.get("code_type") or "formula", args.get("market") or "stock")
    else:
        v = validate_strategy_code(code, args.get("market") or "stock", args.get("reference_market") or "stock")
    return {"ok": v["ok"], "errors": v["errors"], "code_hash": v["code_hash"],
            "summary": "校验通过" if v["ok"] else f"校验未通过：{v['errors'][0]['message'] if v['errors'] else '未知错误'}"}


def tool_create_strategy(ctx: RunCtx, args: dict) -> dict:
    draft = args.get("draft") or {}
    name = (draft.get("name") or "Agent 生成策略").strip()[:60]
    market = draft.get("market") or "stock"
    reference = draft.get("reference_market") or ("futures" if market == "futures" else "stock")
    code = draft.get("code") or ""
    v = validate_strategy_code(code, market, reference)
    if not v["ok"]:
        return {"ok": False, "errors": v["errors"], "summary": "生成的策略代码未通过校验，未创建"}
    st = _approve(ctx, "strategy_create", "strategy", {**draft, "market": market, "reference_market": reference},
                  f"创建策略「{name}」（{market}/{reference}），代码已通过校验")
    if st != "approved":
        return {"ok": False, "summary": f"用户{ '拒绝' if st == 'rejected' else '未批准'}创建策略「{name}」"}
    s = assets_service.create_strategy(ctx.user_id, name, draft.get("description") or "", market, reference, code)
    assets_service.link_artifact(ctx.conversation_id, "strategy", s["id"])
    ctx.card("card/strategy", {"asset_type": "strategy", "id": s["id"], "name": s["name"],
                               "market": market, "reference_market": reference,
                               "entry": f"/strategies/{s['id']}", "code_hash": v["code_hash"]})
    runs_service.audit(ctx.user_id, "agent.create_strategy", s["id"], name)
    return {"ok": True, "strategy_id": s["id"], "name": s["name"], "summary": f"策略「{name}」已创建（id={s['id']}）"}


def tool_edit_strategy(ctx: RunCtx, args: dict) -> dict:
    sid = args.get("strategy_id") or ctx.active_strategy_id
    row = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (sid, ctx.user_id)) if sid else None
    if not row:
        return {"ok": False, "summary": "策略不存在"}
    code = args.get("code", row["code"])
    v = validate_strategy_code(code, row["market"], row["reference_market"])
    if not v["ok"]:
        return {"ok": False, "errors": v["errors"], "summary": "新代码未通过校验，未修改"}
    st = _approve(ctx, "strategy_edit", f"strategy:{sid}", {"strategy_id": sid, "code": code},
                  f"修改策略「{row['name']}」代码（修订 {row['revision']} → {row['revision'] + 1}）")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准修改"}
    with db.tx() as conn:
        conn.execute("UPDATE strategies SET code=?, revision=revision+1, updated_at=? WHERE id=?",
                     (code, runs_service.now(), sid))
    return {"ok": True, "strategy_id": sid, "revision": row["revision"] + 1, "summary": f"策略「{row['name']}」已更新"}


def _wait_engine_run(ctx: RunCtx, run_id: str, timeout: float = 180.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        row = db.one("SELECT status, metrics, error FROM runs WHERE id=?", (run_id,))
        if row and row["status"] in ("succeeded", "failed", "cancelled"):
            return {"status": row["status"], "metrics": runs_service.uj(row["metrics"]), "error": row["error"]}
        _chk_cancel(ctx.run_id)
        time.sleep(0.5)
    return {"status": "timeout", "metrics": None, "error": "等待超时"}


def tool_run_backtest(ctx: RunCtx, args: dict) -> dict:
    sid = args.get("strategy_id") or ctx.active_strategy_id
    row = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (sid, ctx.user_id)) if sid else None
    if not row:
        return {"ok": False, "summary": "策略不存在"}
    st = _approve(ctx, "run_backtest", f"strategy:{sid}", {"strategy_id": sid},
                  f"对策略「{row['name']}」发起回测（消耗 {runs_service.COST_BACKTEST} 算力）")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准回测"}
    sub = runs_service.submit_backtest(ctx.user, sid, None, None, conversation_id=ctx.conversation_id)
    ctx.card("card/run", {"run_type": "backtest", "run_id": sub["run_id"], "strategy_id": sid,
                          "status": "queued", "entry": f"/history?run_id={sub['run_id']}"})
    result = _wait_engine_run(ctx, sub["run_id"])
    m = result.get("metrics") or {}
    ctx.card("card/run_result", {"run_type": "backtest", "run_id": sub["run_id"], "strategy_id": sid,
                                 "status": result["status"], "metrics": m,
                                 "entry": f"/history?run_id={sub['run_id']}"})
    if result["status"] != "succeeded":
        return {"ok": False, "run_id": sub["run_id"], "summary": f"回测失败：{result.get('error')}"}
    return {"ok": True, "run_id": sub["run_id"], "metrics": m,
            "summary": f"回测完成：总收益 {m.get('total_return')}，最大回撤 {m.get('max_drawdown')}，交易 {m.get('trade_count')} 笔"}


def tool_create_factor(ctx: RunCtx, args: dict) -> dict:
    draft = args.get("draft") or {}
    name = (draft.get("name") or "Agent 生成因子").strip()[:60]
    market = draft.get("market") or "stock"
    code_type = draft.get("code_type") or "formula"
    code = draft.get("code") or ""
    v = validate_factor_code(code, code_type, market)
    if not v["ok"]:
        return {"ok": False, "errors": v["errors"], "summary": "因子代码未通过校验，未创建"}
    st = _approve(ctx, "factor_create", "factor", {**draft, "market": market, "code_type": code_type},
                  f"创建因子「{name}」（{code_type}/{market}），代码已通过校验")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准创建因子"}
    f = assets_service.create_factor(ctx.user_id, name, draft.get("description") or "", market, code_type, code)
    assets_service.link_artifact(ctx.conversation_id, "factor", f["id"])
    ctx.card("card/factor", {"asset_type": "factor", "id": f["id"], "name": f["name"], "market": market,
                             "code_type": code_type, "entry": f"/factors/{f['id']}"})
    return {"ok": True, "factor_id": f["id"], "summary": f"因子「{name}」已创建（id={f['id']}）"}


def tool_run_factor_analysis(ctx: RunCtx, args: dict) -> dict:
    fid = args.get("factor_id") or ctx.active_factor_id
    row = db.one("SELECT * FROM factors WHERE id=? AND user_id=?", (fid, ctx.user_id)) if fid else None
    if not row:
        return {"ok": False, "summary": "因子不存在"}
    st = _approve(ctx, "run_factor_analysis", f"factor:{fid}", {"factor_id": fid},
                  f"对因子「{row['name']}」发起因子分析（消耗 {runs_service.COST_FACTOR_ANALYSIS} 算力）")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准分析"}
    sub = runs_service.submit_factor_analysis(ctx.user, fid, None, conversation_id=ctx.conversation_id)
    ctx.card("card/run", {"run_type": "factor_analysis", "run_id": sub["run_id"], "factor_id": fid,
                          "status": "queued", "entry": f"/history?run_id={sub['run_id']}"})
    result = _wait_engine_run(ctx, sub["run_id"])
    if result["status"] != "succeeded":
        return {"ok": False, "run_id": sub["run_id"], "summary": f"因子分析失败：{result.get('error')}"}
    detail = runs_service.run_detail(sub["run_id"], ctx.user_id)
    fd = detail.get("factor_data") or {}
    icm = fd.get("ic_mean")
    ctx.card("card/run_result", {"run_type": "factor_analysis", "run_id": sub["run_id"], "factor_id": fid,
                                 "status": "succeeded", "factor_data": fd,
                                 "entry": f"/history?run_id={sub['run_id']}"})
    return {"ok": True, "run_id": sub["run_id"], "ic_mean": icm,
            "summary": f"因子分析完成：IC 均值 {icm}"}


def tool_query_market(ctx: RunCtx, args: dict) -> dict:
    symbol = args.get("symbol") or "600519.SH"
    try:
        snap = mkt.snapshot(symbol)
    except ApiError as e:
        return {"ok": False, "summary": e.message}
    return {"ok": True, "snapshot": snap,
            "summary": f"{snap['name']}（{symbol}）最新 {snap['last']}，涨跌 {snap['change_pct']}%"}


def tool_translate_strategy(ctx: RunCtx, args: dict) -> dict:
    source = args.get("source") or (ctx.translate_ctx or {}).get("code") or ""
    platform = args.get("source_platform") or (ctx.translate_ctx or {}).get("source_platform") or "auto"
    intent = offline.extract_translate_intent(source, platform)
    missing = intent.get("missing") or []
    if missing:
        return {"ok": False, "intent": intent, "summary": f"转写信息缺失：{('、'.join(missing))}，需要用户补充"}
    return {"ok": True, "intent": intent, "summary": "意图提取完成：" + json.dumps(intent, ensure_ascii=False)[:300]}


def tool_skill_execute(ctx: RunCtx, args: dict) -> dict:
    skill_id = args.get("skill_id")
    inputs = args.get("inputs") or {}
    detail = skill_service.execute_skill(ctx.user, skill_id, conversation_id=ctx.conversation_id,
                                         chat_run_id=ctx.run_id, inputs=inputs)
    ctx.card("card/skill_run", {"skill_id": skill_id, "skill_run": detail.get("skill_run_detail"),
                                "summary": detail.get("summary")})
    return {"ok": detail.get("status") == "succeeded", "skill_run": detail.get("skill_run_detail"),
            "summary": detail.get("summary")}


TOOLS: dict[str, Callable[[RunCtx, dict], dict]] = {
    "create_strategy": tool_create_strategy,
    "edit_strategy": tool_edit_strategy,
    "validate_code": tool_validate_code,
    "run_backtest": tool_run_backtest,
    "create_factor": tool_create_factor,
    "run_factor_analysis": tool_run_factor_analysis,
    "query_market": tool_query_market,
    "translate_strategy": tool_translate_strategy,
    "skill_execute": tool_skill_execute,
}


def call_tool(ctx: RunCtx, tool: str, args: dict) -> dict:
    """Emit tool_call event + activity part, execute, settle the part. Returns the tool result."""
    part_id = ctx.activity(tool, args)
    cs.emit(ctx.run_id, "tool_call", {"tool": tool, "args": args, "result_summary": None})
    try:
        result = TOOLS[tool](ctx, args) or {}
        summary = str(result.get("summary") or json.dumps(result, ensure_ascii=False)[:300])
    except ApiError as e:
        result, summary = {"ok": False, "error": e.message}, f"工具执行失败：{e.message}"
    ctx.activity_done(part_id, tool, args, summary, ok=bool(result.get("ok", True)))
    cs.emit(ctx.run_id, "tool_call", {"tool": tool, "args": args, "result_summary": summary})
    return result


# ---------------------------------------------------------------- LLM path

def _instruments_text() -> str:
    lines = []
    for i in mkt.INSTRUMENTS:
        lines.append(f"- {i['symbol']} {i['name']}（{i['market']}/{i['asset_type']}）")
    return "\n".join(lines)


def _system_prompt() -> str:
    return f"""你是 QuantAstral 对话式量化研究平台的量化研究 Agent。用户会用中文提出量化研究需求，你通过调用工具完成任务。

可用标的（合成行情 SYNTHETIC-v2，只支持以下标的）：
{_instruments_text()}

可用工具（每轮输出一个 JSON 对象选择下一步）：
- create_strategy: args={{"draft": {{"name", "description", "market": "stock|futures", "reference_market": "stock|etf|futures", "code"}}}} — 创建策略（副作用，需审批）
- edit_strategy: args={{"strategy_id", "code"}} — 修改策略代码（副作用，需审批）
- validate_code: args={{"code", "market", "reference_market"}} 或 {{"code", "code_type", "market"}} — 校验代码
- run_backtest: args={{"strategy_id"}} — 对策略发起回测并等待结果（副作用，需审批）
- create_factor: args={{"draft": {{"name", "description", "market", "code_type": "formula|python", "code"}}}} — 创建因子（副作用，需审批）
- run_factor_analysis: args={{"factor_id"}} — 因子分析（副作用，需审批）
- query_market: args={{"symbol"}} — 查询标的最新的行情快照
- translate_strategy: args={{"source", "source_platform"}} — 提取外部平台策略意图
- skill_execute: args={{"skill_id", "inputs"}} — 执行 QuantSkill（market_risk_radar/ma_cross_scan/rolling_beta/pair_correlation/crowding_monitor）

{STRATEGY_DOC}

可参考的示例代码：
```python
{STRATEGY_EXAMPLE}
```

输出格式（严格遵守，只输出一个 JSON 对象，不要输出其他文字）：
- 调用工具：{{"action": "tool", "tool": "<工具名>", "args": {{...}}}}
- 直接回复用户（最终答案或追问）：{{"action": "reply", "text": "<中文回复>"}}

规则：
1. 生成策略/因子时必须写出完整可运行代码（符合上述规范），先用 validate_code 校验再创建也可以（直接创建也会自动校验）。
2. 工具结果会以 JSON 回传给你，根据结果决定下一步；任务完成后用 reply 收尾。
3. 回复使用中文，简洁专业。"""


def _user_prompt(ctx: RunCtx) -> str:
    extra = []
    if ctx.active_strategy_id:
        extra.append(f"当前激活策略 id: {ctx.active_strategy_id}")
    if ctx.active_factor_id:
        extra.append(f"当前激活因子 id: {ctx.active_factor_id}")
    if ctx.skill_ids:
        extra.append(f"用户选择的 QuantSkill: {ctx.skill_ids}")
    if ctx.translate_ctx:
        extra.append(f"（转写任务，来源平台 {ctx.translate_ctx.get('source_platform')}）")
    tail = ("\n" + "\n".join(extra)) if extra else ""
    return ctx.input + tail


def _charge_llm(ctx: RunCtx) -> None:
    try:
        runs_service.wallet_charge(ctx.user_id, COST_LLM_CALL, "LLM 调用")
    except ApiError:
        raise
    except Exception:
        pass


def llm_flow(ctx: RunCtx) -> str:
    msgs = [{"role": "system", "content": _system_prompt()},
            {"role": "user", "content": _user_prompt(ctx)}]
    for _round in range(8):
        _chk_cancel(ctx.run_id)
        raw = client.chat(msgs)
        _charge_llm(ctx)
        ctx.provider = "openai-compat"
        obj = client.parse_json_obj(raw)
        if obj is None:
            ctx.text("（模型输出格式异常，已自动切换离线模式处理本次请求）")
            return offline_flow(ctx)
        if obj.get("action") == "reply":
            ctx.text(str(obj.get("text") or ""))
            return "succeeded"
        tool = str(obj.get("tool") or "")
        args = obj.get("args") or {}
        if tool not in TOOLS:
            msgs.append({"role": "assistant", "content": raw})
            msgs.append({"role": "user", "content": json.dumps(
                {"error": f"未知工具 {tool}，可用：{sorted(TOOLS)}"}, ensure_ascii=False)})
            continue
        result = call_tool(ctx, tool, args)
        msgs.append({"role": "assistant", "content": raw})
        msgs.append({"role": "user", "content": json.dumps({"tool": tool, "result": result}, ensure_ascii=False, default=str)[:4000]})
    ctx.text("本轮任务已执行完毕（达到工具调用轮次上限）。如需继续，请告诉我下一步。")
    return "succeeded"


# ---------------------------------------------------------------- offline path

FALLBACK_REPLY = """我是 QuantAstral 量化研究助手（当前为离线演示模式，未连接大模型）。你可以试试：
- “帮我写一个贵州茅台的均线策略” —— 生成可回测的策略（可再说“并回测”）
- “帮我构建一个20日动量因子” —— 生成公式因子并做因子分析
- “查一下沪深300ETF行情” —— 查询合成行情快照
- “转写一段通达信/文华/VN.py/MT5 策略” —— 外部策略转写
- 运行 QuantSkill：市场风险雷达、均线交叉扫描、滚动Beta、配对相关性、资金拥挤监控"""


def offline_flow(ctx: RunCtx) -> str:
    text = ctx.input or ""
    did = False

    # 1. QuantSkill runs requested explicitly
    for sid in ctx.skill_ids or []:
        call_tool(ctx, "skill_execute", {"skill_id": sid, "inputs": {}})
        did = True

    # 2. external strategy translation
    if ctx.translate_ctx:
        intent = offline.extract_translate_intent(ctx.translate_ctx.get("code") or "",
                                                  ctx.translate_ctx.get("source_platform") or "auto")
        if intent.get("missing"):
            ctx.text(f"转写前需要补充以下信息：{'、'.join(intent['missing'])}。\n"
                     f"已识别：标的 {intent.get('symbols') or '无'}；信号 {intent.get('signals') or '未识别'}。\n"
                     f"请补充后回复“确认转写”或直接粘贴更完整的源码。")
            return "succeeded"
        draft = offline.translate_strategy_draft(intent)
        if draft:
            result = call_tool(ctx, "create_strategy", {"draft": draft})
            ctx.text(f"转写完成（来源 {ctx.translate_ctx.get('source_platform')}，已按平台规范生成双均线实现，"
                     f"转换假设：原信号映射为均线交叉，请检查参数）。结果：{result.get('summary')}")
            return "succeeded"
        ctx.text("无法从源码中提取足够的策略意图（标的/信号均未识别），请补充说明。")
        return "succeeded"

    # 3. factor request
    if "因子" in text:
        draft = offline.build_factor_draft(text)
        result = call_tool(ctx, "create_factor", {"draft": draft})
        reply = f"已为你生成因子「{draft['name']}」并走审批流。{result.get('summary')}"
        if "分析" in text or "ic" in text.lower():
            if result.get("ok"):
                r2 = call_tool(ctx, "run_factor_analysis", {"factor_id": result.get("factor_id")})
                reply += f"\n{r2.get('summary')}"
        ctx.text(reply)
        return "succeeded"

    # 4. strategy request (策略/均线/量化/转写关键词)
    strategy_kw = any(k in text for k in ("策略", "均线", "量化", "金叉", "死叉", "轮动", "突破"))
    backtest_kw = any(k in text for k in ("回测", "跑一次", "测一下"))
    if strategy_kw:
        draft = offline.build_strategy_draft(text)
        result = call_tool(ctx, "create_strategy", {"draft": draft})
        reply = (f"已为你生成策略「{draft['name']}」（{draft['market']}，标的 {draft['symbols']}），"
                 f"代码为双均线交叉实现并通过校验，等待审批入库。{result.get('summary')}")
        if backtest_kw and result.get("ok"):
            r2 = call_tool(ctx, "run_backtest", {"strategy_id": result.get("strategy_id")})
            reply += f"\n{r2.get('summary')}"
        ctx.text(reply)
        return "succeeded"

    # 5. market quote
    if any(k in text for k in ("行情", "价格", "涨跌", "快照", "查一下", "查询")):
        result = call_tool(ctx, "query_market", {"symbol": offline.detect_symbol(text)})
        ctx.text(result.get("summary") or "查询完成")
        return "succeeded"

    # 6. bare backtest with active strategy
    if backtest_kw and ctx.active_strategy_id:
        result = call_tool(ctx, "run_backtest", {"strategy_id": ctx.active_strategy_id})
        ctx.text(result.get("summary") or "回测已提交")
        return "succeeded"

    if did:
        ctx.text("QuantSkill 已执行完成，结果见上方卡片。")
        return "succeeded"

    ctx.text(FALLBACK_REPLY)
    return "succeeded"


# ---------------------------------------------------------------- entry point

def execute_run(run_id: str) -> None:
    row = db.one("SELECT * FROM agent_runs WHERE id=?", (run_id,))
    if row is None:
        return
    opts = cs.get_run_options(run_id)
    cs.set_run_status(run_id, "running")
    cs.emit(run_id, "run_started", {"conversation_id": row["conversation_id"], "input": row["input"][:200]})
    ctx = RunCtx(row, opts)
    status, error = "succeeded", None
    try:
        if client.llm_available():
            try:
                status = llm_flow(ctx)
            except ApiError as e:
                if e.code == 50301:  # LLM unavailable mid-run -> degrade
                    ctx.text(f"（LLM 暂不可用：{e.message}，已切换离线模式）")
                    status = offline_flow(ctx)
                else:
                    status, error = "failed", e.message
        else:
            status = offline_flow(ctx)
    except Cancelled:
        status, error = "cancelled", "运行已取消（审批超时或用户取消）"
    except Exception as e:
        status, error = "failed", f"{type(e).__name__}: {e}"
    cs.set_run_status(run_id, status, error, provider=ctx.provider)
    cs.finish_run(run_id, status, error)
    if status == "succeeded":
        cs.touch_output_message(run_id, "done")
    runs_service.notify(row["user_id"], "Agent 运行结束", f"会话运行 {run_id[:8]} {status}" + (f"：{error}" if error else ""))
