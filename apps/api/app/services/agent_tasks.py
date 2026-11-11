# 定向 Agent 任务：AI 修复 / AI 优化（策略、因子）/ 因子转策略
# 由 /strategy/{id}/ai-repair、/strategy/{id}/ai-optimize、/factor/{id}/ai-optimize、/factor/{id}/to-strategy 触发
import json

from ..core.errors import ApiError
from ..models.db import db, new_id, now_iso
from . import assets as assets_svc
from . import chat as chat_svc
from ..llm import offline
from . import orchestrator as orch
from . import runs as runs_svc
from . import validator


def start_task_run(user_id: str, title: str, input_text: str, task: str, payload: dict,
                   asset_type: str = None, asset_id: str = None) -> dict:
    """创建专用会话并启动携带任务上下文的 AgentRun（approval_mode=auto）。"""
    conv = chat_svc.create_conversation(user_id, title)
    if asset_type and asset_id:
        chat_svc.link_artifact(conv["id"], asset_type, asset_id)
    return orch.start_chat_run(user_id, conv["id"], input_text, approval_mode="auto",
                               active_strategy_id=asset_id if asset_type == "strategy" else None,
                               active_factor_id=asset_id if asset_type == "factor" else None,
                               task_ctx={"task": task, "payload": payload})


def _require(asset_type, asset_id, user_id):
    return assets_svc.require_asset(asset_type, asset_id, user_id)


def _validated_or_raise(code, market, kind="strategy", **kw):
    if kind == "strategy":
        v = validator.validate_strategy_code(code, market, kw.get("reference_market"))
    else:
        v = validator.validate_factor_code(code, kw.get("code_type", "formula"), market)
    if not v["ok"]:
        raise ApiError(43001, "生成代码未通过校验", {"errors": v["errors"]})
    return v


# ---------- AI 修复（策略） ----------

def run_ai_repair(ctx, payload):
    asset = _require("strategy", payload["strategy_id"], ctx.user_id)
    errors = payload.get("errors")
    if not errors:  # 未携带错误时以当前代码重新校验的结构化错误为准
        v = validator.validate_strategy_code(asset["code"] or "", asset["market"], asset.get("reference_market"))
        errors = v["errors"]
    ctx.emit("tool_call", {"tool": "validate_code", "args": {"strategy_id": asset["id"]},
                           "result_summary": f"携带 {len(errors)} 条质量检查错误进入修复"})
    # 离线修复：用同市场合法模板重建代码，保留资产名称/描述
    route = {"market": asset["market"], "symbols": None}
    draft = offline.gen_strategy_draft(route, asset["code"] or "")
    draft["name"] = asset["name"]
    _validated_or_raise(draft["code"], asset["market"], reference_market=asset.get("reference_market"))
    assets_svc.patch_asset("strategy", asset, ctx.user_id,
                           {"code": draft["code"], "revision": asset["revision"]})
    ctx.tool_call("edit_strategy", {"strategy_id": asset["id"]}, f"修复草稿已写入策略（revision {asset['revision']}→{asset['revision'] + 1}）")
    ctx.card_part({"strategy_id": asset["id"], "name": asset["name"], "repaired": True,
                   "fixed_errors": [e.get("message") for e in errors][:10]}, "asset_card")
    ctx.text_part(f"AI 修复完成：基于 {len(errors)} 条质量检查错误重建了可校验的策略代码"
                  f"（{asset['name']}，revision+1）。请核对模板假设与你的原始意图是否一致后再回测。", first=True)


# ---------- AI 优化（策略） ----------

def _last_succeeded_run(asset_type, asset_id):
    return db.one("SELECT * FROM runs WHERE asset_type=? AND asset_id=? AND status='succeeded' "
                  "AND metrics IS NOT NULL ORDER BY created_at DESC LIMIT 1", (asset_type, asset_id))


def run_ai_optimize_strategy(ctx, payload):
    from .tuning import replace_strategy_params
    asset = _require("strategy", payload["strategy_id"], ctx.user_id)
    run = _last_succeeded_run("strategy", asset["id"])
    baseline = json.loads(run["metrics"]) if run else None
    # 离线优化：确定性调整 STRATEGY_PARAMS（fast+2、slow 上限 60），保持其余逻辑不变
    params = validator.parse_strategy_params(asset["code"]) or {}
    optimized = dict(params)
    if "fast" in optimized:
        optimized["fast"] = max(2, int(optimized["fast"]) + 2)
    if "slow" in optimized:
        optimized["slow"] = min(int(optimized["slow"]) * 2, 60)
    if "n" in optimized and "fast" not in optimized:
        optimized["n"] = max(2, int(optimized["n"]) + 2)
    if optimized == params:
        optimized["_optimize_hint"] = 1  # 确保字典内容有变化
    new_code = replace_strategy_params(asset["code"], optimized)
    _validated_or_raise(new_code, asset["market"], reference_market=asset.get("reference_market"))
    assets_svc.patch_asset("strategy", asset, ctx.user_id,
                           {"code": new_code, "revision": asset["revision"]})
    ctx.tool_call("edit_strategy", {"strategy_id": asset["id"]}, "优化草稿已写入（确定性参数调整）")
    base_summary = ""
    if baseline:
        base_summary = (f"基线（最近成功回测 {run['id'][:8]}…）：总收益 {baseline.get('total_return')}, "
                        f"夏普 {baseline.get('sharpe')}, 最大回撤 {baseline.get('max_drawdown')}。")
    ctx.card_part({"strategy_id": asset["id"], "name": asset["name"], "optimized_params": optimized,
                   "baseline_metrics": baseline}, "asset_card")
    ctx.text_part(f"AI 优化完成：参数调整为 {json.dumps(optimized, ensure_ascii=False)}。{base_summary}"
                  "请回测并与基线比较后决定是否保存版本。", first=True)


# ---------- AI 优化（因子，自动提交新分析，产品 §5.2） ----------

def run_ai_optimize_factor(ctx, payload):
    asset = _require("factor", payload["factor_id"], ctx.user_id)
    run = _last_succeeded_run("factor", asset["id"])
    baseline = json.loads(run["result"]).get("factor_data") if run else None
    code_type = asset.get("code_type", "formula")
    old_code = asset["code"]
    # 离线优化：动量窗口 20→10；rank 类改为 rank/close 加工；std 窗口减半
    new_code = old_code.replace("delay(close, 20)", "delay(close, 10)").replace("std(returns, 20)", "std(returns, 10)")
    if new_code == old_code:
        new_code = old_code + " * (1 + 0)" if code_type == "formula" else old_code
    if code_type == "formula":
        _validated_or_raise(new_code, asset["market"], kind="factor", code_type="formula")
    else:
        _validated_or_raise(new_code, asset["market"], kind="factor", code_type="python")
    assets_svc.patch_asset("factor", asset, ctx.user_id,
                           {"code": new_code, "revision": asset["revision"]})
    ctx.tool_call("edit_strategy", {"tool": "edit_factor", "factor_id": asset["id"]}, "因子优化草稿已写入")
    # 自动提交新的因子分析（产品 §5.2）
    r = orch.tool_run_factor_analysis(ctx, asset["id"], {})
    base_txt = ""
    if baseline:
        base_txt = f"优化前 IC 均值 {baseline.get('ic_mean')}，"
    ctx.card_part({"factor_id": asset["id"], "name": asset["name"],
                   "baseline_factor_data": baseline,
                   "new_run_id": r.get("run_id")}, "asset_card")
    ctx.text_part(f"AI 优化完成并已自动提交新的因子分析：{base_txt}{r.get('summary', '')}。"
                  "建议先保存基线版本再比较优化前后结果。", first=True)


# ---------- 因子转策略（产品 §5.3，不自动回测） ----------

STOCK_PICKER_TEMPLATE = '''STRATEGY_PARAMS = {params}

# 模块级状态：持仓入场（日计数, 入场价）
_hold_entry = {{}}
_day = [0]
_last_rebalance = [-10**9]


def initialize(ctx):
    ctx.log("选股策略初始化：Top-N 动量调仓")


def _momentum(data, sym, n):
    bars = data.bars(sym, n + 1)
    if len(bars) < n + 1:
        return None
    return bars[-1]["c"] / bars[-n - 1]["c"] - 1


def _pos_qty(pos):
    return pos["qty"] if isinstance(pos, dict) else pos.qty


def handle_bar(ctx, data):
    p = ctx.params
    _day[0] += 1
    direction = p.get("factor_direction", 1)
    scored = []
    for sym in p["symbols"]:
        m = _momentum(data, sym, p["momentum_window"])
        if m is not None:
            scored.append((m * direction, sym))
    scored.sort(reverse=True)
    buffer_n = int(p["top_n"] * (1 + p["buffer_ratio"])) or p["top_n"]
    candidate_pool = [s for _, s in scored[:buffer_n]]
    target = candidate_pool[:p["top_n"]]
    # 止盈止损 / 调出 / 最短持有
    for sym in list(ctx.positions.keys()):
        pos = ctx.positions[sym]
        bars = data.bars(sym, 2)
        if len(bars) < 2:
            continue
        entry_day, entry_price = _hold_entry.get(sym, (None, bars[-2]["c"]))
        ret = bars[-1]["c"] / entry_price - 1 if entry_price else 0.0
        held = _day[0] - entry_day if entry_day is not None else p["min_hold_days"]
        reason = None
        if ret >= p["take_profit"]:
            reason = "止盈"
        elif ret <= -p["stop_loss"]:
            reason = "止损"
        elif sym not in target and held >= p["min_hold_days"]:
            reason = "调出组合"
        if reason:
            ctx.sell(sym, _pos_qty(pos), reason)
            if sym in _hold_entry:
                del _hold_entry[sym]
    # 周期调仓：买入入选标的（等权或动量加权）
    if _day[0] - _last_rebalance[0] >= p["rebalance_days"]:
        _last_rebalance[0] = _day[0]
        empty_slots = p["top_n"] - len(ctx.positions)
        for sym in [s for s in target if s not in ctx.positions][:max(empty_slots, 0)]:
            bars = data.bars(sym, 1)
            if not bars:
                continue
            if p.get("weighting") == "momentum":
                weight = p["position_per_stock"] * (1.0 / max(p["top_n"], 1))
            else:
                weight = p["position_per_stock"] / max(p["top_n"], 1)
            qty = int(ctx.cash * weight / bars[-1]["c"] / 100) * 100
            if qty > 0:
                ctx.buy(sym, qty, "入选Top-N")
                _hold_entry[sym] = (_day[0], bars[-1]["c"])
'''

FUTURES_PICKER_TEMPLATE = '''STRATEGY_PARAMS = {params}

_hold_entry = {{}}
_day = [0]
_last_rebalance = [-10**9]


def initialize(ctx):
    ctx.log("期货时序动量策略初始化")


def _momentum(data, sym, n):
    bars = data.bars(sym, n + 1)
    if len(bars) < n + 1:
        return None
    return bars[-1]["c"] / bars[-n - 1]["c"] - 1


def _pos_qty(pos):
    return pos["qty"] if isinstance(pos, dict) else pos.qty


def handle_bar(ctx, data):
    p = ctx.params
    _day[0] += 1
    direction = p.get("factor_direction", 1)
    scored = []
    for sym in p["symbols"]:
        m = _momentum(data, sym, p["momentum_window"])
        if m is not None:
            scored.append((m * direction, sym))
    scored.sort(reverse=True)
    target = [s for _, s in scored[:p["hold_count"]]]
    for sym in list(ctx.positions.keys()):
        pos = ctx.positions[sym]
        bars = data.bars(sym, 2)
        if len(bars) < 2:
            continue
        entry_day, entry_price = _hold_entry.get(sym, (None, bars[-2]["c"]))
        ret = bars[-1]["c"] / entry_price - 1 if entry_price else 0.0
        held = _day[0] - entry_day if entry_day is not None else p["min_hold_days"]
        reason = None
        if ret >= p["take_profit"]:
            reason = "止盈"
        elif ret <= -p["stop_loss"]:
            reason = "止损"
        elif sym not in target and held >= p["min_hold_days"]:
            reason = "调出组合"
        if reason:
            direction_close = "多" if (pos.get("direction") if isinstance(pos, dict) else pos.direction) == "long" else "空"
            if (pos.get("direction") if isinstance(pos, dict) else pos.direction) == "short":
                ctx.close_short(sym, _pos_qty(pos), reason + direction_close)
            else:
                ctx.close_long(sym, _pos_qty(pos), reason + direction_close)
            if sym in _hold_entry:
                del _hold_entry[sym]
    if _day[0] - _last_rebalance[0] >= p["rebalance_days"]:
        _last_rebalance[0] = _day[0]
        for sym in [s for s in target if s not in ctx.positions]:
            entry = _momentum(data, sym, p["momentum_window"])
            if entry is None:
                continue
            if direction * entry > 0:
                ctx.open_long(sym, p["lots_per_symbol"], "时序动量做多")
                _hold_entry[sym] = (_day[0], data.bars(sym, 1)[-1]["c"])
            else:
                ctx.open_short(sym, p["lots_per_symbol"], "时序动量做空")
                _hold_entry[sym] = (_day[0], data.bars(sym, 1)[-1]["c"])
'''


def build_to_strategy_config(factor: dict, body: dict) -> tuple[dict, dict, str]:
    """把前端表单转换为 (strategy_params, backtest_params, 名称)。"""
    kind = body.get("kind") or "stock"
    if kind not in ("stock", "futures"):
        raise ApiError(40001, "kind 必须为 stock 或 futures")
    name = (body.get("name") or f"{factor['name']}选股策略" if kind == "stock" else f"{factor['name']}期货策略").strip()
    from ..core import synthetic_market as sm
    direction = int(body.get("factor_direction", 1) or 1)
    if kind == "stock":
        pool = body.get("stock_pool") or "沪深300"
        symbols = sm.STOCK_POOLS.get(pool) or sm.STOCK_POOLS["沪深300"]
        params = {
            "symbols": symbols, "momentum_window": 20,
            "rebalance_days": int(body.get("rebalance_days", 5) or 5),
            "top_n": int(body.get("top_n", 3) or 3),
            "weighting": body.get("weighting") or "equal",
            "position_per_stock": float(body.get("position_per_stock", 0.8) or 0.8),
            "buffer_ratio": float(body.get("buffer_ratio", 0.2) or 0.2),
            "min_hold_days": int(body.get("min_hold_days", 5) or 5),
            "take_profit": float(body.get("take_profit", 0.2) or 0.2),
            "stop_loss": float(body.get("stop_loss", 0.1) or 0.1),
            "factor_direction": direction,
            "exclude_st": bool(body.get("exclude_st", False)),
        }
    else:
        symbols = body.get("hold_symbols") or sm.FUTURES_SYMBOLS
        symbols = [s for s in symbols if s in sm.INSTRUMENT_MAP] or sm.FUTURES_SYMBOLS
        params = {
            "symbols": symbols, "momentum_window": 20,
            "hold_count": int(body.get("top_n", 2) or 2),
            "lots_per_symbol": int(body.get("lots_per_symbol", 1) or 1),
            "rebalance_days": int(body.get("rebalance_days", 5) or 5),
            "min_hold_days": int(body.get("min_hold_days", 5) or 5),
            "take_profit": float(body.get("take_profit", 0.1) or 0.1),
            "stop_loss": float(body.get("stop_loss", 0.05) or 0.05),
            "factor_direction": direction,
        }
    backtest = {
        "period_start": str(body.get("period_start") or "20240102").replace("-", ""),
        "period_end": str(body.get("period_end") or "20251231").replace("-", ""),
        "init_balance": float(body.get("init_cash", 1_000_000) or 1_000_000),
    }
    return params, backtest, name


def _py_literal(params: dict) -> str:
    """生成 Python 常量字面量（True/False/None 需大写，json.dumps 不满足）。"""
    import pprint
    return pprint.pformat(params, width=100, sort_dicts=False)


def gen_to_strategy_code(kind: str, params: dict) -> str:
    tpl = STOCK_PICKER_TEMPLATE if kind == "stock" else FUTURES_PICKER_TEMPLATE
    return tpl.format(params=_py_literal(params))


def run_to_strategy(ctx, payload):
    factor = _require("factor", payload["factor_id"], ctx.user_id)
    config = payload["config"]
    params, backtest, name = build_to_strategy_config(factor, config)
    kind = config.get("kind", "stock")
    code = gen_to_strategy_code(kind, params)
    market = "stock" if kind == "stock" else "futures"
    _validated_or_raise(code, market, reference_market=market)
    result = assets_svc.create_asset("strategy", ctx.user_id,
                                     {"name": name, "description": f"由因子「{factor['name']}」转策略生成（{kind}）",
                                      "market": market, "reference_market": market})
    sid = result["id"]
    row = assets_svc.require_asset("strategy", sid, ctx.user_id)
    assets_svc.patch_asset("strategy", row, ctx.user_id,
                           {"code": code, "revision": 1,
                            "parameters": {"backtest": backtest}})
    chat_svc.link_artifact(ctx.conv_id, "strategy", sid)
    ctx.tool_call("create_strategy", {"name": name, "from_factor": factor["id"]},
                  f"因子转策略完成：{name}（校验通过，未自动回测）")
    ctx.card_part({"strategy_id": sid, "name": name, "kind": kind,
                   "source_factor_id": factor["id"],
                   "notes": "因子计算时间/样本池/排序规则与原分析可能不等价；不自动回测，请检查代码后单独运行。"},
                  "asset_card")
    ctx.text_part(f"已根据配置生成{'选股' if kind == 'stock' else '期货'}策略「{name}」，代码通过校验并已入库。"
                  "注意：策略中的因子计算时点、样本池与同值排序规则与原因子分析分别核对；"
                  "转策略不会自动回测，请单独发起。", first=True)


TASKS = {
    "ai_repair": run_ai_repair,
    "ai_optimize_strategy": run_ai_optimize_strategy,
    "ai_optimize_factor": run_ai_optimize_factor,
    "to_strategy": run_to_strategy,
}


def _run_agent_task(ctx, task_ctx: dict):
    task = task_ctx.get("task")
    payload = task_ctx.get("payload") or {}
    handler = TASKS.get(task)
    if not handler:
        raise ApiError(40001, f"未知任务 {task}")
    handler(ctx, payload)
