"""Simulation accounts: accelerated clock driving frozen strategy versions bar-by-bar.

Each running account has a background thread that advances one synthetic minute bar
every 0.5 real seconds, executing the frozen version code with the shared backtest
engine primitives (build_namespace / BacktestEngine internals). State is persisted
into sim_state (JSON columns) after every tick.
"""
from __future__ import annotations

import json
import threading
import time
from datetime import date
from typing import Any, Optional

from ..core import synthetic_market as mkt
from ..core.config import SIM_MAX_ACCOUNTS
from ..core.envelope import (CODE_BAD_PARAM, CODE_CONFLICT, CODE_NOT_FOUND, CODE_QUOTA,
                             CODE_STATE_CONFLICT, ApiError)
from ..engine.backtest import BacktestEngine, Ctx, build_namespace
from ..engine.validator import validate_strategy_code
from ..models.db import db
from .runs_service import j, new_id, now, uj

TICK_SECONDS = 0.5

_threads: dict[str, threading.Thread] = {}
_lock = threading.Lock()


# ---------------------------------------------------------------- persistence helpers

def _get_account(user: dict, aid: str):
    row = db.one("SELECT * FROM simulation_accounts WHERE id=? AND user_id=?", (aid, user["id"]))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "仿真账户不存在")
    return row


def _load_state(aid: str) -> dict:
    row = db.one("SELECT * FROM sim_state WHERE account_id=?", (aid,))
    if row is None:
        return {}
    return {
        "cash": row["cash"], "positions": uj(row["positions"], {}) or {},
        "equity_curve": uj(row["equity_curve"], []) or [],
        "orders": uj(row["orders"], []) or [], "trades": uj(row["trades"], []) or [],
        "logs": uj(row["logs"], []) or [], "daily": uj(row["daily"], []) or [],
        "order_seq": row["order_seq"] or 0, "version_code": row["version_code"],
        "strategy_params": uj(row["strategy_params"], {}) or {},
        "bar_index": row["bar_index"] or 0, "pending_orders": uj(row["pending_orders"], []) or [],
        "daily_snap": uj(row["daily_snap"], {}) or {},
    }


def _save_state(aid: str, st: dict) -> None:
    with db.tx() as conn:
        conn.execute(
            """INSERT INTO sim_state(account_id, cash, positions, equity_curve, orders, trades, logs, daily,
                                    order_seq, version_code, strategy_params, bar_index, pending_orders, daily_snap)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(account_id) DO UPDATE SET cash=excluded.cash, positions=excluded.positions,
                 equity_curve=excluded.equity_curve, orders=excluded.orders, trades=excluded.trades,
                 logs=excluded.logs, daily=excluded.daily, order_seq=excluded.order_seq,
                 version_code=excluded.version_code, strategy_params=excluded.strategy_params,
                 bar_index=excluded.bar_index, pending_orders=excluded.pending_orders, daily_snap=excluded.daily_snap""",
            (aid, st["cash"], j(st["positions"]), j(st["equity_curve"][-5000:]), j(st["orders"][-2000:]),
             j(st["trades"][-5000:]), j(st["logs"][-3000:]), j(st["daily"][-2000:]),
             st["order_seq"], st["version_code"], j(st["strategy_params"]), st["bar_index"],
             j(st.get("pending_orders", [])), j(st.get("daily_snap", {}))),
        )


def _set_status(aid: str, status: str, error: Optional[str] = None) -> None:
    with db.tx() as conn:
        conn.execute("UPDATE simulation_accounts SET status=?, sim_clock=COALESCE(sim_clock, sim_clock), updated_at=? WHERE id=?",
                     (status, now(), aid))


# ---------------------------------------------------------------- account CRUD

def create_account(user: dict, strategy_id: str, version_id: str, name: Optional[str],
                   init_cash: float) -> dict:
    if init_cash <= 0:
        raise ApiError(CODE_BAD_PARAM, "init_cash 必须大于 0")
    strat = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (strategy_id, user["id"]))
    if not strat:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    if strat["reference_market"] == "etf":
        raise ApiError(CODE_STATE_CONFLICT, "ETF 策略暂不支持仿真（仅 stock/futures）")
    ver = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type='strategy' AND asset_id=?", (version_id, strategy_id))
    if not ver:
        raise ApiError(CODE_NOT_FOUND, "版本不存在或不属于该策略")
    count = db.val("SELECT COUNT(*) FROM simulation_accounts WHERE user_id=?", (user["id"],)) or 0
    if count >= SIM_MAX_ACCOUNTS:
        raise ApiError(CODE_QUOTA, f"每个用户最多创建 {SIM_MAX_ACCOUNTS} 个仿真账户")
    v = validate_strategy_code(ver["code"], strat["market"], strat["reference_market"])
    if not v["ok"]:
        raise ApiError(CODE_STATE_CONFLICT, "版本代码校验未通过，不能用于仿真", data={"errors": v["errors"]})
    aid = new_id("sim")
    params = uj(ver["parameters"], {}) or {}
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO simulation_accounts(id, user_id, strategy_id, version_id, market, name, init_cash, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (aid, user["id"], strategy_id, version_id, strat["market"],
             name or f"{strat['name']} v{ver['version_number']}", init_cash, "stopped", now(), now()),
        )
    _save_state(aid, {
        "cash": float(init_cash), "positions": {}, "equity_curve": [{"ts": now(), "equity": float(init_cash)}],
        "orders": [], "trades": [], "logs": [{"ts": now(), "level": "info", "message": "仿真账户已创建"}],
        "daily": [], "order_seq": 0, "version_code": ver["code"],
        "strategy_params": params.get("strategy", {}), "bar_index": 0, "pending_orders": [], "daily_snap": {},
    })
    return {"id": aid, "status": "stopped"}


def list_accounts(user: dict, offset: int, limit: int) -> dict:
    limit = max(1, min(limit, 100))
    total = db.val("SELECT COUNT(*) FROM simulation_accounts WHERE user_id=?", (user["id"],)) or 0
    rows = db.all(
        """SELECT a.id, a.name, a.market, a.status, a.updated_at, s.name AS strategy_name, v.version_number
           FROM simulation_accounts a JOIN strategies s ON s.id=a.strategy_id
           JOIN asset_versions v ON v.id=a.version_id
           WHERE a.user_id=? ORDER BY a.updated_at DESC LIMIT ? OFFSET ?""",
        (user["id"], limit, offset),
    )
    items = [{"id": r["id"], "name": r["name"], "market": r["market"], "strategy_name": r["strategy_name"],
              "version_number": r["version_number"], "status": r["status"], "updated_at": r["updated_at"]}
             for r in rows]
    return {"items": items, "total": total, "has_more": offset + limit < total,
            "next_offset": offset + limit if offset + limit < total else None}


def account_detail(user: dict, aid: str) -> dict:
    row = _get_account(user, aid)
    ver = db.one("SELECT version_number FROM asset_versions WHERE id=?", (row["version_id"],))
    return {
        "id": row["id"], "strategy_id": row["strategy_id"], "version_id": row["version_id"], "run_id": None,
        "market": row["market"], "name": row["name"], "init_cash": row["init_cash"],
        "strategy_name": db.val("SELECT name FROM strategies WHERE id=?", (row["strategy_id"],)),
        "version_number": ver["version_number"] if ver else None,
        "created_at": row["created_at"], "sim_clock": row["sim_clock"],
        "trading_status": row["status"], "error_message": None,
    }


def patch_account(user: dict, aid: str, name: Optional[str], version_id: Optional[str]) -> dict:
    row = _get_account(user, aid)
    if version_id and version_id != row["version_id"]:
        if row["status"] != "stopped":
            raise ApiError(CODE_STATE_CONFLICT, "切换版本需先停止账户")
        ver = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type='strategy' AND asset_id=?",
                     (version_id, row["strategy_id"]))
        if not ver:
            raise ApiError(CODE_NOT_FOUND, "版本不存在或不属于该策略")
        st = _load_state(aid)
        st["version_code"] = ver["code"]
        st["strategy_params"] = (uj(ver["parameters"], {}) or {}).get("strategy", {})
        st["bar_index"] = 0
        with db.tx() as conn:
            conn.execute("UPDATE simulation_accounts SET version_id=?, updated_at=? WHERE id=?", (version_id, now(), aid))
        _save_state(aid, st)
    if name:
        with db.tx() as conn:
            conn.execute("UPDATE simulation_accounts SET name=?, updated_at=? WHERE id=?", (name, now(), aid))
    return account_detail(user, aid)


def delete_account(user: dict, aid: str, confirm_name: str) -> None:
    row = _get_account(user, aid)
    if confirm_name != row["name"]:
        raise ApiError(CODE_BAD_PARAM, "confirm_name 与账户名称不匹配，删除需二次确认")
    stop_account(user, aid, wait=False)
    with db.tx() as conn:
        conn.execute("DELETE FROM simulation_accounts WHERE id=?", (aid,))


# ---------------------------------------------------------------- state machine & engine

def start_account(user: dict, aid: str) -> dict:
    row = _get_account(user, aid)
    if row["status"] in ("running", "starting"):
        raise ApiError(CODE_STATE_CONFLICT, f"账户已在运行（{row['status']}）")
    _set_status(aid, "starting")
    t = threading.Thread(target=_run_loop, args=(aid, user["id"]), daemon=True, name=f"sim-{aid[:8]}")
    with _lock:
        _threads[aid] = t
    t.start()
    return {"status": "starting", "requested": "start"}


def stop_account(user: dict, aid: str, wait: bool = True) -> dict:
    row = _get_account(user, aid)
    if row["status"] in ("stopped", "stopping"):
        return {"status": "stopped" if row["status"] == "stopped" else "stopping", "requested": "stop"}
    _set_status(aid, "stopping")
    t = _threads.get(aid)
    if t and wait:
        t.join(timeout=5)
    return {"status": "stopping", "requested": "stop"}


def restart_account(user: dict, aid: str) -> dict:
    row = _get_account(user, aid)
    if row["status"] not in ("stopped", "failed"):
        stop_account(user, aid, wait=True)
    return start_account(user, aid)


def _status(aid: str) -> str:
    return db.val("SELECT status FROM simulation_accounts WHERE id=?", (aid,)) or "stopped"


class _SimEngine:
    """Wraps BacktestEngine internals for incremental minute-bar execution."""

    def __init__(self, aid: str, market: str, init_cash: float, code: str, params: dict, st: dict):
        self.aid = aid
        self.market = market
        self.code = code
        self.params = params
        self.st = st
        symbols = params.get("symbols") or params.get("contracts") or []
        if isinstance(symbols, str):
            symbols = [s.strip() for s in symbols.split(",") if s.strip()]
        if not symbols:
            symbols = ["RB", "CU"] if market == "futures" else ["600519.SH", "600036.SH"]
        self.symbols = symbols
        # preload daily warmup + current day minute bars
        self.bars: dict[str, list[dict]] = {}
        for s in symbols:
            daily = mkt.daily(s, count=60)
            self.bars[s] = list(daily)
        self.engine = BacktestEngine(
            market=market, symbols=symbols, bars_by_symbol=self.bars,
            benchmark_bars=mkt.daily("SH000001", count=60),
            strategy_params=dict(params), init_cash=init_cash,
        )
        self.engine.cash = float(st["cash"])
        # restore positions from persisted JSON
        for key, p in (st.get("positions") or {}).items():
            self.engine.positions[key] = dict(p)
        self.engine.trades = list(st.get("trades") or [])
        self.engine.logs = list(st.get("logs") or [])
        self.engine.pending_orders = list(st.get("pending_orders") or [])
        self.engine._bar_index = {s: len(self.bars[s]) for s in self.bars}
        ns = build_namespace()
        exec(compile(self.code, "<sim-strategy>", "exec"), ns)  # noqa: S102 - AST-validated frozen version
        self.ns = ns
        # merge code-level STRATEGY_PARAMS with persisted version params (same as run_backtest)
        merged_params = dict(ns.get("STRATEGY_PARAMS", {}))
        merged_params.update(dict(params or {}))
        self.params = merged_params
        self.engine.strategy_params = merged_params
        if not st.get("bar_index") and not st.get("trades"):
            init = ns.get("initialize")
            if init:
                init(Ctx(self.engine))

    def tick(self) -> bool:
        """Advance the clock by one minute bar across all symbols (never exhausts)."""
        ts = self._next_ts()
        if ts is None:
            return False
        self.engine.current_ts = ts
        day = ts[:10]
        prev_day = self.st.get("daily_snap", {}).get("day")
        if prev_day and day != prev_day:
            for pos in self.engine.positions.values():
                pos["td_qty"] = 0  # T+1 rollover
        import hashlib as _h
        import random as _r
        for s in self.symbols:
            last = self.bars[s][-1]
            rng = _r.Random(int(_h.sha256(f"sim-{s}-{ts}".encode()).hexdigest()[:16], 16))
            o = last["c"]
            c = max(0.01, o * (1 + rng.gauss(0, 0.0012)))
            hi = max(o, c) * (1 + abs(rng.gauss(0, 0.0006)))
            lo = min(o, c) * (1 - abs(rng.gauss(0, 0.0006)))
            v = int(40000 * rng.uniform(0.4, 1.8))
            bar = {"ts": ts, "o": round(o, 3), "h": round(hi, 3), "l": round(lo, 3),
                   "c": round(c, 3), "v": v, "a": round(v * c, 2)}
            self.bars[s].append(bar)
            self.engine._bar_index[s] = len(self.bars[s])
        # execute pending orders at this bar's close (next-bar fill approximation)
        exec_bars = {s: self.bars[s][-1] for s in self.symbols}
        self.engine._execute_orders(exec_bars)
        # run user code
        from ..engine.backtest import _BarData
        handle_bar = self.ns.get("handle_bar")
        if handle_bar:
            data = _BarData(self.engine)
            handle_bar(Ctx(self.engine), data)
        equity = self.engine._market_value()
        self.engine.equity_curve.append({"ts": ts, "equity": round(equity, 2)})
        snap_day = self.st.setdefault("daily_snap", {})
        if snap_day.get("day") != day:
            snap_day["day"] = day
            snap_day["open_equity"] = equity
        snap_day["last_equity"] = equity
        snap_day["last_ts"] = ts
        return True

    def _next_ts(self) -> Optional[str]:
        last = max(self.bars[s][-1]["ts"] for s in self.symbols)
        sessions = [(9 * 60 + 30, 11 * 60 + 30), (13 * 60, 15 * 60)]
        d = last[:10]
        if len(last) >= 16 and last[10] == "T":
            try:
                hh, mm = int(last[11:13]), int(last[14:16])
                minute_of_day = hh * 60 + mm
            except Exception:
                minute_of_day = None
            if minute_of_day is not None:
                for s, e in sessions:
                    if s <= minute_of_day < e - 1:
                        nxt = minute_of_day + 1
                        return f"{d}T{nxt // 60:02d}:{nxt % 60:02d}:00"
        # roll to next trading day 09:31 (also covers daily-only warmup bars)
        from datetime import timedelta
        nd = date.fromisoformat(d) + timedelta(days=1)
        for _ in range(30):
            if mkt.is_trading_day(nd):
                break
            nd += timedelta(days=1)
        nxt = 9 * 60 + 31
        return f"{nd.isoformat()}T{nxt // 60:02d}:{nxt % 60:02d}:00"

    def persist(self) -> None:
        st = self.st
        st["cash"] = self.engine.cash
        st["positions"] = {k: dict(v) for k, v in self.engine.positions.items()}
        st["trades"] = self.engine.trades
        st["logs"] = self.engine.logs
        st["pending_orders"] = self.engine.pending_orders
        st["bar_index"] = len(self.engine.equity_curve)
        eq = self.engine.equity_curve
        st["equity_curve"] = [{"ts": p["ts"], "equity": p["equity"], "pnl": round(p["equity"] - self.engine.init_cash, 2)} for p in eq]
        # orders log derived from trades plus pending
        orders = []
        for i, t in enumerate(self.engine.trades):
            orders.append({"seq": i + 1, "ts": t["ts"], "symbol": t["symbol"], "side": t["side"],
                           "offset": t["offset"], "price": t["price"], "qty": t["qty"],
                           "status": "filled", "type": "market", "reason": t.get("reason", "")})
        for i, o in enumerate(self.engine.pending_orders):
            orders.append({"seq": len(self.engine.trades) + i + 1, "ts": self.engine.current_ts,
                           "symbol": o["symbol"], "side": o["side"], "offset": "open" if o["side"] in ("buy", "short") else "close",
                           "price": None, "qty": o["qty"], "status": "pending", "type": "market",
                           "reason": o.get("reason", "")})
        st["orders"] = orders
        # daily performance snapshots
        snap = self.st.get("daily_snap") or {}
        if snap.get("day"):
            day_entry = {"date": snap["day"], "open_equity": snap.get("open_equity"),
                         "close_equity": snap.get("last_equity"), "ts": snap.get("last_ts")}
            daily = st.get("daily") or []
            daily = [d for d in daily if d["date"] != snap["day"]]
            daily.append(day_entry)
            st["daily"] = daily
        _save_state(self.aid, st)


def _run_loop(aid: str, user_id: str) -> None:
    engine: Optional[_SimEngine] = None
    try:
        acct = db.one("SELECT * FROM simulation_accounts WHERE id=?", (aid,))
        st = _load_state(aid)
        engine = _SimEngine(aid, acct["market"], acct["init_cash"], st["version_code"], st["strategy_params"], st)
        _set_status(aid, "running")
        while _status(aid) == "running":
            time.sleep(TICK_SECONDS)
            if _status(aid) != "running":
                break
            engine.tick()
            engine.persist()
            with db.tx() as conn:
                conn.execute("UPDATE simulation_accounts SET sim_clock=?, updated_at=? WHERE id=?",
                             ((engine.engine.current_ts or now()), now(), aid))
        _set_status(aid, "stopped")
    except Exception as e:
        if engine is not None:
            try:
                engine.engine.logs.append({"ts": now(), "level": "error", "message": f"{type(e).__name__}: {e}"})
                engine.persist()
            except Exception:
                pass
        with db.tx() as conn:
            conn.execute("UPDATE simulation_accounts SET status='failed', updated_at=? WHERE id=?", (now(), aid))
    finally:
        with _lock:
            _threads.pop(aid, None)
