# Agent 编排器：工具循环（契约 §2.3）；offline 关键词路由 / openai-compat 真实调用
# 副作用工具在 approval_mode=ask 时产生 approval_required 事件并挂起运行
import json
import threading
import time

from ..core import synthetic_market as sm
from ..core.errors import ApiError
from ..llm import client as llm_client
from ..llm import offline
from ..models.db import db, new_id, now_iso
from . import chat as chat_svc
from . import runs as runs_svc
from . import validator as _v  # noqa: F401


def start_chat_run(user_id: str, conversation_id: str | None, input_text: str,
                   model: str | None = None, reasoning_effort: str | None = None,
                   approval_mode: str = "auto", active_strategy_id: str | None = None,
                   active_factor_id: str | None = None, skill_ids: list | None = None,
                   template_id: str | None = None, input_message_id: str | None = None,
                   translate_ctx: dict | None = None, task_ctx: dict | None = None) -> dict:
    if not input_text or not input_text.strip():
        raise ApiError(40001, "输入不能为空")
    if not conversation_id:
        conv = chat_svc.create_conversation(user_id, input_text.strip()[:20])
        conversation_id = conv["id"]
    else:
        chat_svc._conv(conversation_id, user_id)
    if input_message_id:
        in_msg = input_message_id
    else:
        in_msg = chat_svc.add_message(conversation_id, user_id, "user", input_text)["id"]
    out_msg = chat_svc.add_message(conversation_id, user_id, "assistant", "")["id"]
    run_id = new_id()
    provider = "openai-compat" if (llm_client.has_key() and model != "offline") else "offline"
    from . import wallet
    wallet.deduct(user_id, wallet.COST_LLM, "对话运行（LLM）")
    db.execute("INSERT INTO chat_runs(run_id,user_id,conversation_id,input_message_id,output_message_id,input,"
               "model,reasoning_effort,approval_mode,active_strategy_id,active_factor_id,skill_ids,template_id,"
               "status,provider,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (run_id, user_id, conversation_id, in_msg, out_msg, input_text,
                model or (llm_client.config()["model"] if provider != "offline" else "offline"),
                reasoning_effort or "medium", approval_mode, active_strategy_id, active_factor_id,
                json.dumps(skill_ids or []), template_id, "queued", provider, now_iso()))
    if translate_ctx:
        db.execute("UPDATE chat_runs SET template_id=? WHERE run_id=?",
                   (json.dumps({"translate": translate_ctx}, ensure_ascii=False), run_id))
    if task_ctx:
        db.execute("UPDATE chat_runs SET template_id=? WHERE run_id=?",
                   (json.dumps({"task": task_ctx}, ensure_ascii=False), run_id))
    threading.Thread(target=_execute, args=(run_id, translate_ctx), daemon=True).start()
    return {"conversation_id": conversation_id, "input_message_id": in_msg,
            "output_message_id": out_msg, "run_id": run_id,
            "events_url": f"/chat/runs/{run_id}/events", "status": "queued"}


def get_chat_run(run_id: str, user_id: str) -> dict:
    run = db.one("SELECT * FROM chat_runs WHERE run_id=?", (run_id,))
    if run is None:
        raise ApiError(40401, "对话运行不存在")
    if run["user_id"] != user_id:
        raise ApiError(40301, "无权限访问该运行")
    return run


def cancel_chat_run(run_id: str, user_id: str) -> dict:
    run = get_chat_run(run_id, user_id)
    if run["status"] in ("succeeded", "failed", "cancelled"):
        raise ApiError(40902, f"运行已处于终态 {run['status']}")
    db.execute("UPDATE chat_runs SET cancel_requested=1 WHERE run_id=?", (run_id,))
    if run["status"] == "waiting_approval":
        # 挂起中的审批无法继续，直接收敛为取消
        ctx = _Ctx(run)
        ctx.text_part("已停止生成（等待审批时被取消）。", first=True)
        _finish(ctx, "cancelled", "用户取消")
    return {"run_id": run_id, "cancel_requested": True}


def _cancelled(run_id: str) -> bool:
    row = db.one("SELECT cancel_requested FROM chat_runs WHERE run_id=?", (run_id,))
    return bool(row and row["cancel_requested"])


class _Ctx:
    """单次对话运行的执行上下文：事件发射 + 部件投影。"""

    def __init__(self, run: dict):
        self.run = run
        self.run_id = run["run_id"]
        self.user_id = run["user_id"]
        self.conv_id = run["conversation_id"]
        self.out_msg = run["output_message_id"]

    def emit(self, etype: str, data: dict) -> int:
        return runs_svc.emit_event(self.run_id, etype, {**data, "run_id": self.run_id,
                                                        "ts": now_iso()})

    def tool_call(self, tool: str, args: dict, summary: str):
        self.emit("tool_call", {"tool": tool, "args": args, "result_summary": summary})

    def text_part(self, chunk: str, first: bool = False) -> str | None:
        if first:
            pid = chat_svc.create_part(self.run_id, self.out_msg, "text", "text", 0)
            chat_svc.append_part(pid, chunk, 0)
            self.emit("part_created", {"part_id": pid, "kind": "text", "content": chunk})
            return pid
        return None

    def card_part(self, data: dict, ptype: str) -> str:
        pid = chat_svc.create_part(self.run_id, self.out_msg, "card", ptype, 0, data=json.dumps(data, ensure_ascii=False) if isinstance(data, str) else None)
        # create_part data 参数已是 dict；修正为直接存 dict
        db.execute("UPDATE message_parts SET data=? WHERE part_id=?", (json.dumps(data, ensure_ascii=False), pid))
        chat_svc.finish_part(pid, "done")
        self.emit("part_created", {"part_id": pid, "kind": "card", "type": ptype, "data": data})
        return pid

    def append_text(self, part_id: str, chunk: str, seq: int):
        chat_svc.append_part(part_id, chunk, seq)
        self.emit("part_appended", {"part_id": part_id, "content": chunk})


def _execute(run_id: str, translate_ctx: dict | None):
    run = db.one("SELECT * FROM chat_runs WHERE run_id=?", (run_id,))
    ctx = _Ctx(run)
    db.execute("UPDATE chat_runs SET status='running' WHERE run_id=?", (run_id,))
    ctx.emit("run_started", {"status": "running", "provider": run["provider"]})
    task_ctx = None
    if run["template_id"]:
        try:
            loaded = json.loads(run["template_id"])
            task_ctx = loaded.get("task")
        except Exception:
            task_ctx = None
    try:
        if task_ctx:
            _run_agent_task(ctx, task_ctx)
        elif translate_ctx:
            _run_translate(ctx, translate_ctx)
        elif run["provider"] == "offline":
            _run_offline(ctx)
        else:
            _run_llm(ctx)
        _finish(ctx, "succeeded", None)
    except ApiError as e:
        _finish(ctx, "failed", f"{e.code}: {e.message}")
    except _WaitingApproval:
        db.execute("UPDATE chat_runs SET status='waiting_approval' WHERE run_id=?", (run_id,))
        return  # 挂起，等待审批 resolve 继续
    except Exception as e:  # noqa: BLE001
        _finish(ctx, "failed", f"{type(e).__name__}: {e}")


def _finish(ctx: _Ctx, status: str, error: str | None):
    db.execute("UPDATE chat_runs SET status=?, error=?, finished_at=? WHERE run_id=?",
               (status, error, now_iso(), ctx.run_id))
    chat_svc.finish_message(ctx.out_msg, "done" if status == "succeeded" else status, error)
    ctx.emit("run_finished", {"status": status, "error": error})
    from . import notify
    title = {"succeeded": "对话运行完成", "failed": "对话运行失败", "cancelled": "对话运行已取消"}.get(status, "对话运行结束")
    notify.push(ctx.user_id, title, f"会话消息运行 {ctx.run_id[:8]}…")


class _WaitingApproval(Exception):
    pass


# ---------- 工具实现 ----------

def tool_create_strategy(ctx: _Ctx, draft: dict) -> dict:
    from . import assets as assets_svc
    v = _v.validate_strategy_code(draft.get("code") or "", draft.get("market", "stock"),
                                  draft.get("reference_market"))
    if not v["ok"]:
        raise ApiError(43001, "生成的策略代码未通过校验", {"errors": v["errors"]})
    result = assets_svc.create_asset("strategy", ctx.user_id, draft)
    sid = result["id"]
    row = assets_svc.require_asset("strategy", sid, ctx.user_id)
    assets_svc.patch_asset("strategy", row, ctx.user_id,
                           {"code": draft["code"], "revision": 1})
    chat_svc.link_artifact(ctx.conv_id, "strategy", sid)
    ctx.tool_call("create_strategy", {"name": draft.get("name")}, f"已创建策略 {draft.get('name')}（校验通过）")
    return {"strategy_id": sid, "name": draft.get("name")}


def tool_create_factor(ctx: _Ctx, draft: dict) -> dict:
    from . import assets as assets_svc
    code_type = draft.get("code_type", "formula")
    v = _v.validate_factor_code(draft.get("code") or "", code_type, draft.get("market", "stock"))
    if not v["ok"]:
        raise ApiError(43001, "生成的因子代码未通过校验", {"errors": v["errors"]})
    result = assets_svc.create_asset("factor", ctx.user_id, draft)
    fid = result["id"]
    row = assets_svc.require_asset("factor", fid, ctx.user_id)
    assets_svc.patch_asset("factor", row, ctx.user_id,
                           {"code": draft["code"], "code_type": code_type, "revision": 1})
    chat_svc.link_artifact(ctx.conv_id, "factor", fid)
    ctx.tool_call("create_factor", {"name": draft.get("name")}, f"已创建因子 {draft.get('name')}")
    return {"factor_id": fid, "name": draft.get("name")}


def _wait_run_terminal(ctx: _Ctx, run_id: str, kind_path: str, timeout: float = 120) -> dict:
    deadline = time.time() + timeout
    d = None
    while time.time() < deadline:
        row = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
        if row and row["status"] in ("succeeded", "failed", "cancelled"):
            d = runs_svc.run_detail(row)
            break
        if _cancelled(ctx.run_id):
            runs_svc.request_cancel(run_id, ctx.user_id)
            time.sleep(0.2)
        time.sleep(0.15)
    if d is None:
        return {"id": run_id, "status": "timeout"}
    return d


def tool_run_backtest(ctx: _Ctx, strategy_id: str, overrides: dict | None = None) -> dict:
    from . import assets as assets_svc
    assets_svc.require_asset("strategy", strategy_id, ctx.user_id)
    run = runs_svc.submit_run(ctx.user_id, "backtest", "strategy", strategy_id,
                              overrides or {}, None, {"tool": "run_backtest", "strategy_id": strategy_id})
    ctx.tool_call("run_backtest", {"strategy_id": strategy_id}, f"回测已提交 run={run['id'][:8]}…")
    detail = _wait_run_terminal(ctx, run["id"], "strategy-runs")
    summary = ""
    if detail.get("metrics"):
        m = detail["metrics"]
        summary = (f"状态 {detail['status']}，总收益 {m.get('total_return')}, 夏普 {m.get('sharpe')}, "
                   f"最大回撤 {m.get('max_drawdown')}，交易 {m.get('trade_count')} 笔")
    else:
        summary = f"状态 {detail.get('status')}：{detail.get('error') or '无指标'}"
    ctx.card_part({"run_id": run["id"], "kind": "backtest", "status": detail["status"],
                   "metrics": detail.get("metrics"), "summary": summary}, "run_card")
    return {"run_id": run["id"], "status": detail["status"], "metrics": detail.get("metrics"),
            "summary": summary}


def tool_run_factor_analysis(ctx: _Ctx, factor_id: str, overrides: dict | None = None) -> dict:
    from . import assets as assets_svc
    assets_svc.require_asset("factor", factor_id, ctx.user_id)
    run = runs_svc.submit_run(ctx.user_id, "factor_analysis", "factor", factor_id,
                              overrides or {}, None, {"tool": "run_factor_analysis", "factor_id": factor_id})
    ctx.tool_call("run_factor_analysis", {"factor_id": factor_id}, f"分析已提交 run={run['id'][:8]}…")
    detail = _wait_run_terminal(ctx, run["id"], "factor-runs")
    fd = (detail.get("factor_data") or {})
    summary = f"状态 {detail['status']}，IC均值 {fd.get('ic_mean')}，ICIR {fd.get('icir')}"
    ctx.card_part({"run_id": run["id"], "kind": "factor_analysis", "status": detail["status"],
                   "factor_data": fd, "summary": summary}, "run_card")
    return {"run_id": run["id"], "status": detail["status"], "factor_data": fd, "summary": summary}


def tool_query_market(ctx: _Ctx, symbol: str) -> dict:
    inst = sm.INSTRUMENT_MAP.get(symbol)
    if not inst:
        raise ApiError(40401, f"未知标的 {symbol}")
    bars = sm.daily_bars(symbol)
    last = bars[-1]
    prev = bars[-2]["c"] if len(bars) > 1 else last["c"]
    snapshot = {"symbol": symbol, "name": inst["name"], "last": last["c"], "prev_close": prev,
                "change": round(last["c"] - prev, 2), "change_pct": round(last["c"] / prev - 1, 4),
                "ts": last["ts"]}
    ctx.tool_call("query_market", {"symbol": symbol}, f"{inst['name']}({symbol}) 最新 {last['c']}")
    return snapshot


def tool_translate_strategy(source: str, platform: str = "auto") -> dict:
    """确定性意图提取：{symbols, lifecycle, signals, orders, risk, missing}。"""
    text = source or ""
    symbols = [i["symbol"] for i in sm.INSTRUMENTS if i["symbol"] in text or i["name"] in text]
    missing = []
    if not symbols:
        missing.append("symbols")
    has_signal = any(k in text for k in ("ma", "均线", "cross", "金叉", "macd", "boll", "rsi", "突破", "均线", "MA"))
    if "initialize" not in text and "def init" not in text and "on_init" not in text:
        missing.append("lifecycle")
    if not has_signal:
        missing.append("signals")
    if not any(k in text for k in ("buy", "sell", "order", "开多", "开空", "下单", "open_long", "close")):
        missing.append("orders")
    return {"symbols": symbols, "lifecycle": "initialize/handle_bar" if "initialize" in text else None,
            "signals": "均线交叉" if has_signal else None, "orders": "buy/sell" if "buy" in text or "sell" in text else None,
            "risk": None, "missing": missing}


# ---------- offline 路由执行 ----------

def _maybe_approval(ctx: _Ctx, action: str, target: str, summary: str, draft: dict,
                    executor) -> None:
    """ask 模式：产生 approval 事件挂起；auto：直接执行。"""
    if ctx.run["approval_mode"] == "ask":
        aid = new_id()
        db.execute("INSERT INTO approvals(id,run_id,user_id,action,target,summary,draft,status,created_at)"
                   " VALUES(?,?,?,?,?,?,?,'pending',?)",
                   (aid, ctx.run_id, ctx.user_id, action, target, summary,
                    json.dumps(draft, ensure_ascii=False), now_iso()))
        ctx.emit("approval_required", {"approval_id": aid, "action": action, "target": target,
                                       "summary": summary})
        raise _WaitingApproval()
    executor()


def _run_offline(ctx: _Ctx):
    route = offline.route_intent(ctx.run["input"])
    # 携带 skill_ids 时优先执行 QuantSkill（工具 skill_execute）
    skill_ids = json.loads(ctx.run["skill_ids"] or "[]")
    if skill_ids:
        from . import skills as skills_svc
        summaries = []
        for sid in skill_ids:
            try:
                rec = skills_svc.execute_skill(ctx.user_id, sid, {"question": ctx.run["input"]},
                                               conversation_id=ctx.conv_id, chat_run_id=ctx.run_id)
                ctx.tool_call("skill_execute", {"skill_id": sid},
                              f"技能 {sid} 执行 {rec['status']}（退出码 {rec['exit_code']}）")
                ctx.card_part({"skill_run_id": rec["id"], "run_id": rec["run_id"], "skill_id": sid,
                               "status": rec["status"], "exit_code": rec["exit_code"],
                               "validation_status": rec["validation_status"],
                               "artifacts": rec["artifacts"]}, "skill_card")
                summaries.append(f"{sid}: {rec['status']}，退出码 {rec['exit_code']}，"
                                 f"验证 {rec['validation_status']}，产物 {len(rec['artifacts'])} 个")
            except ApiError as e:
                summaries.append(f"{sid}: 执行失败 {e.message}")
        ctx.text_part("QuantSkill 执行完成：" + "；".join(summaries) +
                      "。执行成功、退出码为零与结果可信是不同判断，请查看报告。", first=True)
        return
    intent = route["intent"]
    if intent == "create_strategy":
        draft = offline.gen_strategy_draft(route, ctx.run["input"])
        def _do():
            r = tool_create_strategy(ctx, draft)
            ctx.card_part({"strategy_id": r["strategy_id"], "name": r["name"]}, "asset_card")
            ctx.text_part(f"已生成并入库策略「{r['name']}」，代码已通过校验，可在产物面板查看与回测。", first=True)
        _maybe_approval(ctx, "create_strategy", draft["name"], f"创建策略「{draft['name']}」", draft, _do)
    elif intent == "create_factor":
        draft = offline.gen_factor_draft(route, ctx.run["input"])
        def _do():
            r = tool_create_factor(ctx, draft)
            ctx.card_part({"factor_id": r["factor_id"], "name": r["name"]}, "asset_card")
            ctx.text_part(f"已生成因子「{r['name']}」：{draft['code']}", first=True)
        _maybe_approval(ctx, "create_factor", draft["name"], f"创建因子「{draft['name']}」", draft, _do)
    elif intent == "backtest":
        sid = ctx.run["active_strategy_id"] or _latest_asset(ctx.user_id, "strategy")
        if not sid:
            ctx.text_part("没有可回测的策略：请先生成或创建一个策略。", first=True)
            return
        def _do():
            r = tool_run_backtest(ctx, sid, {})
            ctx.text_part(f"回测完成：{r['summary']}", first=True)
        _maybe_approval(ctx, "run_backtest", sid, f"对策略 {sid[:8]}… 发起回测", {"strategy_id": sid}, _do)
    elif intent == "factor_analysis":
        fid = ctx.run["active_factor_id"] or _latest_asset(ctx.user_id, "factor")
        if not fid:
            ctx.text_part("没有可分析的因子：请先生成或创建一个因子。", first=True)
            return
        def _do():
            r = tool_run_factor_analysis(ctx, fid, {})
            ctx.text_part(f"因子分析完成：{r['summary']}", first=True)
        _maybe_approval(ctx, "run_factor_analysis", fid, f"对因子 {fid[:8]}… 发起分析", {"factor_id": fid}, _do)
    elif intent == "market":
        symbols = route.get("symbols") or ["600000.SH"]
        snap = tool_query_market(ctx, symbols[0])
        ctx.text_part(f"{snap['name']}({snap['symbol']}) 最新价 {snap['last']}，"
                      f"涨跌 {snap['change']}（{snap['change_pct']:.2%}），数据时间 {snap['ts']}（合成数据 SYNTHETIC-v2）。",
                      first=True)
    else:
        ctx.text_part(offline.chat_reply(ctx.run["input"]), first=True)


def _latest_asset(user_id: str, asset_type: str) -> str | None:
    table = "strategies" if asset_type == "strategy" else "factors"
    row = db.one(f"SELECT id FROM {table} WHERE user_id=? AND code != '' ORDER BY updated_at DESC LIMIT 1", (user_id,))
    return row["id"] if row else None


# ---------- 转写 ----------

def _run_translate(ctx: _Ctx, tctx: dict):
    source = tctx.get("code") or ""
    platform = tctx.get("source_platform", "auto")
    intent = tool_translate_strategy(source, platform)
    ctx.tool_call("translate_strategy", {"source_platform": platform},
                  f"意图提取：signals={intent['signals']}，missing={intent['missing']}")
    if intent["missing"]:
        ctx.text_part("源码不足以完整还原策略，缺少以下信息：" + "、".join(intent["missing"]) +
                      "。请补充标的（symbols）、生命周期（initialize/handle_bar）、信号（均线/MACD 等）"
                      "与下单方式（buy/sell 或开平仓）后重新提交。", first=True)
        return
    route = {"market": "stock" if intent["symbols"] and "." in intent["symbols"][0] else "futures",
             "symbols": intent["symbols"]}
    draft = offline.gen_strategy_draft(route, source)
    def _do():
        r = tool_create_strategy(ctx, draft)
        ctx.card_part({"strategy_id": r["strategy_id"], "name": r["name"],
                       "notes": "转写生成的策略与来源平台的接口/数据不等价，请核对转换说明后再回测。"}, "asset_card")
        ctx.text_part(f"转写完成：已生成策略「{r['name']}」。注意：转换假设与原平台可能不等价，"
                      "生成策略不会自动回测，请检查代码后单独发起。", first=True)
    _maybe_approval(ctx, "create_strategy", draft["name"], f"转写创建策略「{draft['name']}」", draft, _do)


# ---------- 真实 LLM 路径 ----------

SYSTEM_PROMPT = """你是量化研究平台 QuantAstral 的研究助手。可用工具：
create_strategy(draft:{name,description,market,reference_market,code})、edit_strategy(strategy_id,code)、
validate_code(code,market)、run_backtest(strategy_id)、create_factor(draft:{name,market,code_type,code})、
run_factor_analysis(factor_id)、query_market(symbol)、translate_strategy(source)、skill_execute(skill_id)。
数据为合成行情 SYNTHETIC-v2（标的：600000.SH/600519.SH/000001.SZ/600036.SH/000858.SZ/601318.SH、
510300.SH/510050.SH/159915.SZ、期货 RB/CU/IF/AU）。请根据用户意图选择工具，闲聊时直接回答。

策略代码契约（必须严格遵守，写代码前先读）：
- 顶层必须有 `STRATEGY_PARAMS = {...}` 字典、`def initialize(ctx)` 与 `def handle_bar(ctx, data)`；
- 只能 import math/statistics；禁止 open/exec/eval/os/sys。
- `data` 只有一个方法：`data.bars(symbol, n)` 返回截至当日（含预热）最近 n 根日线列表，
  每个元素是 {"ts","o","h","l","c","v","a"}（o/h/l/c 为 float 价格，v/a 为成交量/额）。
  取收盘价序列要写 `[b["c"] for b in data.bars(sym, n)]`，没有 data.closes 之类的属性，键名就是单字母。
  `data.date()` 返回当前日期字符串。
- `ctx` 提供：`ctx.params`（即 STRATEGY_PARAMS）、`ctx.cash`（可用资金）、
  `ctx.positions`（{symbol: Position}，Position 是对象，属性访问 pos.qty、pos.avg_cost，无该标的时键不存在）、
  `ctx.buy(symbol, qty, reason="")`、`ctx.sell(symbol, qty, reason="")`
  （全平写 `ctx.sell(sym, ctx.positions[sym].qty)`）、`ctx.log(msg)`；
  期货另有 open_long/open_short/close_long/close_short(contract, lots)。
- initialize 中给 ctx 挂自定义状态（如 ctx.hist = []）；handle_bar 逐交易日调用。
- 股票 100 股整手、T+1；期货按手数。仓位金额 = ctx.cash * 比例，qty 取整到 100 的倍数。"""

TOOLS_SPEC = [
    {"name": "create_strategy", "description": "创建策略资产", "parameters": {"type": "object",
     "properties": {"name": {"type": "string"}, "market": {"type": "string"},
                    "code": {"type": "string"}}}},
    {"name": "run_backtest", "description": "对策略发起回测", "parameters": {"type": "object",
     "properties": {"strategy_id": {"type": "string"}}}},
    {"name": "create_factor", "description": "创建因子", "parameters": {"type": "object",
     "properties": {"name": {"type": "string"}, "code_type": {"type": "string"}, "code": {"type": "string"}}}},
    {"name": "run_factor_analysis", "description": "因子分析", "parameters": {"type": "object",
     "properties": {"factor_id": {"type": "string"}}}},
    {"name": "query_market", "description": "查询行情快照", "parameters": {"type": "object",
     "properties": {"symbol": {"type": "string"}}}},
]


def _run_llm(ctx: _Ctx):
    messages = [{"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": ctx.run["input"]}]
    text_pid = None
    for _round in range(6):
        if _cancelled(ctx.run_id):
            ctx.text_part("已按请求停止生成。", first=text_pid is None)
            return
        resp = llm_client.chat_completion(messages, tools=TOOLS_SPEC)
        choice = llm_client.extract_choice(resp)
        if choice["tool_calls"]:
            messages.append({"role": "assistant", "content": choice["content"] or "",
                             "tool_calls": resp["choices"][0]["message"]["tool_calls"]})
            for tc, call in zip(resp["choices"][0]["message"]["tool_calls"], choice["tool_calls"]):
                result = _exec_llm_tool(ctx, call["name"], call["arguments"])
                # OpenAI 协议要求 tool 消息携带 tool_call_id 关联来源调用
                messages.append({"role": "tool", "tool_call_id": tc.get("id"),
                                 "name": call["name"],
                                 "content": json.dumps(result, ensure_ascii=False, default=str)[:2000]})
            continue
        content = choice["content"]
        if content:
            if text_pid:
                ctx.append_text(text_pid, content, 0)
            else:
                text_pid = ctx.text_part(content, first=True)
        return
    ctx.text_part("工具调用轮次已达上限。", first=text_pid is None)


def _exec_llm_tool(ctx: _Ctx, name: str, args: dict) -> dict:
    try:
        if name == "create_strategy":
            return tool_create_strategy(ctx, args)
        if name == "create_factor":
            return tool_create_factor(ctx, args)
        if name == "run_backtest":
            return tool_run_backtest(ctx, args.get("strategy_id") or ctx.run["active_strategy_id"], {})
        if name == "run_factor_analysis":
            return tool_run_factor_analysis(ctx, args.get("factor_id") or ctx.run["active_factor_id"], {})
        if name == "query_market":
            return tool_query_market(ctx, args.get("symbol", "600000.SH"))
        if name == "validate_code":
            v = _v.validate_strategy_code(args.get("code") or "", args.get("market", "stock"))
            ctx.tool_call("validate_code", {}, "ok" if v["ok"] else "校验失败")
            return v
        return {"error": f"未知工具 {name}"}
    except ApiError as e:
        return {"error": f"{e.code}: {e.message}"}


def _run_agent_task(ctx: _Ctx, task_ctx: dict):
    from . import agent_tasks
    agent_tasks._run_agent_task(ctx, task_ctx)


# ---------- 审批 ----------

def get_approval(run_id: str, approval_id: str, user_id: str) -> dict:
    get_chat_run(run_id, user_id)
    a = db.one("SELECT * FROM approvals WHERE id=? AND run_id=?", (approval_id, run_id))
    if a is None:
        raise ApiError(40401, "审批不存在")
    if a["user_id"] != user_id:
        raise ApiError(40301, "无权限操作该审批")
    return a


def resolve_approval(run_id: str, approval_id: str, user_id: str, decision: str) -> dict:
    if decision not in ("approve", "reject"):
        raise ApiError(40001, "decision 必须为 approve/reject")
    a = get_approval(run_id, approval_id, user_id)
    if a["status"] != "pending":
        return {"approval_id": approval_id, "status": a["status"], "already_resolved": True}
    db.execute("UPDATE approvals SET status=?, resolved_at=? WHERE id=?",
               ("approved" if decision == "approve" else "rejected", now_iso(), approval_id))
    run = db.one("SELECT * FROM chat_runs WHERE run_id=?", (run_id,))
    ctx = _Ctx(run)
    ctx.emit("approval_resolved", {"approval_id": approval_id, "decision": decision})
    if decision == "reject":
        ctx.text_part("已拒绝该操作，未执行任何变更。", first=True)
        _finish(ctx, "succeeded", None)
        return {"approval_id": approval_id, "status": "rejected"}
    # 批准：执行挂起的副作用，然后收敛运行
    draft = json.loads(a["draft"])
    try:
        if a["action"] == "create_strategy":
            r = tool_create_strategy(ctx, draft)
            ctx.card_part({"strategy_id": r["strategy_id"], "name": r["name"]}, "asset_card")
            ctx.text_part(f"已批准并创建策略「{r['name']}」。", first=True)
        elif a["action"] == "create_factor":
            r = tool_create_factor(ctx, draft)
            ctx.card_part({"factor_id": r["factor_id"], "name": r["name"]}, "asset_card")
            ctx.text_part(f"已批准并创建因子「{r['name']}」。", first=True)
        elif a["action"] == "run_backtest":
            r = tool_run_backtest(ctx, draft.get("strategy_id"), {})
            ctx.text_part(f"已批准回测：{r['summary']}", first=True)
        elif a["action"] == "run_factor_analysis":
            r = tool_run_factor_analysis(ctx, draft.get("factor_id"), {})
            ctx.text_part(f"已批准分析：{r['summary']}", first=True)
        else:
            ctx.text_part(f"已批准操作 {a['action']}。", first=True)
        _finish(ctx, "succeeded", None)
        return {"approval_id": approval_id, "status": "approved"}
    except ApiError as e:
        _finish(ctx, "failed", f"{e.code}: {e.message}")
        raise
