"""Agent tool-loop orchestrator (v3): tools execute via RPC to research/market services."""
from __future__ import annotations

import json
import re
import time
from typing import Callable, Optional

from qalib import config
from qalib.envelope import ApiError
from qalib.rpc import Rpc, RpcError

from .. import chat as cs
from .. import skills as skill_service
from . import client, offline
from .templates import (INSTRUMENTS, STRATEGY_DOC, STRATEGY_EXAMPLE,
                        extract_code_tokens, extract_cjk_candidates, get_instrument)

P = config.API_PREFIX

# service clients (monkeypatch these in tests)
research_rpc = Rpc(config.svc_url(config.PORT_RESEARCH), timeout=120.0)
market_rpc = Rpc(config.svc_url(config.PORT_MARKET), timeout=30.0)

# share the (mock-friendly) market client with templates' remote name resolution
from . import templates as _tpl  # noqa: E402
_tpl.set_resolver(lambda q: market_rpc.get(
    config.API_PREFIX + "/market/instruments", params={"q": q, "limit": 5},
    timeout=5.0).get("items") or [])


class Cancelled(Exception):
    pass


def _chk_cancel(run_id: str) -> None:
    if cs.cancel_requested(run_id):
        raise Cancelled()


def _rpc_safe(fn, default=None):
    try:
        return fn()
    except RpcError as e:
        return default if default is not None else {"ok": False, "summary": f"下游服务调用失败：{e.message}"}


def _charge_llm(ctx: RunCtx) -> None:
    """Charge model cost_per_call per real LLM call via research /int/wallet-charge."""
    amount = getattr(ctx, "model_cost", config.COST_LLM_CALL)
    if amount <= 0:
        return
    try:
        research_rpc.post("/int/wallet-charge", json_body={
            "user_id": ctx.user_id, "amount": amount,
            "reason": f"LLM 调用 ({ctx.model or config.LLM_MODEL})"})
    except RpcError as e:
        if e.code == 41001:
            raise ApiError(41001, f"算力不足，无法调用 LLM：{e.message}")
        # wallet service unavailable: proceed without blocking the run


def _notify_end(ctx: RunCtx, status: str, error: Optional[str]) -> None:
    _rpc_safe(lambda: research_rpc.post("/int/notify", json_body={
        "user_id": ctx.user_id, "type": "task",
        "title": "Agent 运行结束",
        "content": f"会话运行 {ctx.run_id[:8]} {status}" + (f"：{error}" if error else "")}))


# ---------------------------------------------------------------- instruments cache

_INSTRUMENTS_CACHE: dict = {"ts": 0.0, "items": None}


def _instruments() -> list[dict]:
    if _INSTRUMENTS_CACHE["items"] is None or time.time() - _INSTRUMENTS_CACHE["ts"] > 300:
        items = None
        try:
            data = market_rpc.get(P + "/market/instruments", params={"limit": 100})
            items = (data or {}).get("items")
        except RpcError:
            items = None
        if items:
            _INSTRUMENTS_CACHE["items"] = items
            _INSTRUMENTS_CACHE["ts"] = time.time()
        else:
            _INSTRUMENTS_CACHE["items"] = INSTRUMENTS  # static fallback
    return _INSTRUMENTS_CACHE["items"]


# ---------------------------------------------------------------- run context

class RunCtx:
    def __init__(self, row, opts: dict):
        self.run_id = row["id"]
        self.conversation_id = row["conversation_id"]
        self.user_id = row["user_id"]
        self.user = opts.get("user") or {"id": row["user_id"]}
        self.input = row["input"] or ""
        model_cfg = opts.get("model_cfg") or {}
        self.model = row["model"] or model_cfg.get("id") or None
        self.model_base_url = model_cfg.get("base_url") or None
        self.model_api_key = model_cfg.get("api_key") or None
        self.model_cost = (
            int(model_cfg["cost_per_call"])
            if model_cfg.get("cost_per_call") is not None
            else config.COST_LLM_CALL
        )
        self.approval_mode = row["approval_mode"] or "ask"
        self.skill_ids = opts.get("skill_ids") or []
        arts = cs.latest_conversation_artifacts(self.conversation_id)
        self.active_strategy_id = opts.get("active_strategy_id") or arts.get("strategy")
        self.active_factor_id = opts.get("active_factor_id") or arts.get("factor")
        self.template_id = opts.get("template_id")
        self.translate_ctx = opts.get("translate_ctx")
        self.provider = "offline"
        self.input_message_id = opts.get("input_message_id")
        self.message_id = opts.get("output_message_id") or cs.output_message_id(self.run_id)
        exclude = {x for x in (self.input_message_id, self.message_id) if x}
        hist = cs.list_history_messages(self.conversation_id, exclude_ids=exclude, limit=20)
        # Fallback guard if input_message_id was not in _RUN_OPTS (e.g. recovered run)
        if not self.input_message_id and hist and hist[-1].get("role") == "user" and hist[-1].get("content") == self.input:
            hist = hist[:-1]
        self.history: list[dict] = hist

    # ---- part helpers -------------------------------------------------
    def text(self, text: str) -> None:
        """Emit text in small chunks so the client renders a streaming effect."""
        part = cs.add_part(self.run_id, self.message_id, "text", "text/plain", "streaming", "",
                           {"provider": self.provider})
        chunk = 36
        for i in range(0, len(text), chunk):
            cs.append_text(self.run_id, self.message_id, part["part_id"], text[i:i + chunk])
            time.sleep(0.045)
        cs.update_part(self.run_id, self.message_id, part["part_id"], status="done")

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
    code_preview = str(payload.get("code") or (payload.get("draft") or {}).get("code") or "")[:3000]
    meta = {"approval_id": aid, "run_id": ctx.run_id, "action": action, "target": target, "summary": summary}
    if code_preview:
        meta["code_preview"] = code_preview
    cs.emit(ctx.run_id, "approval_required", meta)
    part = cs.add_part(ctx.run_id, ctx.message_id, "approval", f"approval/{action}", "pending", "", meta)
    st = cs.wait_approval(ctx.run_id, aid)
    cs.update_part(ctx.run_id, ctx.message_id, part["part_id"], status=st, data={**meta, "result": st})
    if st == "expired":
        raise Cancelled()
    return st


# ---------------------------------------------------------------- tools (RPC-backed)

def tool_validate_code(ctx: RunCtx, args: dict) -> dict:
    code = args.get("code") or ""
    if args.get("code_type") or args.get("asset_type") == "factor":
        v = _rpc_safe(lambda: research_rpc.post(
            P + "/factor/validate-code", user=ctx.user,
            json_body={"code": code, "code_type": args.get("code_type") or "formula",
                       "market": args.get("market") or "stock", "scope": "full"}))
    else:
        v = _rpc_safe(lambda: research_rpc.post(
            P + "/strategy/validate-code", user=ctx.user,
            json_body={"code": code, "market": args.get("market") or "stock",
                       "reference_market": args.get("reference_market") or "stock", "scope": "full"}))
    if not isinstance(v, dict):
        return {"ok": False, "summary": str(v)}
    errors = v.get("errors") or []
    return {"ok": bool(v.get("ok")), "errors": errors, "code_hash": v.get("code_hash"),
            "summary": "校验通过" if v.get("ok") else f"校验未通过：{errors[0]['message'] if errors else '未知错误'}"}


def tool_create_strategy(ctx: RunCtx, args: dict) -> dict:
    draft = args.get("draft") or {}
    name = (draft.get("name") or "Agent 生成策略").strip()[:60]
    market = draft.get("market") or "stock"
    reference = draft.get("reference_market") or ("futures" if market == "futures" else "stock")
    code = draft.get("code") or ""
    v = tool_validate_code(ctx, {"code": code, "market": market, "reference_market": reference})
    if not v.get("ok"):
        return {"ok": False, "errors": v.get("errors"), "summary": "生成的策略代码未通过校验，未创建"}
    st = _approve(ctx, "strategy_create", "strategy", {**draft, "market": market, "reference_market": reference},
                  f"创建策略「{name}」（{market}/{reference}），代码已通过校验")
    if st != "approved":
        return {"ok": False, "summary": f"用户{'拒绝' if st == 'rejected' else '未批准'}创建策略「{name}」"}
    created = _rpc_safe(lambda: research_rpc.post(
        P + "/strategy", user=ctx.user,
        json_body={"name": name, "description": draft.get("description") or "",
                   "market": market, "reference_market": reference}))
    if not isinstance(created, dict) or not created.get("id"):
        return {"ok": False, "summary": f"research 创建策略失败：{created}"}
    sid = created["id"]
    patched = _rpc_safe(lambda: research_rpc.call(
        "PATCH", P + f"/strategy/{sid}", user=ctx.user, json_body={"code": code, "revision": 1}))
    if isinstance(patched, dict) and patched.get("ok") is False:
        return {"ok": False, "summary": f"research 写入策略代码失败：{patched.get('summary') or patched}"}
    cs.link_artifact(ctx.conversation_id, "strategy", sid)
    ctx.card("card/strategy", {"asset_type": "strategy", "id": sid, "strategy_id": sid, "name": name,
                               "market": market, "reference_market": reference,
                               "entry": f"/strategies/{sid}", "code_hash": v.get("code_hash")})
    return {"ok": True, "strategy_id": sid, "name": name, "summary": f"策略「{name}」已创建（id={sid}）"}


def tool_edit_strategy(ctx: RunCtx, args: dict) -> dict:
    sid = args.get("strategy_id") or ctx.active_strategy_id
    if not sid:
        return {"ok": False, "summary": "缺少 strategy_id"}
    current = _rpc_safe(lambda: research_rpc.get(P + f"/strategy/{sid}", user=ctx.user))
    if not isinstance(current, dict) or not current.get("id"):
        return {"ok": False, "summary": f"策略不存在（id={sid}）"}
    code = args.get("code") or (args.get("draft") or {}).get("code") or current.get("code") or ""
    v = tool_validate_code(ctx, {"code": code, "market": current.get("market"),
                                 "reference_market": current.get("reference_market")})
    if not v.get("ok"):
        return {"ok": False, "errors": v.get("errors"), "summary": f"新代码未通过校验，未修改：{v.get('summary')}"}
    st = _approve(ctx, "strategy_edit", f"strategy:{sid}", {"strategy_id": sid, "code": code},
                  f"修改策略「{current.get('name')}」代码（修订 Rev.{current.get('revision')} → Rev.{(current.get('revision') or 1) + 1}），已通过沙箱校验")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准修改"}
    fresh = _rpc_safe(lambda: research_rpc.get(P + f"/strategy/{sid}", user=ctx.user))
    rev = fresh.get("revision") if isinstance(fresh, dict) and fresh.get("revision") is not None else current.get("revision")
    r = _rpc_safe(lambda: research_rpc.call(
        "PATCH", P + f"/strategy/{sid}", user=ctx.user,
        json_body={"code": code, "revision": rev}))
    if isinstance(r, dict) and (r.get("revision") is not None or r.get("id")):
        cs.link_artifact(ctx.conversation_id, "strategy", sid)
        ctx.card("card/strategy", {"asset_type": "strategy", "id": sid, "strategy_id": sid,
                                   "name": current.get("name"), "market": current.get("market"),
                                   "reference_market": current.get("reference_market"),
                                   "entry": f"/strategies/{sid}", "code_hash": v.get("code_hash")})
        return {"ok": True, "strategy_id": sid, "revision": r.get("revision"),
                "summary": f"策略「{current.get('name')}」代码已更新（Rev.{r.get('revision')}）"}
    return {"ok": False, "summary": f"research 更新策略失败：{r}"}


def _poll_research_run(ctx: RunCtx, path: str, timeout: float = 240.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        _chk_cancel(ctx.run_id)
        snap = _rpc_safe(lambda: research_rpc.get(path, user=ctx.user))
        if isinstance(snap, dict) and snap.get("status") in ("succeeded", "failed", "cancelled"):
            return snap
        time.sleep(1.0)
    return {"status": "timeout", "metrics": None, "error": "等待超时"}


def tool_run_backtest(ctx: RunCtx, args: dict) -> dict:
    sid = args.get("strategy_id") or ctx.active_strategy_id
    strat = _rpc_safe(lambda: research_rpc.get(P + f"/strategy/{sid}", user=ctx.user))
    strat_name = strat.get("name") if isinstance(strat, dict) else sid
    st = _approve(ctx, "run_backtest", f"strategy:{sid}", {"strategy_id": sid},
                  f"对策略「{strat_name}」发起回测（消耗 {config.COST_BACKTEST} 算力）")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准回测"}
    sub = _rpc_safe(lambda: research_rpc.post(P + f"/strategy/run-backtest/{sid}", user=ctx.user))
    if not isinstance(sub, dict) or not sub.get("run_id"):
        return {"ok": False, "summary": f"research 提交回测失败：{sub}"}
    engine_run_id = sub["run_id"]
    result = _poll_research_run(ctx, P + f"/strategy-runs/{engine_run_id}")
    m = result.get("metrics") or {}
    ctx.card("card/run_result", {"run_type": "backtest", "run_id": engine_run_id, "strategy_id": sid,
                                 "status": result.get("status"), "metrics": m,
                                 "entry": f"/history?run_id={engine_run_id}"})
    if result.get("status") != "succeeded":
        return {"ok": False, "run_id": engine_run_id, "summary": f"回测失败：{result.get('error')}"}
    return {"ok": True, "run_id": engine_run_id, "metrics": m,
            "summary": f"回测完成：总收益 {m.get('total_return')}，最大回撤 {m.get('max_drawdown')}，交易 {m.get('trade_count')} 笔"}


def tool_create_factor(ctx: RunCtx, args: dict) -> dict:
    draft = args.get("draft") or {}
    name = (draft.get("name") or "Agent 生成因子").strip()[:60]
    market = draft.get("market") or "stock"
    code_type = draft.get("code_type") or "formula"
    code = draft.get("code") or ""
    v = tool_validate_code(ctx, {"code": code, "code_type": code_type, "market": market, "asset_type": "factor"})
    if not v.get("ok"):
        return {"ok": False, "errors": v.get("errors"), "summary": "因子代码未通过校验，未创建"}
    st = _approve(ctx, "factor_create", "factor", {**draft, "market": market, "code_type": code_type},
                  f"创建因子「{name}」（{code_type}/{market}），代码已通过校验")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准创建因子"}
    created = _rpc_safe(lambda: research_rpc.post(
        P + "/factor", user=ctx.user,
        json_body={"name": name, "description": draft.get("description") or "", "market": market}))
    if not isinstance(created, dict) or not created.get("id"):
        return {"ok": False, "summary": f"research 创建因子失败：{created}"}
    fid = created["id"]
    _rpc_safe(lambda: research_rpc.call(
        "PATCH", P + f"/factor/{fid}", user=ctx.user,
        json_body={"code": code, "code_type": code_type, "revision": 1}))
    cs.link_artifact(ctx.conversation_id, "factor", fid)
    ctx.card("card/factor", {"asset_type": "factor", "id": fid, "factor_id": fid, "name": name, "market": market,
                             "code_type": code_type, "entry": f"/factors/{fid}"})
    return {"ok": True, "factor_id": fid, "summary": f"因子「{name}」已创建（id={fid}）"}


def tool_edit_factor(ctx: RunCtx, args: dict) -> dict:
    fid = args.get("factor_id") or ctx.active_factor_id
    if not fid:
        return {"ok": False, "summary": "缺少 factor_id"}
    current = _rpc_safe(lambda: research_rpc.get(P + f"/factor/{fid}", user=ctx.user))
    if not isinstance(current, dict) or not current.get("id"):
        return {"ok": False, "summary": f"因子不存在（id={fid}）"}
    code = args.get("code") or (args.get("draft") or {}).get("code") or current.get("code") or ""
    code_type = args.get("code_type") or (args.get("draft") or {}).get("code_type") or current.get("code_type") or "formula"
    v = tool_validate_code(ctx, {"code": code, "code_type": code_type, "market": current.get("market"), "asset_type": "factor"})
    if not v.get("ok"):
        return {"ok": False, "errors": v.get("errors"), "summary": f"因子代码未通过校验，未修改：{v.get('summary')}"}
    st = _approve(ctx, "factor_edit", f"factor:{fid}", {"factor_id": fid, "code": code, "code_type": code_type},
                  f"修改因子「{current.get('name')}」定义（修订 Rev.{current.get('revision')} → Rev.{(current.get('revision') or 1) + 1}）")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准修改因子"}
    fresh = _rpc_safe(lambda: research_rpc.get(P + f"/factor/{fid}", user=ctx.user))
    rev = fresh.get("revision") if isinstance(fresh, dict) and fresh.get("revision") is not None else current.get("revision")
    r = _rpc_safe(lambda: research_rpc.call(
        "PATCH", P + f"/factor/{fid}", user=ctx.user,
        json_body={"code": code, "code_type": code_type, "revision": rev}))
    if isinstance(r, dict) and (r.get("revision") is not None or r.get("id")):
        cs.link_artifact(ctx.conversation_id, "factor", fid)
        ctx.card("card/factor", {"asset_type": "factor", "id": fid, "factor_id": fid,
                                 "name": current.get("name"), "market": current.get("market"),
                                 "code_type": code_type, "entry": f"/factors/{fid}"})
        return {"ok": True, "factor_id": fid, "revision": r.get("revision"),
                "summary": f"因子「{current.get('name')}」已更新（Rev.{r.get('revision')}）"}
    return {"ok": False, "summary": f"research 更新因子失败：{r}"}


def tool_run_factor_analysis(ctx: RunCtx, args: dict) -> dict:
    fid = args.get("factor_id") or ctx.active_factor_id
    fac = _rpc_safe(lambda: research_rpc.get(P + f"/factor/{fid}", user=ctx.user))
    fac_name = fac.get("name") if isinstance(fac, dict) else fid
    st = _approve(ctx, "run_factor_analysis", f"factor:{fid}", {"factor_id": fid},
                  f"对因子「{fac_name}」发起因子分析（消耗 {config.COST_FACTOR_ANALYSIS} 算力）")
    if st != "approved":
        return {"ok": False, "summary": "用户未批准分析"}
    sub = _rpc_safe(lambda: research_rpc.post(P + f"/factor/run-analysis/{fid}", user=ctx.user))
    if not isinstance(sub, dict) or not sub.get("run_id"):
        return {"ok": False, "summary": f"research 提交因子分析失败：{sub}"}
    engine_run_id = sub["run_id"]
    result = _poll_research_run(ctx, P + f"/factor-runs/{engine_run_id}")
    if result.get("status") != "succeeded":
        return {"ok": False, "run_id": engine_run_id, "summary": f"因子分析失败：{result.get('error')}"}
    fd = result.get("factor_data") or {}
    ctx.card("card/run_result", {"run_type": "factor_analysis", "run_id": engine_run_id, "factor_id": fid,
                                 "status": "succeeded", "factor_data": fd,
                                 "entry": f"/history?run_id={engine_run_id}"})
    return {"ok": True, "run_id": engine_run_id, "ic_mean": fd.get("ic_mean"),
            "summary": f"因子分析完成：IC 均值 {fd.get('ic_mean')}"}


def tool_query_market(ctx: RunCtx, args: dict) -> dict:
    symbol = args.get("symbol") or "600519.SH"
    snap = None
    for market in (args.get("market"), "stock", "futures", "index"):
        if not market:
            continue
        snap = _rpc_safe(lambda m=market: market_rpc.get(
            P + "/market/snapshot", user=ctx.user, params={"market": m, "symbol": symbol}))
        if isinstance(snap, dict) and snap.get("symbol"):
            break
        snap = None
    if not snap:
        return {"ok": False, "summary": f"标的 {symbol} 行情查询失败（market 服务不可用或标的不存在）"}
    return {"ok": True, "snapshot": snap,
            "summary": f"{snap.get('name')}（{symbol}）最新 {snap.get('last')}，涨跌 {snap.get('change_pct')}%"}


def tool_resolve_symbol(ctx: RunCtx, args: dict) -> dict:
    q = str(args.get("name_or_code") or "").strip()
    if not q:
        return {"ok": False, "resolved": [], "summary": "name_or_code 不能为空"}
    hits = _rpc_safe(lambda: market_rpc.get(
        P + "/market/instruments", user=ctx.user, params={"q": q, "limit": 5}, timeout=5.0))
    items = (hits or {}).get("items") if isinstance(hits, dict) else None
    if items is None:
        return {"ok": False, "resolved": [], "summary": f"标的搜索失败：{q}（market 服务不可用）"}
    resolved = [{"symbol": i.get("symbol"), "name": i.get("name")} for i in items if i.get("symbol")]
    return {"ok": True, "resolved": resolved,
            "summary": f"解析「{q}」→ " + (", ".join(f"{h['symbol']} {h['name']}" for h in resolved) if resolved else f"未找到标的「{q}」")}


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
    srun = detail.get("skill_run_detail") or {}
    parsed_out = None
    try:
        parsed_out = json.loads((srun.get("stdout") or "").strip().splitlines()[-1])
    except Exception:
        parsed_out = None
    ctx.card("card/skill_run", {"skill_id": skill_id, "skill_run": srun,
                                "summary": detail.get("summary")})
    return {"ok": detail.get("status") == "succeeded", "skill_id": skill_id,
            "output": parsed_out, "summary": detail.get("summary")}


TOOLS: dict[str, Callable[[RunCtx, dict], dict]] = {
    "resolve_symbol": tool_resolve_symbol,
    "create_strategy": tool_create_strategy,
    "edit_strategy": tool_edit_strategy,
    "validate_code": tool_validate_code,
    "run_backtest": tool_run_backtest,
    "create_factor": tool_create_factor,
    "edit_factor": tool_edit_factor,
    "run_factor_analysis": tool_run_factor_analysis,
    "query_market": tool_query_market,
    "translate_strategy": tool_translate_strategy,
    "skill_execute": tool_skill_execute,
}


def call_tool(ctx: RunCtx, tool: str, args: dict) -> dict:
    part_id = ctx.activity(tool, args)
    try:
        result = TOOLS[tool](ctx, args) or {}
        summary = str(result.get("summary") or json.dumps(result, ensure_ascii=False)[:300])
    except ApiError as e:
        result, summary = {"ok": False, "error": e.message}, f"工具执行失败：{e.message}"
    ctx.activity_done(part_id, tool, args, summary, ok=bool(result.get("ok", True)))
    # one event per tool call: the activity part is created above; this event carries
    # the args + result summary and is merged by part_id on the client (no duplicate rows).
    cs.emit(ctx.run_id, "tool_call", {"tool": tool, "args": args, "result_summary": summary,
                                      "part_id": part_id})
    return result


# ---------------------------------------------------------------- LLM path

def _instruments_text() -> str:
    """Capability statement + a few examples (NOT a whitelist): full A-share universe
    is supported; unknown names/codes must go through the resolve_symbol tool."""
    examples = []
    for i in _instruments()[:10]:
        examples.append(f"- {i.get('symbol')} {i.get('name')}（{i.get('market')}/{i.get('asset_type')}）")
    return "\n".join(examples)


def _system_prompt() -> str:
    return f"""你是 QuantAstral 对话式量化研究平台的量化研究 Agent。用户会用中文提出量化研究需求，你通过调用工具完成任务。

支持全部 A 股（代码格式 600xxx.SH / 000xxx.SZ / 300xxx.SZ / 688xxx.SH）、场内 ETF 与期货主连（RB/CU/IF/AU）。
以下是部分示例标的（不是白名单，任何符合上述格式的 A 股代码都可用）：
{_instruments_text()}

重要：用户提到股票名称时，若不确定代码，必须先调用 resolve_symbol 工具查询，不要以“不在标的列表中”为由拒绝。

可用工具（每轮输出一个 JSON 对象选择下一步）：
- resolve_symbol: args={{"name_or_code": "<名称或代码>"}} — 按名称/代码搜索标的，返回候选 [{{symbol,name}}]；不确定代码时先调它
- create_strategy: args={{"draft": {{"name", "description", "market": "stock|futures", "reference_market": "stock|etf|futures", "code"}}}} — 创建策略（副作用，需审批）
- edit_strategy: args={{"strategy_id", "code"}} — 修改策略代码（副作用，需审批）
- validate_code: args={{"code", "market", "reference_market"}} 或 {{"code", "code_type", "market"}} — 校验代码
- run_backtest: args={{"strategy_id"}} — 对策略发起回测并等待结果（副作用，需审批）
- create_factor: args={{"draft": {{"name", "description", "market", "code_type": "formula|python", "code"}}}} — 创建因子（副作用，需审批）
- edit_factor: args={{"factor_id", "code", "code_type": "formula|python"}} — 修改已有因子定义（副作用，需审批）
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
3. 用户消息中已给出完整标的代码（如 300308.SZ、600519.SH、RB）时直接使用该代码，禁止再调用 resolve_symbol 或以“需要先确认代码”为由拒绝执行；只有仅有中文名称或裸 6 位数字时才先 resolve_symbol。
4. 回复使用中文，简洁专业。
5. 【禁止口头确认】不要用回复文本向用户请求"是否创建/是否运行/请确认"——所有需要确认的副作用操作直接调用对应工具，平台会自动弹出审批卡让用户批准或拒绝。只要用户的原始请求里表达了意图（如"写一个…策略""并回测"），就应当依次调用工具完成全流程，不得中断等待口头确认。
6. 用户消息只包含补充信息或澄清回答时，结合上下文继续执行原任务。
7. 永远不要输出「抱歉/无法执行」类的拒绝文本——用户请求在平台能力范围内一律通过工具完成。"""


def _user_prompt(ctx: RunCtx) -> str:
    extra = []
    if ctx.active_strategy_id:
        extra.append(f"当前会话关联/激活策略 id: {ctx.active_strategy_id}（若用户要求修改或回测已有策略可直接引用；若要求创建新策略请调用 create_strategy）")
    if ctx.active_factor_id:
        extra.append(f"当前会话关联/激活因子 id: {ctx.active_factor_id}（若用户要求分析已有因子可直接引用；若要求创建新因子请调用 create_factor）")
    if ctx.skill_ids:
        extra.append(f"用户选择的 QuantSkill: {ctx.skill_ids}")
    if ctx.translate_ctx:
        extra.append(f"（转写任务，来源平台 {ctx.translate_ctx.get('source_platform')}）")
    tail = ("\n" + "\n".join(extra)) if extra else ""
    return ctx.input + tail


def _slim_tool_args(args: dict) -> dict:
    """Keep historical tool args compact while preserving strategy/factor code up to 2400 chars."""
    if not isinstance(args, dict):
        return {}
    out: dict = {}
    for k, v in args.items():
        if k == "draft" and isinstance(v, dict):
            d = dict(v)
            if isinstance(d.get("code"), str) and len(d["code"]) > 2400:
                d["code"] = d["code"][:2400] + "\n# ...[truncated]"
            out[k] = d
        elif isinstance(v, str) and len(v) > 2400:
            out[k] = v[:2400] + "...[truncated]"
        else:
            out[k] = v
    return out


def _build_history_msgs(ctx: RunCtx) -> list[dict]:
    """Replay prior conversation turns in the exact JSON tool/reply protocol expected by llm_flow."""
    out: list[dict] = []
    for m in ctx.history:
        role = m.get("role")
        content = (m.get("content") or "").strip()
        if role == "user":
            if content:
                out.append({"role": "user", "content": content})
        elif role == "assistant":
            parts = m.get("parts") or []
            for p in parts:
                if p.get("kind") == "activity":
                    d = p.get("data") or {}
                    tool_name = d.get("tool") or ""
                    if not tool_name:
                        continue
                    slim_args = _slim_tool_args(d.get("args") or {})
                    out.append({
                        "role": "assistant",
                        "content": json.dumps({"action": "tool", "tool": tool_name, "args": slim_args},
                                              ensure_ascii=False, default=str),
                    })
                    out.append({
                        "role": "user",
                        "content": json.dumps({
                            "tool": tool_name,
                            "result": {
                                "ok": p.get("status") != "failed",
                                "summary": d.get("result_summary") or "",
                            },
                        }, ensure_ascii=False, default=str),
                    })
            if content:
                out.append({
                    "role": "assistant",
                    "content": json.dumps({"action": "reply", "text": content}, ensure_ascii=False),
                })
    return out


def _history_plain_text(ctx: RunCtx) -> str:
    """Prior messages ordered user-turns-first (newest first) for offline fallback symbol resolution."""
    users = [(m.get("content") or "").strip() for m in reversed(ctx.history) if m.get("role") == "user"]
    assistants = [(m.get("content") or "").strip() for m in reversed(ctx.history) if m.get("role") == "assistant"]
    chunks = [c for c in (users + assistants) if c]
    return "\n".join(chunks)[:4000]


def _pre_resolve_symbols(ctx: RunCtx) -> Optional[str]:
    """Silently resolve bare 6-digit A-share codes mentioned by the user and inject the
    result into the LLM context. No tool_call parts are emitted for speculative lookups —
    Chinese names are resolved by the LLM itself via the resolve_symbol tool."""
    text = ctx.input or ""
    queries = [c for c in extract_code_tokens(text) if not any(i["symbol"] == c for i in INSTRUMENTS)]
    snippets = []
    for q in queries[:2]:
        try:
            result = TOOLS["resolve_symbol"](ctx, {"name_or_code": q})
        except ApiError:
            continue
        if result.get("resolved"):
            snippets.append(str(result.get("summary") or ""))
    return "\n".join(f"[标的解析] {s}" for s in snippets if s) or None


_TOOL_ALIASES = {
    "backtest": "run_backtest", "run_backtesting": "run_backtest",
    "create_strategy_and_backtest": "create_strategy",
    "create_strategy_draft": "create_strategy", "strategy": "create_strategy",
    "update_strategy": "edit_strategy", "modify_strategy": "edit_strategy", "repair_strategy": "edit_strategy", "optimize_strategy": "edit_strategy",
    "create_factor_draft": "create_factor", "factor": "create_factor",
    "update_factor": "edit_factor", "modify_factor": "edit_factor", "optimize_factor": "edit_factor",
    "run_factor": "run_factor_analysis", "analyze_factor": "run_factor_analysis",
    "market": "query_market", "quote": "query_market", "get_market": "query_market",
    "resolve": "resolve_symbol", "resolve_symbol_tool": "resolve_symbol",
    "validate": "validate_code", "validate_strategy": "validate_code",
    "translate": "translate_strategy", "skill": "skill_execute", "run_skill": "skill_execute",
}


def _resolve_tool_name(raw: str) -> str:
    """Normalize an LLM-emitted tool name: strip whitespace/quotes, unify case,
    apply aliases, then fuzzy-match against the registry (difflib)."""
    name = raw.strip().strip('`"\'').strip().lower().replace("-", "_").replace(" ", "_")
    if name in TOOLS:
        return name
    if name in _TOOL_ALIASES:
        return _TOOL_ALIASES[name]
    import difflib
    close = difflib.get_close_matches(name, TOOLS.keys(), n=1, cutoff=0.75)
    return close[0] if close else raw.strip()


_CONFIRM_RE = re.compile(r"是否(创建|运行|回测|执行|确认)|请确认|请批准|要不要|等你确认|等待确认|确认后|抱歉.{0,30}不能|无法直接|不能直接使用|必须先(调用|用|确认|查询)|请(提供|补充|确认).{0,8}代码")


def _flow_called_tool(ctx: RunCtx) -> bool:
    """True if this run already emitted at least one activity/tool part."""
    try:
        parts = cs._uj(cs._load_message(ctx.message_id)["parts"], []) or []
    except Exception:
        return False
    return any(p.get("kind") in ("activity", "tool_call") for p in parts)


def llm_flow(ctx: RunCtx) -> str:
    resolved = _pre_resolve_symbols(ctx)
    user_msg = _user_prompt(ctx)
    if resolved:
        user_msg += "\n" + resolved
    msgs = [{"role": "system", "content": _system_prompt()}]
    msgs.extend(_build_history_msgs(ctx))
    msgs.append({"role": "user", "content": user_msg})
    unknown_streak = 0
    nudged = False
    for _round in range(8):
        _chk_cancel(ctx.run_id)
        chat_kw: dict[str, Any] = {"model": ctx.model}
        if ctx.model_base_url:
            chat_kw["base_url"] = ctx.model_base_url
        if ctx.model_api_key:
            chat_kw["api_key"] = ctx.model_api_key
        raw = client.chat(msgs, **chat_kw)
        _charge_llm(ctx)
        ctx.provider = "openai-compat"
        obj = client.parse_json_obj(raw)
        if obj is None:
            ctx.text("（模型输出格式异常，已自动切换离线模式处理本次请求）")
            return offline_flow(ctx)
        if obj.get("action") == "reply":
            reply_text = str(obj.get("text") or "")
            # The LLM sometimes asks for verbal confirmation ("请确认是否创建") instead of
            # calling the side-effect tool — nudge it once to execute via tools; the platform
            # approval card is the confirmation channel, not chat text.
            if not nudged and _CONFIRM_RE.search(reply_text) and not _flow_called_tool(ctx):
                nudged = True
                msgs.append({"role": "assistant", "content": raw})
                msgs.append({"role": "user", "content": (
                    "确认。请结合对话历史直接调用相应工具完成用户请求（副作用工具会自动弹出审批卡），"
                    "不要再次口头询问。输出 JSON 工具调用。")})
                continue
            ctx.text(reply_text)
            return "succeeded"
        tool = _resolve_tool_name(str(obj.get("tool") or ""))
        args = obj.get("args") or {}
        if tool not in TOOLS:
            unknown_streak += 1
            if unknown_streak >= 3:
                ctx.text("（模型连续调用未知工具，已自动切换离线模式完成本次请求）")
                return offline_flow(ctx)
            msgs.append({"role": "assistant", "content": raw})
            msgs.append({"role": "user", "content": json.dumps(
                {"error": f"未知工具 {obj.get('tool')}，可用：{sorted(TOOLS)}。请严格从上述工具中选择并重新输出 JSON。"}, ensure_ascii=False)})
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
- “查一下沪深300ETF行情” —— 查询行情快照
- “转写一段通达信/文华/VN.py/MT5 策略” —— 外部策略转写
- 运行 QuantSkill：市场风险雷达、均线交叉扫描、滚动Beta、配对相关性、资金拥挤监控"""


def offline_flow(ctx: RunCtx) -> str:
    text = ctx.input or ""
    hist_text = _history_plain_text(ctx)
    did = False

    for sid in ctx.skill_ids or []:
        call_tool(ctx, "skill_execute", {"skill_id": sid, "inputs": {}})
        did = True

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

    if ctx.active_strategy_id and any(k in text for k in ("修复", "优化", "edit_strategy", "转化为完整可运行的交易策略")):
        draft = offline.build_strategy_draft(text, context_text=hist_text)
        result = call_tool(ctx, "edit_strategy", {"strategy_id": ctx.active_strategy_id, "code": draft["code"]})
        ctx.text(f"已针对策略（id={ctx.active_strategy_id}）生成符合规范的更新代码并提交修改审批。{result.get('summary')}")
        return "succeeded"

    if ctx.active_factor_id and any(k in text for k in ("优化因子", "edit_factor")):
        draft = offline.build_factor_draft(text, context_text=hist_text)
        result = call_tool(ctx, "edit_factor", {"factor_id": ctx.active_factor_id, "code": draft["code"], "code_type": draft["code_type"]})
        ctx.text(f"已针对因子（id={ctx.active_factor_id}）生成优化定义并提交修改审批。{result.get('summary')}")
        return "succeeded"

    if "因子" in text:
        draft = offline.build_factor_draft(text, context_text=hist_text)
        result = call_tool(ctx, "create_factor", {"draft": draft})
        reply = f"已为你生成因子「{draft['name']}」并走审批流。{result.get('summary')}"
        if "分析" in text or "ic" in text.lower():
            if result.get("ok"):
                r2 = call_tool(ctx, "run_factor_analysis", {"factor_id": result.get("factor_id")})
                reply += f"\n{r2.get('summary')}"
        ctx.text(reply)
        return "succeeded"

    strategy_kw = any(k in text for k in ("策略", "均线", "量化", "金叉", "死叉", "轮动", "突破"))
    backtest_kw = any(k in text for k in ("回测", "跑一次", "测一下"))
    if strategy_kw:
        draft = offline.build_strategy_draft(text, context_text=hist_text)
        note = draft.pop("_note", None)
        result = call_tool(ctx, "create_strategy", {"draft": draft})
        reply = (f"已为你生成策略「{draft['name']}」（{draft['market']}，标的 {draft['symbols']}），"
                 f"代码为双均线交叉实现并通过校验，等待审批入库。{result.get('summary')}")
        if note:
            reply = f"⚠️ {note}\n" + reply
        if backtest_kw and result.get("ok"):
            r2 = call_tool(ctx, "run_backtest", {"strategy_id": result.get("strategy_id")})
            reply += f"\n{r2.get('summary')}"
        ctx.text(reply)
        return "succeeded"

    if any(k in text for k in ("行情", "价格", "涨跌", "快照", "查一下", "查询")):
        result = call_tool(ctx, "query_market", {"symbol": offline.detect_symbol(text, context_text=hist_text)})
        ctx.text(result.get("summary") or "查询完成")
        return "succeeded"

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
    row = cs.db.one("SELECT * FROM agent_runs WHERE id=?", (run_id,))
    if row is None:
        return
    opts = cs.get_run_options(run_id)
    cs.set_run_status(run_id, "running")
    cs.emit(run_id, "run_started", {"conversation_id": row["conversation_id"], "input": row["input"][:200]})
    ctx = RunCtx(row, opts)
    status, error = "succeeded", None
    try:
        has_llm = bool(ctx.model_api_key and os.getenv("QA_LLM_DISABLE", "") != "1") or client.llm_available()
        if has_llm:
            try:
                status = llm_flow(ctx)
            except ApiError as e:
                if e.code == 50301:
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
    _notify_end(ctx, status, error)
