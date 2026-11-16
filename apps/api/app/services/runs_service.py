"""Domain services: async run execution (backtest / factor analysis / tuning)."""
from __future__ import annotations

import concurrent.futures
import hashlib
import itertools
import json
import uuid
from datetime import date, datetime, timezone
from typing import Any, Optional

from ..core import synthetic_market as mkt
from ..core.config import COST_BACKTEST, COST_FACTOR_ANALYSIS, COST_TUNING_PER_CANDIDATE, DATA_VERSION, TUNING_MAX_CANDIDATES
from ..core.envelope import ApiError, CODE_BAD_PARAM, CODE_CONFLICT, CODE_DATA_INSUFFICIENT, CODE_NOT_FOUND, CODE_QUOTA, CODE_STATE_CONFLICT
from ..engine.sandbox import run_in_sandbox
from ..engine.validator import code_hash, validate_strategy_code, validate_factor_code
from ..models.db import db

_executor = concurrent.futures.ThreadPoolExecutor(max_workers=8, thread_name_prefix="qa-run")


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str = "") -> str:
    return f"{prefix}{uuid.uuid4().hex[:20]}"


def j(obj: Any, **_kwargs) -> str:
    return json.dumps(obj, ensure_ascii=False)


def uj(s: Optional[str], default: Any = None) -> Any:
    if not s:
        return default
    try:
        return json.loads(s)
    except Exception:
        return default


def audit(user_id: str, action: str, target: str = "", detail: str = "") -> None:
    with db.tx() as conn:
        conn.execute("INSERT INTO audit_log(user_id, action, target, detail, created_at) VALUES(?,?,?,?,?)",
                     (user_id, action, target, detail, now()))


def notify(user_id: str, title: str, content: str, type_: str = "task") -> None:
    with db.tx() as conn:
        conn.execute("INSERT INTO notifications(id, user_id, title, content, type, status, created_at) VALUES(?,?,?,?,?,?,?)",
                     (new_id("n"), user_id, title, content, type_, "unread", now()))


def wallet_charge(user_id: str, amount: float, reason: str) -> None:
    row = db.one("SELECT computing_power FROM wallets WHERE user_id=?", (user_id,))
    if row is None:
        with db.tx() as conn:
            conn.execute("INSERT INTO wallets(user_id, updated_at) VALUES(?,?)", (user_id, now()))
        power = 10000.0
    else:
        power = row["computing_power"]
    if power < amount:
        raise ApiError(CODE_QUOTA, f"算力不足：需要 {amount:.0f}，剩余 {power:.0f}（{reason}）")
    with db.tx() as conn:
        conn.execute("UPDATE wallets SET computing_power=computing_power-?, updated_at=? WHERE user_id=?", (amount, now(), user_id))


# ---------------------------------------------------------------- backtest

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


def _parse_date(v: str) -> date:
    s = str(v).replace("-", "")
    if len(s) != 8 or not s.isdigit():
        raise ApiError(CODE_BAD_PARAM, f"日期格式应为 YYYYMMDD 或 YYYY-MM-DD: {v}")
    return datetime.strptime(s, "%Y%m%d").date()


def _strategy_symbols(code_params: dict, market: str) -> list[str]:
    syms = code_params.get("symbols") or code_params.get("contracts") or []
    if isinstance(syms, str):
        syms = [s.strip() for s in syms.split(",") if s.strip()]
    if not syms:
        if market == "futures":
            syms = ["RB", "CU"]
        else:
            syms = ["600519.SH", "600036.SH"]
    return syms


def run_snapshot(row) -> dict:
    return {
        "id": row["id"], "strategy_id": row["asset_id"] if row["asset_type"] == "strategy" else None,
        "factor_id": row["asset_id"] if row["asset_type"] == "factor" else None,
        "run_type": row["run_type"], "market": uj(row["params"], {}).get("market"),
        "status": row["status"], "event_seq": row["event_seq"], "cancel_requested": bool(row["cancel_requested"]),
        "params": uj(row["params"], {}), "progress": uj(row["progress"], {}),
        "metrics": uj(row["metrics"]), "performance_preview": _perf_preview(row),
        "error": row["error"], "created_at": row["created_at"], "started_at": row["started_at"], "finished_at": row["finished_at"],
        "data_version": row["data_version"],
    }


def _perf_preview(row) -> Optional[dict]:
    metrics = uj(row["metrics"])
    if not metrics:
        return None
    return {
        "total_return": metrics.get("total_return"),
        "sharpe": metrics.get("sharpe"),
        "max_drawdown": metrics.get("max_drawdown"),
        "trade_count": metrics.get("trade_count"),
    }


def _set_progress(run_id: str, stage: str, percent: float, message: str = "") -> None:
    with db.tx() as conn:
        conn.execute("UPDATE runs SET progress=?, event_seq=event_seq+1 WHERE id=?", (j({"stage": stage, "percent": percent, "message": message}), run_id))


def _finish(run_id: str, status: str, error: Optional[str], result: Optional[dict], metrics: Optional[dict]) -> None:
    with db.tx() as conn:
        conn.execute(
            "UPDATE runs SET status=?, error=?, result=?, metrics=?, finished_at=?, event_seq=event_seq+1 WHERE id=?",
            (status, error, j(result) if result is not None else None, j(metrics) if metrics is not None else None, now(), run_id),
        )


def _cancelled(run_id: str) -> bool:
    return bool(db.val("SELECT cancel_requested FROM runs WHERE id=?", (run_id,)))


def run_detail(run_id: str, user_id: str) -> dict:
    row = db.one("SELECT * FROM runs WHERE id=? AND user_id=?", (run_id, user_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "运行记录不存在")
    snap = run_snapshot(row)
    if row["run_type"] in ("backtest",):
        result = uj(row["result"], {})
        snap.update({
            "code": row["code"],
            "parameters": {"backtest": uj(row["params"], {}).get("backtest", {}), "strategy": uj(row["params"], {}).get("strategy", {})},
            "equity": result.get("equity", []),
            "trades": result.get("trades", []),
            "account_summary": result.get("account_summary"),
            "symbol_performance": result.get("symbol_performance", []),
            "log": result.get("log", []),
        })
    elif row["run_type"] == "factor_analysis":
        result = uj(row["result"], {})
        snap.update({
            "code": row["code"], "code_type": row["code_type"],
            "parameters": uj(row["params"], {}).get("analysis", {}),
            "factor_data": result.get("factor_data"),
            "group_return": result.get("group_return", []),
            "last_date_top_factor": result.get("last_date_top_factor", []),
            "return_chart": result.get("return_chart"),
            "ic_charts": result.get("ic_charts"),
            "sample": result.get("sample"),
        })
    return snap


def _execute_backtest(run_id: str, user_id: str, strategy_row) -> None:
    try:
        params = uj(db.val("SELECT params FROM runs WHERE id=?", (run_id,)), {})
        code = params.pop("__code", strategy_row["code"])
        bt = params.get("backtest", {})
        market = strategy_row["market"]
        sp = params.get("strategy", {})
        start = _parse_date(bt.get("period_start", DEFAULT_BACKTEST["period_start"]))
        end = _parse_date(bt.get("period_end", DEFAULT_BACKTEST["period_end"]))
        symbols = _strategy_symbols(sp, market)
        warmup_start = mkt.trading_days(mkt.DATA_START, start)
        warmup = warmup_start[-260:] if warmup_start else []
        lo = warmup[0] if warmup else start
        data = {s: mkt.daily_range(s, lo, end) for s in symbols}
        dates = [d.isoformat() for d in mkt.trading_days(start, end)]
        bench = mkt.daily_range(bt.get("standard_symbol", "SH000001"), start, end)
        if not dates or any(not v for v in data.values()):
            _finish(run_id, "failed", "样本区间内无行情数据（检查起止日期）", None, None)
            return
        if _cancelled(run_id):
            _finish(run_id, "cancelled", None, None, None)
            return
        _set_progress(run_id, "loading_data", 20, f"加载 {len(symbols)} 个标的行情")
        if _cancelled(run_id):
            _finish(run_id, "cancelled", None, None, None)
            return
        _set_progress(run_id, "running", 45, "逐日执行策略")
        result = run_in_sandbox({
            "kind": "backtest", "code": code, "params": params, "data": data,
            "benchmark": bench, "market": market, "symbols": symbols, "dates": dates,
        })
        if _cancelled(run_id):
            _finish(run_id, "cancelled", None, None, None)
            return
        _set_progress(run_id, "calculating", 80, "计算绩效指标")
        _set_progress(run_id, "archiving", 95, "归档结果")
        _finish(run_id, "succeeded", None, result, result.get("metrics"))
        strat_name = strategy_row["name"]
        notify(user_id, "回测完成", f"策略「{strat_name}」回测运行已完成，可查看结果并保存版本。")
    except ApiError as e:
        _finish(run_id, "failed", e.message, None, None)
        notify(user_id, "回测失败", f"运行 {run_id[:8]} 失败：{e.message}")
    except Exception as e:
        _finish(run_id, "failed", f"{type(e).__name__}: {e}", None, None)
        notify(user_id, "回测失败", f"运行 {run_id[:8]} 失败：{e}")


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
    if deduct:
        wallet_charge(user["id"], COST_BACKTEST, "回测运行")
    existing_params = uj(strat["parameters"], {"backtest": dict(DEFAULT_BACKTEST), "strategy": {}})
    bt = {**DEFAULT_BACKTEST, **existing_params.get("backtest", {}), **(bt_override or {})}
    sp = {**(existing_params.get("strategy", {}) or {}), **(sp_override or {})}
    run_id = new_id("bt")
    params = {"market": strat["market"], "reference_market": strat["reference_market"], "engine": "real",
              "backtest": bt, "strategy": sp, "__code": strat["code"]}
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO runs(id, user_id, run_type, asset_type, asset_id, conversation_id, status, params, code, data_version, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (run_id, user["id"], "backtest", "strategy", strategy_id, conversation_id, "queued", j(params), strat["code"], DATA_VERSION, now()),
        )
        if idem_key:
            conn.execute("INSERT OR IGNORE INTO idempotency_keys(key, user_id, fingerprint, run_id, created_at) VALUES(?,?,?,?,?)",
                         (idem_key, user["id"], fingerprint or "", run_id, now()))
    _executor.submit(_execute_backtest, run_id, user["id"], strat)
    return {"run_id": run_id, "status": "queued", "params": {k: v2 for k, v2 in params.items() if k != "__code"}}


def check_idempotency(user_id: str, key: str, fingerprint: str) -> Optional[str]:
    row = db.one("SELECT fingerprint, run_id FROM idempotency_keys WHERE key=? AND user_id=?", (key, user_id))
    if not row:
        return None
    if row["fingerprint"] != fingerprint:
        raise ApiError(CODE_CONFLICT, "幂等键已绑定不同请求内容")
    return row["run_id"]


# ---------------------------------------------------------------- factor analysis

DEFAULT_ANALYSIS = {
    "period_start": "2024-01-01",
    "period_end": "2025-12-31",
    "adjustment_cycle": 5,
    "group_number": 5,
    "factor_direction": 1,
    "stock_pool": "全市场",
    "market_type": None,
}


def _execute_factor(run_id: str, user_id: str, factor_row) -> None:
    try:
        params = uj(db.val("SELECT params FROM runs WHERE id=?", (run_id,)), {})
        analysis = params.get("analysis", {})
        code = params.pop("__code", factor_row["code"])
        market = factor_row["market"]
        symbols = [i["symbol"] for i in mkt.INSTRUMENTS if i["market"] == market and i["asset_type"] != "index"]
        bars_by_symbol = {s: mkt.daily_range(s, mkt.DATA_START, date.today()) for s in symbols}
        names = {i["symbol"]: i["name"] for i in mkt.INSTRUMENTS}
        _set_progress(run_id, "loading_data", 25, f"加载 {len(symbols)} 个标的")
        if _cancelled(run_id):
            _finish(run_id, "cancelled", None, None, None)
            return
        _set_progress(run_id, "running", 55, "计算因子值与 IC")
        result = run_in_sandbox({
            "kind": "factor", "code": code, "code_type": factor_row["code_type"],
            "params": analysis, "bars_by_symbol": bars_by_symbol, "instrument_names": names,
        })
        _set_progress(run_id, "archiving", 90, "归档分析结果")
        _finish(run_id, "succeeded", None, result, None)
        notify(user_id, "因子分析完成", f"因子「{factor_row['name']}」分析完成，可查看 IC 与分组结果。")
    except ApiError as e:
        _finish(run_id, "failed", e.message, None, None)
        notify(user_id, "因子分析失败", f"运行 {run_id[:8]} 失败：{e.message}")
    except Exception as e:
        _finish(run_id, "failed", f"{type(e).__name__}: {e}", None, None)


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
    run_id = new_id("fa")
    params = {"market": fac["market"], "code_type": fac["code_type"], "analysis": analysis, "__code": fac["code"]}
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO runs(id, user_id, run_type, asset_type, asset_id, conversation_id, status, params, code, code_type, data_version, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (run_id, user["id"], "factor_analysis", "factor", factor_id, conversation_id, "queued", j(params), fac["code"], fac["code_type"], DATA_VERSION, now()),
        )
    _executor.submit(_execute_factor, run_id, user["id"], fac)
    return {"run_id": run_id, "status": "queued", "params": {k: v2 for k, v2 in params.items() if k != "__code"}}


# ---------------------------------------------------------------- tuning

def _grid(param_space: dict[str, list], max_n: int) -> list[dict]:
    keys = list(param_space)
    combos = list(itertools.product(*(param_space[k] for k in keys)))[:max_n]
    return [dict(zip(keys, combo)) for combo in combos]


def _apply_params_to_code(code: str, new_params: dict) -> str:
    import ast as _ast
    import re
    tree = _ast.parse(code)
    lines = code.splitlines(keepends=True)
    target_line = None
    src = None
    for node in tree.body:
        if isinstance(node, _ast.Assign):
            for t in node.targets:
                if isinstance(t, _ast.Name) and t.id == "STRATEGY_PARAMS" and isinstance(node.value, _ast.Dict):
                    target_line = node.lineno - 1
                    src = node.value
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
    def fmt_val(v):
        if isinstance(v, str):
            return json.dumps(v, ensure_ascii=False)
        return json.dumps(v, ensure_ascii=False)
    body = ",\n    ".join(f"{json.dumps(str(k), ensure_ascii=False)}: {fmt_val(v)}" for k, v in merged.items())
    block = f"STRATEGY_PARAMS = {{\n    {body},\n}}"
    end_line = src.end_lineno  # 1-based inclusive
    new_lines = lines[:target_line] + [block + "\n"] + lines[end_line:]
    return "".join(new_lines)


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
        space = uj(task["param_space"], {})
        candidates = _grid(space, TUNING_MAX_CANDIDATES)
        base_params = uj(strat["parameters"], {}).get("strategy", {})
        best_run, best_val = None, None
        # baseline
        sub = submit_backtest({"id": user_id}, strat["id"], None, None, deduct=False)
        with db.tx() as conn:
            conn.execute("UPDATE tuning_tasks SET baseline_run_id=?, status='running' WHERE id=?", (sub["run_id"], tuning_id))
        _wait_run(sub["run_id"])
        for cand in candidates:
            if db.val("SELECT status FROM tuning_tasks WHERE id=?", (tuning_id,)) != "running":
                break
            sp = {**base_params, **cand}
            run = submit_backtest({"id": user_id}, strat["id"], None, sp, deduct=False)
            with db.tx() as conn:
                conn.execute("UPDATE runs SET tuning_id=? WHERE id=?", (tuning_id, run["run_id"]))
            _wait_run(run["run_id"])
            row = db.one("SELECT status, metrics, error, result FROM runs WHERE id=?", (run["run_id"],))
            if row["status"] == "succeeded":
                metrics = uj(row["metrics"], {}) or {}
                val = metrics.get(task["objective"])
                if val is not None and (best_val is None or val > best_val):
                    best_val, best_run = val, run["run_id"]
        status = db.val("SELECT status FROM tuning_tasks WHERE id=?", (tuning_id,))
        with db.tx() as conn:
            conn.execute("UPDATE tuning_tasks SET status=?, best_run_id=?, finished_at=? WHERE id=?",
                         ("cancelled" if status == "cancelled" else "succeeded", best_run, now(), tuning_id))
        notify(user_id, "调优任务完成" if status == "running" else "调优任务已取消", f"策略「{strat['name']}」参数调优已结束。")
    except Exception as e:
        with db.tx() as conn:
            conn.execute("UPDATE tuning_tasks SET status='failed', finished_at=? WHERE id=?", (now(), tuning_id))


def _wait_run(run_id: str, timeout: float = 90.0) -> None:
    import time
    deadline = time.time() + timeout
    while time.time() < deadline:
        status = db.val("SELECT status FROM runs WHERE id=?", (run_id,))
        if status in ("succeeded", "failed", "cancelled"):
            return
        time.sleep(0.4)


def create_tuning(user: dict, strategy_id: str, objective: str, param_space: dict, max_candidates: int) -> dict:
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
    # unused param detection: does code reference param names outside STRATEGY_PARAMS?
    import re
    code_no_params = re.sub(r"STRATEGY_PARAMS\s*=\s*\{.*?\n\}", "", strat["code"], flags=re.S)
    unused = [k for k in param_space if not re.search(r"\b" + re.escape(k) + r"\b", code_no_params)]
    tuning_id = new_id("tn")
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO tuning_tasks(id, user_id, strategy_id, objective, status, param_space, source_code_hash, source_params, unused_params, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (tuning_id, user["id"], strategy_id, objective, "queued", j(param_space), code_hash(strat["code"]), j(uj(strat["parameters"], {}).get("strategy", {})), j(unused), now()),
        )
    _executor.submit(_execute_tuning, tuning_id, user["id"])
    return {"tuning_id": tuning_id, "candidates": n}


def tuning_detail(tuning_id: str, user_id: str) -> dict:
    t = db.one("SELECT * FROM tuning_tasks WHERE id=? AND user_id=?", (tuning_id, user_id))
    if not t:
        raise ApiError(CODE_NOT_FOUND, "调优任务不存在")
    rows = db.all("SELECT * FROM runs WHERE tuning_id=? ORDER BY created_at", (tuning_id,))
    space = uj(t["param_space"], {})
    candidates = []
    base_keys = list(space)
    baseline_params = uj(t["source_params"], {})
    for r in rows:
        if r["id"] == t["baseline_run_id"]:
            continue
        metrics = uj(r["metrics"], {}) or {}
        result = uj(r["result"], {}) or {}
        cand_params = uj(r["params"], {}).get("strategy", {})
        candidate_cand = {k: cand_params.get(k) for k in base_keys}
        candidates.append({
            "run_id": r["id"], "candidate_params": candidate_cand,
            "effective_params": cand_params, "status": r["status"],
            "objective_value": metrics.get(t["objective"]),
            "metrics": metrics,
            "equity_thumbnail": [ {"ts": p["ts"], "equity": p["equity"]} for p in result.get("equity", [])[-120:]],
            "error": r["error"], "applied_at": None,
        })
    total = len(candidates)
    finished = sum(1 for c in candidates if c["status"] in ("succeeded", "failed", "cancelled"))
    return {
        "id": t["id"], "strategy_id": t["strategy_id"], "objective": t["objective"], "status": t["status"],
        "baseline_run_id": t["baseline_run_id"], "best_run_id": t["best_run_id"],
        "source_code_hash": t["source_code_hash"], "source_params": baseline_params,
        "param_space": space, "unused_params": uj(t["unused_params"], []),
        "total": total + (1 if t["baseline_run_id"] else 0), "finished": finished,
        "candidates": candidates, "created_at": t["created_at"], "finished_at": t["finished_at"],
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
    cand_params = uj(r["params"], {}).get("strategy", {})
    space = uj(t["param_space"], {})
    new_params = {k: cand_params.get(k) for k in space}
    new_code = _apply_params_to_code(strat["code"], new_params)
    revision = strat["revision"] + 1
    with db.tx() as conn:
        conn.execute("UPDATE strategies SET code=?, parameters=?, revision=?, updated_at=? WHERE id=?",
                     (new_code, j({"backtest": uj(strat["parameters"], {}).get("backtest", {}), "strategy": cand_params}), revision, now(), strat["id"]))
        conn.execute("UPDATE runs SET progress=? WHERE id=?", (j({"stage": "applied", "percent": 100}), run_id))
    audit(user["id"], "tuning.apply", f"{tuning_id}/{run_id}", j(new_params, ensure_ascii=False))
    return {"code": new_code, "revision": revision, "applied_params": new_params,
            "note": "应用参数已覆盖 STRATEGY_PARAMS；保存版本需另行操作"}
