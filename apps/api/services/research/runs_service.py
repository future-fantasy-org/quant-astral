"""Run orchestration: submit to execution service, receive internal callbacks, tuning."""
from __future__ import annotations

import itertools
import json
import time as _time
from typing import Any, Optional

from qalib.config import (COST_BACKTEST, COST_FACTOR_ANALYSIS, COST_TUNING_PER_CANDIDATE,
                          PORT_EXECUTION, PORT_MARKET, TUNING_MAX_CANDIDATES, svc_url)
from qalib.envelope import (ApiError, CODE_BAD_PARAM, CODE_CONFLICT, CODE_NOT_FOUND,
                            CODE_QUOTA, CODE_STATE_CONFLICT)
from qalib.rpc import Rpc, RpcError

from .db import db, j, new_id, now, uj
from .validator import code_hash, validate_strategy_code, validate_factor_code

execution = Rpc(svc_url(PORT_EXECUTION), timeout=30.0)
market = Rpc(svc_url(PORT_MARKET), timeout=60.0)


def audit(user_id: str, action: str, target: str = "", detail: str = "") -> None:
    with db.tx() as conn:
        conn.execute("INSERT INTO audit_log(user_id, action, target, detail, created_at) VALUES(?,?,?,?,?)",
                     (user_id, action, target, detail, now()))


def notify(user_id: str, title: str, content: str, type_: str = "task") -> None:
    with db.tx() as conn:
        conn.execute("INSERT INTO notifications(id, user_id, title, content, type, status, created_at) VALUES(?,?,?,?,?,?,?)",
                     (new_id("n"), user_id, title, content, type_, "unread", now()))


def _wallet_refund(user_id: str, amount: float, reason: str) -> None:
    try:
        with db.tx() as conn:
            conn.execute("UPDATE wallets SET computing_power=computing_power+?, updated_at=? WHERE user_id=?",
                         (amount, now(), user_id))
            conn.execute("INSERT INTO audit_log(user_id, action, target, detail, created_at) VALUES(?,?,?,?,?)",
                         (user_id, "wallet", reason, json.dumps({"delta": amount}, ensure_ascii=False), now()))
    except Exception:
        pass  # refund is best-effort; ledger keeps the original charge auditable


def _fail_run(run_id: str, message: str) -> None:
    try:
        with db.tx() as conn:
            conn.execute("UPDATE runs SET status='failed', error=?, finished_at=? WHERE id=? AND status='queued'",
                         (message, now(), run_id))
    except Exception:
        pass


def wallet_charge(user_id: str, amount: float, reason: str) -> None:
    """Atomic conditional decrement (no TOCTOU): the WHERE clause enforces the balance."""
    with db.tx() as conn:
        conn.execute("INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (user_id, now()))
        cur = conn.execute(
            "UPDATE wallets SET computing_power=computing_power-?, updated_at=? "
            "WHERE user_id=? AND computing_power>=?",
            (amount, now(), user_id, amount))
        if cur.rowcount != 1:
            power = conn.execute("SELECT computing_power FROM wallets WHERE user_id=?",
                                 (user_id,)).fetchone()[0]
            raise ApiError(CODE_QUOTA, f"算力不足：需要 {amount:.0f}，剩余 {power:.0f}（{reason}）")
        balance = conn.execute("SELECT computing_power FROM wallets WHERE user_id=?",
                               (user_id,)).fetchone()[0]
        conn.execute("INSERT INTO audit_log(user_id, action, target, detail, created_at) VALUES(?,?,?,?,?)",
                     (user_id, "wallet", reason, json.dumps({"delta": -amount, "balance": balance}, ensure_ascii=False), now()))


def ensure_wallet(user_id: str, initial_power: Optional[float] = None) -> dict:
    with db.tx() as conn:
        if initial_power is not None:
            conn.execute(
                "INSERT OR IGNORE INTO wallets(user_id, computing_power, updated_at) VALUES(?,?,?)",
                (user_id, float(initial_power), now()),
            )
        else:
            conn.execute("INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (user_id, now()))
        row = conn.execute(
            "SELECT user_id, computing_power, free_balance, recharge_balance, gift_balance, subscription_balance, debt, updated_at "
            "FROM wallets WHERE user_id=?",
            (user_id,),
        ).fetchone()
    return dict(row)


def wallets_batch(user_ids: list[str]) -> dict[str, dict]:
    clean = [u for u in dict.fromkeys(user_ids) if u]
    if not clean:
        return {}
    placeholders = ",".join("?" for _ in clean)
    rows = db.all(
        f"SELECT user_id, computing_power, free_balance, recharge_balance, gift_balance, subscription_balance, debt, updated_at "
        f"FROM wallets WHERE user_id IN ({placeholders})",
        tuple(clean),
    )
    return {r["user_id"]: dict(r) for r in rows}


def wallet_adjust(user_id: str, delta: float, reason: str = "", operator: str = "") -> dict:
    if delta == 0:
        raise ApiError(CODE_BAD_PARAM, "delta 不能为 0")
    ensure_wallet(user_id)
    with db.tx() as conn:
        cur = conn.execute(
            "UPDATE wallets SET computing_power=computing_power+?, updated_at=? "
            "WHERE user_id=? AND computing_power+? >= 0",
            (delta, now(), user_id, delta),
        )
        if cur.rowcount != 1:
            bal = conn.execute("SELECT computing_power FROM wallets WHERE user_id=?", (user_id,)).fetchone()[0]
            raise ApiError(CODE_BAD_PARAM, f"算力不足以扣减：当前 {bal:.0f}，变更 {delta:+.0f}")
        row = conn.execute(
            "SELECT user_id, computing_power, updated_at FROM wallets WHERE user_id=?",
            (user_id,),
        ).fetchone()
        balance = float(row["computing_power"])
        note = reason or ("管理员增加算力" if delta > 0 else "管理员扣减算力")
        conn.execute(
            "INSERT INTO audit_log(user_id, action, target, detail, created_at) VALUES(?,?,?,?,?)",
            (
                user_id,
                "wallet_adjust",
                operator or "admin",
                json.dumps({"delta": delta, "balance": balance, "reason": note, "operator": operator}, ensure_ascii=False),
                now(),
            ),
        )
    sign = "+" if delta > 0 else ""
    notify(user_id, "算力额度变更", f"管理员已为您调整算力 {sign}{delta:.0f}（原因：{note}），当前余额 {balance:.0f}。", "system")
    return {"user_id": user_id, "delta": delta, "computing_power": balance, "updated_at": row["updated_at"]}


# ---------------------------------------------------------------- shared

DEFAULT_BACKTEST = {
    "period_start": "20240101",
    "period_end": "20251231",
    "init_balance": 1_000_000,
    "frequency": "1d",
    "commission_rate": 1.0,
    "slippage": 0.0,
    "margin_rate": 1.0,
    "standard_symbol": "SH000001",
}


def _parse_date(v: str):
    from datetime import datetime
    s = str(v).replace("-", "")
    if len(s) != 8 or not s.isdigit():
        raise ApiError(CODE_BAD_PARAM, f"日期格式应为 YYYYMMDD 或 YYYY-MM-DD: {v}")
    return datetime.strptime(s, "%Y%m%d").date()


def _normalize_symbol(sym: str) -> str:
    s = str(sym).strip().upper()
    if s in ("RB", "CU", "IF", "AU") or "." in s:
        return s
    if s.isdigit() and len(s) == 6:
        return s + (".SH" if s[0] in "69" else ".SZ")
    return s


def _strategy_symbols(code_params: dict, market: str) -> list[str]:
    syms = (code_params.get("symbols") or code_params.get("contracts")
            or code_params.get("symbol") or code_params.get("contract") or [])
    if isinstance(syms, str):
        syms = [s.strip() for s in syms.split(",") if s.strip()]
    syms = [_normalize_symbol(s) for s in syms if s] if isinstance(syms, list) else []
    if not syms:
        if market == "futures":
            syms = ["RB", "CU"]
        else:
            syms = ["600519.SH", "600036.SH"]
    return syms


def run_snapshot(row) -> dict:
    params = uj(row["params"], {}) or {}
    metrics = uj(row["metrics"])
    factor_data = None
    if row["run_type"] == "factor_analysis":
        factor_data = (uj(row["result"], {}) or {}).get("factor_data")
    return {
        "id": row["id"],
        "strategy_id": row["asset_id"] if row["asset_type"] == "strategy" else None,
        "factor_id": row["asset_id"] if row["asset_type"] == "factor" else None,
        "run_type": row["run_type"], "market": params.get("market"),
        "status": row["status"], "event_seq": row["event_seq"],
        "cancel_requested": bool(row["cancel_requested"]),
        "params": params, "progress": uj(row["progress"], {}) or {},
        "metrics": metrics,
        "factor_data": factor_data,
        "performance_preview": ({
            "total_return": metrics.get("total_return"), "sharpe": metrics.get("sharpe"),
            "max_drawdown": metrics.get("max_drawdown"), "trade_count": metrics.get("trade_count"),
        } if metrics else None),
        "error": row["error"], "created_at": row["created_at"],
        "started_at": row["started_at"], "finished_at": row["finished_at"],
        "data_version": row["data_version"], "data_source": row["data_source"],
    }


def run_detail(run_id: str, user_id: str) -> dict:
    row = db.one("SELECT * FROM runs WHERE id=? AND user_id=?", (run_id, user_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "运行记录不存在")
    snap = run_snapshot(row)
    result = uj(row["result"], {}) or {}
    if row["run_type"] == "backtest":
        snap.update({
            "code": row["code"],
            "parameters": {"backtest": (uj(row["params"], {}) or {}).get("backtest", {}),
                           "strategy": (uj(row["params"], {}) or {}).get("strategy", {})},
            "equity": result.get("equity", []),
            "trades": result.get("trades", []),
            "account_summary": result.get("account_summary"),
            "symbol_performance": result.get("symbol_performance", []),
            "log": result.get("log", []),
        })
    elif row["run_type"] == "factor_analysis":
        snap.update({
            "code": row["code"], "code_type": row["code_type"],
            "parameters": (uj(row["params"], {}) or {}).get("analysis", {}),
            "factor_data": result.get("factor_data"),
            "group_return": result.get("group_return", []),
            "last_date_top_factor": result.get("last_date_top_factor", []),
            "return_chart": result.get("return_chart"),
            "ic_charts": result.get("ic_charts"),
            "sample": result.get("sample"),
        })
    return snap


def check_idempotency(user_id: str, key: str, fingerprint: str) -> Optional[str]:
    row = db.one("SELECT fingerprint, run_id FROM idempotency_keys WHERE key=? AND user_id=?", (key, user_id))
    if not row:
        return None
    if row["fingerprint"] != fingerprint:
        raise ApiError(CODE_CONFLICT, "幂等键已绑定不同请求内容")
    return row["run_id"]


# ---------------------------------------------------------------- submit (execution RPC)

def trading_days_via_market(start: str, end: str) -> list[str]:
    """Trading-day strings from the market service (never computed locally)."""
    data = market.get("/int/trading-days", params={"start": start, "end": end})
    if isinstance(data, dict):
        data = data.get("days") or data.get("items") or []
    return [str(d)[:10] for d in (data or [])]


def _submit_execute_job(job: dict) -> None:
    execution.post("/int/execute", job)


def _code_strategy_params(code: str) -> dict:
    """Parse the STRATEGY_PARAMS dict literal from strategy code (AST, literal values only)."""
    import ast as _ast
    try:
        tree = _ast.parse(code)
    except SyntaxError:
        return {}
    for node in tree.body:
        if isinstance(node, _ast.Assign):
            for t in node.targets:
                if isinstance(t, _ast.Name) and t.id == "STRATEGY_PARAMS" and isinstance(node.value, _ast.Dict):
                    out = {}
                    for k_node, v_node in zip(node.value.keys, node.value.values):
                        key = k_node.value if isinstance(k_node, _ast.Constant) else None
                        if key is None:
                            continue
                        try:
                            out[str(key)] = _ast.literal_eval(v_node)
                        except Exception:
                            continue
                    return out
    return {}


def submit_backtest(user: dict, strategy_id: str, bt_override: Optional[dict], sp_override: Optional[dict],
                    conversation_id: Optional[str] = None, idem_key: Optional[str] = None,
                    fingerprint: Optional[str] = None, deduct: bool = True) -> dict:
    strat = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (strategy_id, user["id"]))
    if not strat:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    if not strat["code"].strip():
        raise ApiError(CODE_STATE_CONFLICT, "策略代码为空，不能回测")
    v = validate_strategy_code(strat["code"], strat["market"], strat["reference_market"])
    if not v["ok"]:
        raise ApiError(CODE_STATE_CONFLICT, "代码校验未通过，请先修复", data={"errors": v["errors"]})
    existing_params = uj(strat["parameters"], {"backtest": dict(DEFAULT_BACKTEST), "strategy": {}})
    bt = {**DEFAULT_BACKTEST, **existing_params.get("backtest", {}), **(bt_override or {})}
    # STRATEGY_PARAMS in the code is the source of truth for the run snapshot;
    # stored parameters.strategy / sp_override act as overrides (contract §4.2 tuning apply).
    sp = {**_code_strategy_params(strat["code"]), **(existing_params.get("strategy", {}) or {}), **(sp_override or {})}
    start = _parse_date(bt.get("period_start", DEFAULT_BACKTEST["period_start"]))
    end = _parse_date(bt.get("period_end", DEFAULT_BACKTEST["period_end"]))
    symbols = _strategy_symbols(sp, strat["market"])
    try:
        dates = trading_days_via_market(start.isoformat(), end.isoformat())
    except RpcError as e:
        raise ApiError(CODE_STATE_CONFLICT, f"行情服务不可用，无法获取交易日历：{e.message}")
    if not dates:
        raise ApiError(CODE_STATE_CONFLICT, "样本区间内无交易日（检查起止日期）")
    run_id = new_id("bt")
    params = {"market": strat["market"], "reference_market": strat["reference_market"], "engine": "real",
              "backtest": bt, "strategy": sp, "__code": strat["code"]}
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO runs(id, user_id, run_type, asset_type, asset_id, conversation_id, status, params, code, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (run_id, user["id"], "backtest", "strategy", strategy_id, conversation_id, "queued",
             j(params), strat["code"], now()),
        )
        if idem_key:
            conn.execute("INSERT OR IGNORE INTO idempotency_keys(key, user_id, fingerprint, run_id, created_at) VALUES(?,?,?,?,?)",
                         (idem_key, user["id"], fingerprint or "", run_id, now()))
    # charge AFTER the job is accepted by execution: a failed submit never deducts
    # (quota check still happens first thing below, so a broke user cannot queue work)
    if deduct:
        wallet_charge(user["id"], COST_BACKTEST, "回测运行")
    try:
        _submit_execute_job({
            "run_id": run_id, "kind": "backtest", "code": strat["code"],
            "params": {"backtest": bt, "strategy": sp, "init_balance": bt.get("init_balance", 1_000_000)},
            "market": strat["market"], "symbols": symbols, "dates": dates,
        })
    except Exception:
        _wallet_refund(user["id"], COST_BACKTEST, "回测运行（提交失败退款）")
        _fail_run(run_id, "execution 服务不可达，任务未提交（算力已退回）")
        raise ApiError(CODE_STATE_CONFLICT, "执行服务不可达，无法提交回测（算力已退回）")
    return {"run_id": run_id, "status": "queued", "params": {k: v2 for k, v2 in params.items() if k != "__code"}}


DEFAULT_ANALYSIS = {
    "period_start": "2024-01-01",
    "period_end": "2025-12-31",
    "adjustment_cycle": 5,
    "group_number": 5,
    "factor_direction": 1,
    "stock_pool": "全市场",
    "market_type": None,
}


def submit_factor_analysis(user: dict, factor_id: str, override: Optional[dict],
                           conversation_id: Optional[str] = None, deduct: bool = True) -> dict:
    fac = db.one("SELECT * FROM factors WHERE id=? AND user_id=?", (factor_id, user["id"]))
    if not fac:
        raise ApiError(CODE_NOT_FOUND, "因子不存在")
    if not fac["code"].strip():
        raise ApiError(CODE_STATE_CONFLICT, "因子代码为空，不能分析")
    v = validate_factor_code(fac["code"], fac["code_type"], fac["market"])
    if not v["ok"]:
        raise ApiError(CODE_STATE_CONFLICT, "因子校验未通过", data={"errors": v["errors"]})
    if deduct:
        wallet_charge(user["id"], COST_FACTOR_ANALYSIS, "因子分析")
    existing = uj(fac["parameters"], dict(DEFAULT_ANALYSIS))
    analysis = {**DEFAULT_ANALYSIS, **existing, **(override or {})}
    symbols = _factor_symbols(fac["market"], analysis.get("stock_pool"))
    run_id = new_id("fa")
    params = {"market": fac["market"], "code_type": fac["code_type"], "analysis": analysis, "__code": fac["code"]}
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO runs(id, user_id, run_type, asset_type, asset_id, conversation_id, status, params, code, code_type, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (run_id, user["id"], "factor_analysis", "factor", factor_id, conversation_id, "queued",
             j(params), fac["code"], fac["code_type"], now()),
        )
    _submit_execute_job({
        "run_id": run_id, "kind": "factor", "code": fac["code"], "code_type": fac["code_type"],
        "params": {"analysis": analysis}, "market": fac["market"], "symbols": symbols,
        "period_start": str(analysis.get("period_start", "2018-01-01"))[:10],
        "period_end": str(analysis.get("period_end", "2026-12-31"))[:10],
    })
    return {"run_id": run_id, "status": "queued", "params": {k: v2 for k, v2 in params.items() if k != "__code"}}


def _factor_symbols(market_name: str, pool: Optional[str] = None) -> list[str]:
    """Bounded sample pool for factor analysis.

    pool=沪深300 → bounded universe from the market service
    (GET /int/universe?pool=hs300&limit=50); on RPC failure or an empty reply fall back
    to the demo pool without raising. Other values (全市场/中证500/None) keep the bounded
    demo pool to avoid full-market fetch latency.
    """
    if market_name != "futures" and pool == "沪深300":
        try:
            data = market.get("/int/universe", params={"pool": "hs300", "limit": 50})
            items = (data or {}).get("items") if isinstance(data, dict) else data
            syms = [i.get("symbol") for i in (items or []) if isinstance(i, dict) and i.get("symbol")]
            if syms:
                return syms[:50]
        except RpcError:
            pass
    return (["RB", "CU", "IF", "AU"] if market_name == "futures"
            else ["600000.SH", "600519.SH", "000001.SZ", "600036.SH", "000858.SZ", "601318.SH",
                  "510300.SH", "510050.SH", "159915.SZ"])


# ---------------------------------------------------------------- internal callbacks (from execution)

def record_progress(run_id: str, stage: str, percent: float, message: str = "") -> None:
    row = db.one("SELECT id, status FROM runs WHERE id=?", (run_id,))
    if not row or row["status"] in ("succeeded", "failed", "cancelled"):
        return
    with db.tx() as conn:
        started = ", started_at=COALESCE(started_at, '" + now() + "')" if stage == "running" else ""
        conn.execute(f"UPDATE runs SET progress=?, event_seq=event_seq+1{started} WHERE id=?",
                     (j({"stage": stage, "percent": percent, "message": message}), run_id))


def record_result(run_id: str, status: str, result: Any = None, metrics: Any = None,
                  error: Any = None, data_version: Optional[str] = None,
                  data_source: Optional[str] = None) -> None:
    row = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
    if not row or row["status"] in ("succeeded", "failed", "cancelled"):
        return
    with db.tx() as conn:
        conn.execute(
            "UPDATE runs SET status=?, result=?, metrics=?, error=?, data_version=?, data_source=?, finished_at=?, event_seq=event_seq+1 WHERE id=?",
            (status, j(result) if result is not None else None,
             j(metrics) if metrics is not None else None,
             error, data_version, data_source, now(), run_id),
        )
    user_id = row["user_id"]
    label = "回测" if row["run_type"] == "backtest" else "因子分析"
    if status == "succeeded":
        notify(user_id, f"{label}完成", f"运行 {run_id[:8]} 已完成，可查看结果。")
    elif status == "failed":
        notify(user_id, f"{label}失败", f"运行 {run_id[:8]} 失败：{error}")
    elif status == "cancelled":
        notify(user_id, f"{label}已取消", f"运行 {run_id[:8]} 已取消。")


def cancel_requested(run_id: str) -> bool:
    return bool(db.val("SELECT cancel_requested FROM runs WHERE id=?", (run_id,)))


# ---------------------------------------------------------------- tuning

def _grid(param_space: dict[str, list], max_n: int) -> list[dict]:
    keys = list(param_space)
    combos = list(itertools.product(*(param_space[k] for k in keys)))[:max_n]
    return [dict(zip(keys, combo)) for combo in combos]


def _apply_params_to_code(code: str, new_params: dict) -> str:
    import ast as _ast
    import json as _json
    tree = _ast.parse(code)
    lines = code.splitlines(keepends=True)
    target_line, src = None, None
    for node in tree.body:
        if isinstance(node, _ast.Assign):
            for t in node.targets:
                if isinstance(t, _ast.Name) and t.id == "STRATEGY_PARAMS" and isinstance(node.value, _ast.Dict):
                    target_line, src = node.lineno - 1, node.value
    if target_line is None:
        raise ApiError(CODE_BAD_PARAM, "代码中缺少 STRATEGY_PARAMS 字典，无法应用参数")
    merged = {}
    for k_node, v_node in zip(src.keys, src.values):
        key = k_node.value if isinstance(k_node, _ast.Constant) else _ast.unparse(k_node)
        try:
            merged[key] = _ast.literal_eval(v_node)
        except Exception:
            merged[key] = _ast.unparse(v_node)
    merged.update(new_params)
    body = ",\n    ".join(f"{_json.dumps(str(k), ensure_ascii=False)}: {_json.dumps(v, ensure_ascii=False)}"
                          for k, v in merged.items())
    block = f"STRATEGY_PARAMS = {{\n    {body},\n}}"
    return "".join(lines[:target_line] + [block + "\n"] + lines[src.end_lineno:])


def _wait_run(run_id: str, timeout: float = 120.0) -> None:
    deadline = _time.time() + timeout
    while _time.time() < deadline:
        status = db.val("SELECT status FROM runs WHERE id=?", (run_id,))
        if status in ("succeeded", "failed", "cancelled"):
            return
        _time.sleep(0.4)


def create_tuning(user: dict, strategy_id: str, objective: str, param_space: dict, max_candidates: int) -> dict:
    import re
    strat = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (strategy_id, user["id"]))
    if not strat:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    if objective not in ("sharpe", "total_return", "calmar"):
        raise ApiError(CODE_BAD_PARAM, "objective 必须是 sharpe/total_return/calmar")
    if not param_space or not all(isinstance(v, list) and v for v in param_space.values()):
        raise ApiError(CODE_BAD_PARAM, "param_space 每项需为非空候选值列表")
    n = min(max_candidates or len(_grid(param_space, 10**6)), TUNING_MAX_CANDIDATES)
    n = max(n, 1)
    wallet_charge(user["id"], COST_TUNING_PER_CANDIDATE * n, "参数调优")
    code_no_params = re.sub(r"STRATEGY_PARAMS\s*=\s*\{.*?\n\}", "", strat["code"], flags=re.S)
    unused = [k for k in param_space if not re.search(r"\b" + re.escape(k) + r"\b", code_no_params)]
    tuning_id = new_id("tn")
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO tuning_tasks(id, user_id, strategy_id, objective, status, param_space, source_code_hash, source_params, unused_params, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (tuning_id, user["id"], strategy_id, objective, "queued", j(param_space), code_hash(strat["code"]),
             j({**_code_strategy_params(strat["code"]), **((uj(strat["parameters"], {}) or {}).get("strategy", {}) or {})}), j(unused), now()),
        )
    import threading
    threading.Thread(target=_execute_tuning, args=(tuning_id, user["id"]), daemon=True).start()
    return {"tuning_id": tuning_id, "candidates": n}


def _execute_tuning(tuning_id: str, user_id: str) -> None:
    try:
        task = db.one("SELECT * FROM tuning_tasks WHERE id=?", (tuning_id,))
        if not task or task["status"] == "cancelled":
            return
        strat = db.one("SELECT * FROM strategies WHERE id=?", (task["strategy_id"],))
        if not strat:
            with db.tx() as conn:
                conn.execute("UPDATE tuning_tasks SET status='failed', finished_at=? WHERE id=?", (now(), tuning_id))
            return
        space = uj(task["param_space"], {}) or {}
        candidates = _grid(space, TUNING_MAX_CANDIDATES)
        base_params = {**_code_strategy_params(strat["code"]), **((uj(strat["parameters"], {}) or {}).get("strategy", {}) or {})}
        with db.tx() as conn:
            conn.execute("UPDATE tuning_tasks SET status='running' WHERE id=?", (tuning_id,))
        best_run, best_val = None, None
        sub = submit_backtest({"id": user_id}, strat["id"], None, None, deduct=False)
        with db.tx() as conn:
            conn.execute("UPDATE tuning_tasks SET baseline_run_id=? WHERE id=?", (sub["run_id"], tuning_id))
            conn.execute("UPDATE runs SET tuning_id=? WHERE id=?", (tuning_id, sub["run_id"]))
        _wait_run(sub["run_id"])
        for cand in candidates:
            if db.val("SELECT status FROM tuning_tasks WHERE id=?", (tuning_id,)) != "running":
                break
            sp = {**base_params, **cand}
            run = submit_backtest({"id": user_id}, strat["id"], None, sp, deduct=False)
            with db.tx() as conn:
                conn.execute("UPDATE runs SET tuning_id=? WHERE id=?", (tuning_id, run["run_id"]))
            _wait_run(run["run_id"])
            row = db.one("SELECT status, metrics FROM runs WHERE id=?", (run["run_id"],))
            if row["status"] == "succeeded":
                metrics = uj(row["metrics"], {}) or {}
                val = metrics.get(task["objective"])
                if val is not None and (best_val is None or val > best_val):
                    best_val, best_run = val, run["run_id"]
        status = db.val("SELECT status FROM tuning_tasks WHERE id=?", (tuning_id,))
        with db.tx() as conn:
            conn.execute("UPDATE tuning_tasks SET status=?, best_run_id=?, finished_at=? WHERE id=?",
                         ("cancelled" if status == "cancelled" else "succeeded", best_run, now(), tuning_id))
        notify(user_id, "调优任务完成" if status == "running" else "调优任务已取消",
               f"策略「{strat['name']}」参数调优已结束。")
    except Exception:
        with db.tx() as conn:
            conn.execute("UPDATE tuning_tasks SET status='failed', finished_at=? WHERE id=?", (now(), tuning_id))


def _tuning_row_item(r, space: dict, objective: str, is_baseline: bool = False) -> dict:
    metrics = uj(r["metrics"], {}) or {}
    result = uj(r["result"], {}) or {}
    progress = uj(r["progress"], {}) or {}
    cand_params = (uj(r["params"], {}) or {}).get("strategy", {})
    return {
        "run_id": r["id"],
        "candidate_params": {} if is_baseline else {k: cand_params.get(k) for k in space},
        "effective_params": cand_params,
        "status": r["status"],
        "objective_value": metrics.get(objective),
        "metrics": metrics,
        "equity_thumbnail": [{"ts": p["ts"], "equity": p["equity"]} for p in result.get("equity", [])[-120:]],
        "error": r["error"],
        "applied_at": progress.get("applied_at"),
    }


def tuning_detail(tuning_id: str, user_id: str) -> dict:
    t = db.one("SELECT * FROM tuning_tasks WHERE id=? AND user_id=?", (tuning_id, user_id))
    if not t:
        raise ApiError(CODE_NOT_FOUND, "调优任务不存在")
    rows = db.all("SELECT * FROM runs WHERE tuning_id=? ORDER BY created_at", (tuning_id,))
    space = uj(t["param_space"], {}) or {}
    base_id = t["baseline_run_id"]
    base_row = db.one("SELECT * FROM runs WHERE id=?", (base_id,)) if base_id else None

    cand_items = []
    for r in rows:
        if r["id"] == base_id:
            continue
        cand_items.append(_tuning_row_item(r, space, t["objective"], is_baseline=False))

    items_out = ([_tuning_row_item(base_row, space, t["objective"], is_baseline=True)] if base_row else []) + cand_items
    planned_cands = len(_grid(space, TUNING_MAX_CANDIDATES)) if space else len(cand_items)
    expected_cands = max(len(cand_items), planned_cands) if t["status"] in ("queued", "running") else len(cand_items)
    has_base = 1 if (base_row or t["status"] in ("queued", "running")) else 0
    total = expected_cands + has_base
    finished = sum(1 for c in items_out if c["status"] in ("succeeded", "failed", "cancelled"))
    return {
        "id": t["id"], "strategy_id": t["strategy_id"], "objective": t["objective"], "status": t["status"],
        "baseline_run_id": base_id, "best_run_id": t["best_run_id"],
        "source_code_hash": t["source_code_hash"], "source_params": uj(t["source_params"], {}),
        "param_space": space, "unused_params": uj(t["unused_params"], []),
        "total": total, "finished": finished,
        "candidates": items_out, "created_at": t["created_at"], "finished_at": t["finished_at"],
    }


def apply_candidate(user: dict, tuning_id: str, run_id: str) -> dict:
    t = db.one("SELECT * FROM tuning_tasks WHERE id=? AND user_id=?", (tuning_id, user["id"]))
    if not t:
        raise ApiError(CODE_NOT_FOUND, "调优任务不存在")
    r = db.one("SELECT * FROM runs WHERE id=? AND tuning_id=?", (run_id, tuning_id))
    if not r or r["status"] != "succeeded":
        raise ApiError(CODE_STATE_CONFLICT, "只能应用成功的候选运行")
    strat = db.one("SELECT * FROM strategies WHERE id=?", (t["strategy_id"],))
    if not strat:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    if code_hash(strat["code"]) != t["source_code_hash"]:
        raise ApiError(CODE_CONFLICT, "策略代码已修改，候选快照过期；请重新发起调优")
    cand_params = (uj(r["params"], {}) or {}).get("strategy", {})
    space = uj(t["param_space"], {}) or {}
    new_params = {k: cand_params.get(k) for k in space}
    new_code = _apply_params_to_code(strat["code"], new_params)
    revision = strat["revision"] + 1
    with db.tx() as conn:
        conn.execute("UPDATE strategies SET code=?, parameters=?, revision=?, updated_at=? WHERE id=?",
                     (new_code, j({"backtest": (uj(strat["parameters"], {}) or {}).get("backtest", {}),
                                   "strategy": cand_params}), revision, now(), strat["id"]))
        conn.execute("UPDATE runs SET progress=? WHERE id=?",
                     (j({"stage": "applied", "percent": 100, "applied_at": now()}), run_id))
    audit(user["id"], "tuning.apply", f"{tuning_id}/{run_id}", j(new_params))
    return {"code": new_code, "revision": revision, "applied_params": new_params,
            "note": "应用参数已覆盖 STRATEGY_PARAMS；保存版本需另行操作"}
