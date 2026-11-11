# 运行服务：快照冻结、状态机、后台线程执行（沙箱子进程）、进度事件落库（SSE 续传）、取消
import datetime as dt
import json
import threading

from ..core import calendar as cal
from ..core import synthetic_market as sm
from ..core.errors import ApiError
from ..core.idempotency import check_idempotency, save_idempotency
from ..engine import sandbox
from ..models.db import db, new_id, now_iso
from . import validator

TERMINAL = {"succeeded", "failed", "cancelled"}
_seq_lock = threading.Lock()


# ---------- 事件 ----------

def emit_event(run_id: str, etype: str, payload: dict) -> int:
    with _seq_lock:
        row = db.one("SELECT MAX(seq) AS n FROM run_events WHERE run_id=?", (run_id,))
        seq = (row["n"] or 0) + 1
        db.execute("INSERT INTO run_events(run_id,seq,type,payload,created_at) VALUES(?,?,?,?,?)",
                   (run_id, seq, etype, json.dumps(payload, ensure_ascii=False), now_iso()))
    return seq


def events_after(run_id: str, after_seq: int) -> list[dict]:
    rows = db.query("SELECT * FROM run_events WHERE run_id=? AND seq>? ORDER BY seq", (run_id, after_seq))
    return [{"run_id": r["run_id"], "seq": r["seq"], "type": r["type"], "ts": r["created_at"],
             **json.loads(r["payload"])} for r in rows]


# ---------- 提交 ----------

def _set_status(run_id: str, status: str, extra_sql: str = "", extra_args: tuple = ()):
    db.execute(f"UPDATE runs SET status=?, {extra_sql} WHERE id=?" if extra_sql
               else "UPDATE runs SET status=? WHERE id=?", (status, *extra_args, run_id))


def _validate_period(period_start: str, period_end: str, min_days: int = 30):
    try:
        d1 = _to_date(period_start)
        d2 = _to_date(period_end)
    except Exception:
        raise ApiError(40001, "period_start/period_end 格式应为 YYYYMMDD 或 YYYY-MM-DD")
    if d1 >= d2:
        raise ApiError(40001, "period_start 必须早于 period_end")
    days = cal.trading_days(d1, d2)
    if len(days) < min_days:
        raise ApiError(42001, f"数据不足：区间 [{d1}~{d2}] 仅 {len(days)} 个交易日（需 ≥{min_days}）")
    return d1, d2, days


def _to_date(s):
    s = str(s).replace("-", "")
    return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))


def submit_run(user_id: str, kind: str, asset_type: str, asset_id: str, overrides: dict,
               idem_key: str | None, body_for_fp: dict, charge: bool = True) -> dict:
    """提交回测/因子分析：校验 → 冻结快照 → 幂等 → 后台线程执行。"""
    from . import assets as assets_svc
    asset = assets_svc.require_asset(asset_type, asset_id, user_id)

    hit = check_idempotency(user_id, idem_key, body_for_fp)
    if hit:
        run = db.one("SELECT * FROM runs WHERE id=?", (hit["result_id"],))
        if run:
            return run_row(run, asset)

    # 默认参数 + 用户覆盖
    if asset_type == "strategy":
        detail = assets_svc.asset_detail("strategy", asset)
        params = {**detail["parameters"]["backtest"], **(overrides or {})}
        strategy_params = detail["parameters"]["strategy"]
        v = validator.validate_strategy_code(asset["code"], asset["market"], asset.get("reference_market"))
        if not v["ok"]:
            raise ApiError(40902, "代码校验未通过，禁止回测", {"errors": v["errors"]})
        d1, d2, days = _validate_period(params.get("period_start"), params.get("period_end"))
        symbols = strategy_params.get("symbols") or strategy_params.get("contracts") or (
            sm.STOCK_POOLS["沪深300"] if asset["market"] == "stock" else sm.FUTURES_SYMBOLS)
    else:
        detail = assets_svc.asset_detail("factor", asset)
        params = {**detail["parameters"]["analysis"], **(overrides or {})}
        strategy_params = {}
        v = validator.validate_factor_code(asset["code"], asset.get("code_type", "formula"), asset["market"])
        if not v["ok"]:
            raise ApiError(40902, "因子代码校验未通过，禁止分析", {"errors": v["errors"]})
        d1, d2, days = _validate_period(params.get("period_start"), params.get("period_end"), min_days=120)
        if params.get("stock_pool") and params["stock_pool"] not in sm.STOCK_POOLS:
            raise ApiError(40001, f"未知股票池 {params['stock_pool']}")
        if asset["market"] == "stock":
            symbols = sm.STOCK_POOLS.get(params.get("stock_pool") or "沪深300")
        else:
            symbols = sm.FUTURES_SYMBOLS

    known = [s for s in symbols if s in sm.INSTRUMENT_MAP]
    unknown = [s for s in symbols if s not in sm.INSTRUMENT_MAP]
    if unknown:
        raise ApiError(42001, f"数据不足：标的 {unknown} 不在 SYNTHETIC-v2 标的清单中")
    symbols = known

    from . import wallet
    if charge:
        cost = wallet.COST_BACKTEST if kind == "backtest" else wallet.COST_ANALYSIS
        wallet.deduct(user_id, cost, "回测运行" if kind == "backtest" else "因子分析运行")
    run_id = new_id()
    params_snapshot = dict(params)
    params_snapshot["symbols"] = symbols
    db.execute("INSERT INTO runs(id,user_id,kind,asset_type,asset_id,status,params,code,code_type,created_at)"
               " VALUES(?,?,?,?,?,?,?,?,?,?)",
               (run_id, user_id, kind, asset_type, asset_id, "queued",
                json.dumps(params_snapshot, ensure_ascii=False), asset["code"],
                asset.get("code_type") if asset_type == "factor" else None, now_iso()))
    save_idempotency(user_id, idem_key, body_for_fp, kind, run_id)
    threading.Thread(target=_worker, args=(run_id,), daemon=True).start()
    run = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
    return run_row(run, asset)


def run_row(run: dict, asset: dict | None = None) -> dict:
    ev = db.one("SELECT MAX(seq) AS n FROM run_events WHERE run_id=?", (run["id"],))
    seq = (ev["n"] or 0) if ev else 0
    out = {"id": run["id"], "kind": run["kind"], "asset_type": run["asset_type"], "asset_id": run["asset_id"],
           "status": run["status"], "event_seq": seq,
           "cancel_requested": bool(run["cancel_requested"]), "params": json.loads(run["params"] or "{}"),
           "progress": {"stage": run["progress_stage"], "percent": run["progress_percent"]},
           "metrics": json.loads(run["metrics"]) if run["metrics"] else None,
           "performance_preview": None, "error": run["error"], "created_at": run["created_at"],
           "finished_at": run["finished_at"], "data_version": sm.DATA_VERSION}
    if run["asset_type"] == "strategy":
        out["strategy_id"] = run["asset_id"]
    else:
        out["factor_id"] = run["asset_id"]
    return out


def run_detail(run: dict) -> dict:
    out = run_row(run)
    if run["status"] == "succeeded" and run["result"]:
        result = json.loads(run["result"])
        if run["kind"] == "backtest":
            out.update({"code": run["code"], "parameters": json.loads(run["params"]),
                        "equity": result.get("equity"), "trades": result.get("trades"),
                        "account_summary": result.get("account_summary"),
                        "symbol_performance": result.get("symbol_performance"), "log": result.get("log")})
            eq = result.get("equity") or []
            out["performance_preview"] = {"equity_start": eq[0]["equity"] if eq else None,
                                          "equity_end": eq[-1]["equity"] if eq else None}
        else:
            out.update({"code": run["code"], "code_type": run["code_type"],
                        "parameters": json.loads(run["params"]),
                        "factor_data": result.get("factor_data"), "group_return": result.get("group_return"),
                        "last_date_top_factor": result.get("last_date_top_factor"),
                        "return_chart": result.get("return_chart"), "ic_charts": result.get("ic_charts")})
    return out


def get_run(run_id: str, user_id: str) -> dict:
    run = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
    if run is None:
        raise ApiError(40401, "运行不存在")
    if run["user_id"] != user_id:
        raise ApiError(40301, "无权限访问该运行")
    return run


def list_runs(user_id: str, asset_type: str, asset_id: str) -> list[dict]:
    from .assets import require_asset
    require_asset(asset_type, asset_id, user_id)
    rows = db.query("SELECT * FROM runs WHERE user_id=? AND asset_type=? AND asset_id=? ORDER BY created_at DESC",
                    (user_id, asset_type, asset_id))
    return [run_row(r) for r in rows]


def request_cancel(run_id: str, user_id: str) -> dict:
    run = get_run(run_id, user_id)
    if run["status"] in TERMINAL:
        raise ApiError(40902, f"运行已处于终态 {run['status']}，无法取消")
    db.execute("UPDATE runs SET cancel_requested=1 WHERE id=?", (run_id,))
    ev = _cancel_events.get(run_id)
    if ev:
        ev.set()  # 协作取消：通知执行侧
    return {"run_id": run_id, "cancel_requested": True, "status": run["status"]}


# ---------- 执行线程 ----------

def _progress(run_id: str):
    def cb(stage, percent, message):
        if stage is None:
            return
        db.execute("UPDATE runs SET progress_stage=?, progress_percent=? WHERE id=?",
                   (stage, int(percent or 0), run_id))
        emit_event(run_id, "progress", {"stage": stage, "percent": int(percent or 0), "message": message})
    return cb


def _build_job(run: dict) -> dict:
    params = json.loads(run["params"])
    d1 = _to_date(params["period_start"])
    d2 = _to_date(params["period_end"])
    warmup_start = cal.prev_trading_day(d1, 90)
    symbols = params.get("symbols") or []
    if run["kind"] == "backtest":
        history = {}
        for s in symbols:
            bars = sm.daily_range(s, warmup_start, d2)
            history[s] = [{k: v for k, v in b.items() if k != "date"} for b in bars]
        bench = [{k: v for k, v in b.items() if k != "date"}
                 for b in sm.daily_range(sm.BENCHMARK, d1, d2)]
        dates = [b["ts"] for b in sm.daily_range(symbols[0], d1, d2)] if symbols else []
        sp = validator.parse_strategy_params(run["code"]) or {}
        return {"kind": "backtest", "code": run["code"], "params": params, "strategy_params": sp,
                "history": history, "dates": dates, "benchmark": bench,
                "market": params.get("market") or ("futures" if run["market_hint"] else "stock")}
    else:
        history = {}
        for s in symbols:
            bars = sm.daily_range(s, d1, d2)
            history[s] = [{k: v for k, v in b.items() if k != "date"} for b in bars]
        dates = [b["ts"] for b in sm.daily_range(symbols[0], d1, d2)] if symbols else []
        return {"kind": "factor_analysis", "code": run["code"], "code_type": run["code_type"],
                "params": params, "history": history, "dates": dates}


def _worker(run_id: str):
    run = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
    if not run:
        return
    if run["cancel_requested"]:
        _finish(run_id, "cancelled", "提交后即被取消")
        return
    asset = db.one(f"SELECT * FROM {'strategies' if run['asset_type'] == 'strategy' else 'factors'} WHERE id=?",
                   (run["asset_id"],))
    db.execute("UPDATE runs SET status='running', started_at=? WHERE id=?", (now_iso(), run_id))
    emit_event(run_id, "run_started", {"status": "running"})
    cb = _progress(run_id)
    cancel_event = threading.Event()
    _cancel_events[run_id] = cancel_event

    market = asset["market"] if asset else "stock"
    params = json.loads(run["params"])
    params["market"] = market
    db.execute("UPDATE runs SET params=? WHERE id=?", (json.dumps(params, ensure_ascii=False), run_id))
    run["market_hint"] = market == "futures"
    run["params"] = json.dumps(params)

    job = _build_job(run)
    outcome = sandbox.run_job(job, on_progress=cb, cancel_event=cancel_event)

    _cancel_events.pop(run_id, None)
    if outcome.get("cancelled"):
        _finish(run_id, "cancelled", "用户取消")
    elif "data_insufficient" in outcome:
        _finish(run_id, "failed", outcome["data_insufficient"])
    elif "error" in outcome:
        _finish(run_id, "failed", outcome["error"])
    else:
        result = outcome["result"]
        db.execute("UPDATE runs SET metrics=?, result=? WHERE id=?",
                   (json.dumps(result.get("metrics"), ensure_ascii=False),
                    json.dumps(result, ensure_ascii=False), run_id))
        db.execute("UPDATE runs SET progress_stage='archiving', progress_percent=100 WHERE id=?", (run_id,))
        _finish(run_id, "succeeded", None, result)


_cancel_events: dict[str, threading.Event] = {}


def _finish(run_id: str, status: str, error: str | None, result: dict | None = None):
    db.execute("UPDATE runs SET status=?, error=?, finished_at=? WHERE id=?", (status, error, now_iso(), run_id))
    _audit(run_id, status, error)


def _audit(run_id: str, status: str, error: str | None = None):
    run = db.one("SELECT user_id FROM runs WHERE id=?", (run_id,))
    if run:
        db.execute("INSERT INTO audit_log(user_id,action,target,detail,created_at) VALUES(?,?,?,?,?)",
                   (run["user_id"], f"run.{status}", run_id,
                    json.dumps({"error": error}, ensure_ascii=False) if error else None, now_iso()))
    emit_event(run_id, "run_finished", {"status": status, "error": error})
    run = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
    _notify(run)
    # 取消事件置位，确保等待中的 SSE 退出
    ev = _cancel_events.get(run_id)
    if ev:
        ev.set()


def _notify(run: dict):
    from . import notify
    title = "回测完成" if run["kind"] == "backtest" else "因子分析完成"
    if run["status"] == "failed":
        title = "回测失败" if run["kind"] == "backtest" else "因子分析失败"
    elif run["status"] == "cancelled":
        title = "回测已取消" if run["kind"] == "backtest" else "因子分析已取消"
    notify.push(run["user_id"], title, f"运行 {run['id'][:8]}… 状态：{run['status']}" + (f"，原因：{run['error']}" if run["error"] else ""))
