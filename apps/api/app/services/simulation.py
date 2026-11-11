# 仿真盘服务：账户 CRUD+版本绑定校验（ETF 拒绝）、控制状态机（并发防护）、加速模拟时钟运行器
# 运行器为后台线程：每真实秒推进 60 个合成分钟 bar，进程内执行冻结版本代码 + 模拟撮合，状态持久化 SQLite
import datetime as dt
import json
import math
import threading

from ..core import calendar as cal
from ..core import synthetic_market as sm
from ..core.errors import ApiError
from ..engine.backtest import BarData
from ..models.db import db, new_id, now_iso

MAX_ACCOUNTS_PER_USER = 5
BARS_PER_SECOND = 60
STATUS_FLOW = {
    "start": {"stopped": "starting", "failed": "starting"},
    "stop": {"running": "stopping"},
    "restart": {"running": "stopping", "stopped": "starting", "failed": "starting"},
}

_locks: dict[str, threading.Lock] = {}
_runners: dict[str, dict] = {}  # account_id -> {thread, stop_event}
_ctrl_lock = threading.Lock()


def _lock(account_id: str) -> threading.Lock:
    with _ctrl_lock:
        if account_id not in _locks:
            _locks[account_id] = threading.Lock()
        return _locks[account_id]


def get_account(account_id: str, user_id: str) -> dict:
    acc = db.one("SELECT * FROM simulation_accounts WHERE id=?", (account_id,))
    if acc is None:
        raise ApiError(40401, "仿真账户不存在")
    if acc["user_id"] != user_id:
        raise ApiError(40301, "无权限访问该仿真账户")
    return acc


# ---------- 版本可选页 ----------

def versioned_page(user_id: str, market: str | None, offset: int, limit: int) -> list[dict]:
    where, args = ["s.user_id=?"], [user_id]
    if market:
        where.append("s.market=?"); args.append(market)
    rows = db.query(f"SELECT s.* FROM strategies s WHERE {' AND '.join(where)} ORDER BY s.updated_at DESC", tuple(args))
    out = []
    for s in rows:
        versions = db.query("SELECT * FROM asset_versions WHERE asset_type='strategy' AND asset_id=?"
                            " ORDER BY version_number", (s["id"],))
        if not versions:
            continue
        out.append({"id": s["id"], "name": s["name"], "market": s["market"],
                    "reference_market": s["reference_market"], "updated_at": s["updated_at"],
                    "versions": [{"id": v["id"], "version_number": v["version_number"],
                                  "name": v["name"], "updated_at": v["created_at"]} for v in versions]})
    return out[offset:offset + limit]


# ---------- 账户 CRUD ----------

def create_account(user_id: str, body: dict) -> dict:
    strategy_id, version_id = body.get("strategy_id"), body.get("version_id")
    init_cash = body.get("init_cash")
    if not strategy_id or not version_id:
        raise ApiError(40001, "缺少 strategy_id/version_id")
    if not isinstance(init_cash, (int, float)) or init_cash <= 0:
        raise ApiError(40001, "init_cash 必须为正数")
    strategy = db.one("SELECT * FROM strategies WHERE id=?", (strategy_id,))
    if strategy is None or strategy["user_id"] != user_id:
        raise ApiError(40401, "策略不存在")
    version = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type='strategy' AND asset_id=?",
                     (version_id, strategy_id))
    if version is None:
        raise ApiError(40401, "版本不存在或不属于该策略")
    # 市场能力：ETF 研究分类不可仿真
    if strategy["market"] not in ("stock", "futures") or strategy["reference_market"] == "etf":
        raise ApiError(40902, "ETF 类型策略不支持仿真（仅 stock/futures 市场可仿真）")
    count = db.one("SELECT COUNT(*) AS n FROM simulation_accounts WHERE user_id=?", (user_id,))["n"]
    if count >= MAX_ACCOUNTS_PER_USER:
        raise ApiError(41001, f"仿真账户额度不足（每用户最多 {MAX_ACCOUNTS_PER_USER} 个）")
    aid = new_id()
    name = (body.get("name") or f"仿真账户-{aid[:6]}").strip()
    db.execute("INSERT INTO simulation_accounts(id,user_id,name,strategy_id,version_id,market,init_cash,"
               "status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
               (aid, user_id, name, strategy_id, version_id, strategy["market"], float(init_cash),
                "stopped", now_iso(), now_iso()))
    db.execute("INSERT INTO sim_state(account_id,cash,sim_clock,bar_index) VALUES(?,?,?,0)",
               (aid, float(init_cash), now_iso()))
    _audit(user_id, "simulation.create", aid, {"strategy_id": strategy_id, "version_id": version_id})
    return {"id": aid, "status": "stopped"}


def list_accounts(user_id: str, offset: int, limit: int) -> list[dict]:
    rows = db.query("SELECT * FROM simulation_accounts WHERE user_id=? ORDER BY updated_at DESC", (user_id,))
    out = []
    for a in rows[offset:offset + limit]:
        s = db.one("SELECT name FROM strategies WHERE id=?", (a["strategy_id"],))
        v = db.one("SELECT version_number FROM asset_versions WHERE id=?", (a["version_id"],))
        out.append({"id": a["id"], "name": a["name"], "market": a["market"],
                    "strategy_name": s["name"] if s else "?", "version_number": v["version_number"] if v else None,
                    "status": a["status"], "updated_at": a["updated_at"]})
    return out


def account_detail(account_id: str, user_id: str) -> dict:
    a = get_account(account_id, user_id)
    s = db.one("SELECT * FROM strategies WHERE id=?", (a["strategy_id"],))
    v = db.one("SELECT * FROM asset_versions WHERE id=?", (a["version_id"],))
    state = db.one("SELECT * FROM sim_state WHERE account_id=?", (account_id,))
    run_id = _runner_run_id(account_id)
    return {"id": a["id"], "strategy_id": a["strategy_id"], "version_id": a["version_id"],
            "run_id": run_id, "market": a["market"], "name": a["name"], "init_cash": a["init_cash"],
            "strategy_name": s["name"] if s else None,
            "version_number": v["version_number"] if v else None, "created_at": a["created_at"],
            "trading_status": a["trading_status"] or a["status"],
            "error_message": a["error_message"]}


def _runner_run_id(account_id: str) -> str | None:
    r = _runners.get(account_id)
    return (r or {}).get("run_id")


def patch_account(account_id: str, user_id: str, body: dict) -> dict:
    a = get_account(account_id, user_id)
    if "name" in body:
        db.execute("UPDATE simulation_accounts SET name=?, updated_at=? WHERE id=?",
                   ((body["name"] or "").strip() or a["name"], now_iso(), account_id))
    if "version_id" in body and body["version_id"] != a["version_id"]:
        if a["status"] != "stopped":
            raise ApiError(40902, "仅 stopped 状态可切换版本")
        v = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type='strategy' AND asset_id=?",
                   (body["version_id"], a["strategy_id"]))
        if v is None:
            raise ApiError(40401, "版本不存在或不属于该策略")
        db.execute("UPDATE simulation_accounts SET version_id=?, updated_at=? WHERE id=?",
                   (body["version_id"], now_iso(), account_id))
        _audit(user_id, "simulation.switch_version", account_id,
               {"from": a["version_id"], "to": body["version_id"]})
    return account_detail(account_id, user_id)


def delete_account(account_id: str, user_id: str, confirm_name: str | None) -> dict:
    a = get_account(account_id, user_id)
    if a["status"] in ("starting", "running", "stopping"):
        raise ApiError(40902, "请先停止账户再删除")
    if confirm_name != a["name"]:
        raise ApiError(40001, f"confirm_name 与账户名称不匹配（需要 '{a['name']}'）")
    stop_runner(account_id)
    db.execute("DELETE FROM simulation_accounts WHERE id=?", (account_id,))
    db.execute("DELETE FROM sim_state WHERE account_id=?", (account_id,))
    for table in ("sim_orders", "sim_trades", "sim_logs"):
        db.execute(f"DELETE FROM {table} WHERE account_id=?", (account_id,))
    _audit(user_id, "simulation.delete", account_id, {})
    return {"deleted": True}


# ---------- 控制 ----------

def control(account_id: str, user_id: str, action: str) -> dict:
    if action not in STATUS_FLOW:
        raise ApiError(40001, "action 必须为 start/stop/restart")
    with _lock(account_id):
        a = get_account(account_id, user_id)
        allowed = STATUS_FLOW[action]
        if a["status"] not in allowed:
            raise ApiError(40902, f"当前状态 {a['status']} 不支持 {action}（允许的起始状态: {sorted(allowed)}）")
        if action == "stop":
            db.execute("UPDATE simulation_accounts SET status='stopping', updated_at=? WHERE id=?",
                       (now_iso(), account_id))
            stop_runner(account_id)
            db.execute("UPDATE simulation_accounts SET status='stopped', trading_status='stopped', updated_at=? WHERE id=?",
                       (now_iso(), account_id))
            _audit(user_id, f"simulation.{action}", account_id, {})
            return {"status": "stopped", "requested": action}
        # start / restart（restart 先停再启）
        if action == "restart" and a["status"] == "running":
            db.execute("UPDATE simulation_accounts SET status='stopping' WHERE id=?", (account_id,))
            stop_runner(account_id)
        db.execute("UPDATE simulation_accounts SET status='starting', updated_at=?, error_message=NULL WHERE id=?",
                   (now_iso(), account_id))
        _audit(user_id, f"simulation.{action}", account_id, {})
        started = _launch_runner(account_id, user_id)
        status = "running" if started else "failed"
        db.execute("UPDATE simulation_accounts SET status=?, trading_status=?, updated_at=? WHERE id=?",
                   (status, status, now_iso(), account_id))
        return {"status": status, "requested": action}


def stop_runner(account_id: str):
    r = _runners.pop(account_id, None)
    if r:
        r["stop_event"].set()
        r["thread"].join(timeout=5)
        _log(account_id, "INFO", "运行器已停止")


def _launch_runner(account_id: str, user_id: str) -> bool:
    try:
        acc = db.one("SELECT * FROM simulation_accounts WHERE id=?", (account_id,))
        version = db.one("SELECT * FROM asset_versions WHERE id=?", (acc["version_id"],))
        stop_event = threading.Event()
        run_id = new_id()
        t = threading.Thread(target=_runner_loop, args=(account_id, version["code"], stop_event, run_id), daemon=True)
        _runners[account_id] = {"thread": t, "stop_event": stop_event, "run_id": run_id}
        t.start()
        _log(account_id, "INFO", f"运行器启动（冻结版本 {version['version_number']}，加速时钟 60 bar/秒）")
        return True
    except Exception as e:  # noqa: BLE001
        db.execute("UPDATE simulation_accounts SET error_message=? WHERE id=?", (str(e), account_id))
        _log(account_id, "ERROR", f"启动失败: {e}")
        return False


# ---------- 运行器（加速模拟时钟） ----------

def _load_state(account_id: str) -> dict:
    row = db.one("SELECT * FROM sim_state WHERE account_id=?", (account_id,))
    return {"cash": row["cash"], "positions": json.loads(row["positions"] or "{}"),
            "bar_index": row["bar_index"], "equity_curve": json.loads(row["equity_curve"] or "[]"),
            "daily_records": json.loads(row["daily_records"] or "[]"),
            "sim_clock": row["sim_clock"]}


def _save_state(account_id: str, st: dict):
    db.execute("UPDATE sim_state SET cash=?, positions=?, bar_index=?, equity_curve=?, daily_records=?, sim_clock=?"
               " WHERE account_id=?",
               (st["cash"], json.dumps(st["positions"], ensure_ascii=False), st["bar_index"],
                json.dumps(st["equity_curve"][-20000:], ensure_ascii=False),
                json.dumps(st["daily_records"], ensure_ascii=False), st["sim_clock"], account_id))


def _log(account_id: str, level: str, message: str):
    db.execute("INSERT INTO sim_logs(account_id,ts,level,message) VALUES(?,?,?,?)",
               (account_id, now_iso(), level, message))


class _SimCtx:
    """仿真执行上下文（与回测 ctx 同构 API）。"""

    def __init__(self, account_id: str, st: dict, market: str, price: dict, cur_ts: str, params: dict):
        self._acc, self._st, self._market = account_id, st, market
        self._price, self._ts = price, cur_ts
        self.params = params
        self.cash = st["cash"]
        self.positions = {s: {"qty": p["qty"], "avg_cost": p["avg_cost"], "direction": p["direction"]}
                          for s, p in st["positions"].items()}
        self.orders: list[dict] = []

    def log(self, msg):
        _log(self._acc, "INFO", str(msg)[:500])

    def buy(self, symbol, qty, reason=""):
        if qty and qty > 0:
            self.orders.append({"symbol": symbol, "side": "buy", "offset": "open", "qty": int(qty), "reason": reason})

    def sell(self, symbol, qty, reason=""):
        if qty and qty > 0:
            self.orders.append({"symbol": symbol, "side": "sell", "offset": "close", "qty": int(qty), "reason": reason})

    def open_long(self, c, lots, reason=""):
        if self._market == "futures" and lots and lots > 0:
            self.orders.append({"symbol": c, "side": "buy", "offset": "open", "qty": int(lots), "reason": reason})

    def open_short(self, c, lots, reason=""):
        if self._market == "futures" and lots and lots > 0:
            self.orders.append({"symbol": c, "side": "sell", "offset": "open", "qty": int(lots), "reason": reason})

    def close_long(self, c, lots, reason=""):
        if self._market == "futures" and lots and lots > 0:
            self.orders.append({"symbol": c, "side": "sell", "offset": "close", "qty": int(lots), "reason": reason})

    def close_short(self, c, lots, reason=""):
        if self._market == "futures" and lots and lots > 0:
            self.orders.append({"symbol": c, "side": "buy", "offset": "close", "qty": int(lots), "reason": reason})


def _match_sim(account_id: str, st: dict, market: str, orders: list[dict], price: dict, ts: str):
    """模拟撮合：按当前 bar 收盘价立即全额成交（记录订单+成交）。"""
    is_futures = market == "futures"
    for o in orders:
        sym = o["symbol"]
        px = price.get(sym)
        if px is None:
            _log(account_id, "WARN", f"拒单：{sym} 无行情")
            continue
        pos = st["positions"].get(sym)
        qty = o["qty"]
        order_id = f"O{new_id()[:12]}"
        if not is_futures:
            if o["side"] == "buy" and o["offset"] == "open":
                qty = (qty // 100) * 100
                if qty <= 0:
                    continue
                amount = px * qty
                fee = max(amount * 0.00025, 5.0)
                if amount + fee > st["cash"]:
                    qty = int(st["cash"] / (px * 1.001) / 100) * 100
                    if qty <= 0:
                        _insert_order(account_id, order_id, sym, o, px, qty, "rejected", ts)
                        continue
                    amount, fee = px * qty, max(px * qty * 0.00025, 5.0)
                st["cash"] -= amount + fee
                if pos:
                    pos["avg_cost"] = (pos["avg_cost"] * pos["qty"] + amount) / (pos["qty"] + qty)
                    pos["qty"] += qty
                else:
                    st["positions"][sym] = {"qty": qty, "avg_cost": px, "direction": "long", "td_qty": qty}
                _trade(account_id, order_id, sym, o, px, qty, amount, fee, ts)
            elif pos and o["side"] == "sell":
                sellable = pos["qty"] - pos.get("td_qty", 0)
                qty = min(qty, sellable)
                if qty <= 0:
                    _insert_order(account_id, order_id, sym, o, px, qty, "rejected", ts)
                    continue
                amount = px * qty
                fee = max(amount * 0.00025, 5.0)
                st["cash"] += amount - fee
                pos["qty"] -= qty
                _trade(account_id, order_id, sym, o, px, qty, amount, fee, ts)
                if pos["qty"] == 0:
                    del st["positions"][sym]
        else:
            m = sm.INSTRUMENT_MAP.get(sym, {}).get("contract_multiplier", 1)
            amount = px * m * qty
            if o["offset"] == "open":
                direction = "long" if o["side"] == "buy" else "short"
                if pos and pos["direction"] != direction:
                    _insert_order(account_id, order_id, sym, o, px, qty, "rejected", ts)
                    continue
                margin = amount * 0.12
                fee = amount * 0.00025
                if margin + fee > st["cash"]:
                    _insert_order(account_id, order_id, sym, o, px, qty, "rejected", ts)
                    continue
                st["cash"] -= margin + fee
                pos = st["positions"].setdefault(sym, {"qty": 0, "avg_cost": 0.0,
                                                       "direction": direction, "td_qty": 0, "margin": 0.0})
                # avg_cost 统一为价格口径
                pos["avg_cost"] = (pos["avg_cost"] * pos["qty"] + px * qty) / (pos["qty"] + qty)
                pos["qty"] += qty
                pos["margin"] = pos["margin"] + margin
                _trade(account_id, order_id, sym, o, px, qty, amount, fee, ts)
            elif pos:
                qty = min(qty, pos["qty"])
                pnl = (px - pos["avg_cost"]) * m * qty if pos["direction"] == "long" \
                    else (pos["avg_cost"] - px) * m * qty
                fee = px * m * qty * 0.00025
                st["cash"] += pos["avg_cost"] * m * qty * 0.12 + pnl - fee
                pos["margin"] -= pos["avg_cost"] * m * qty * 0.12
                pos["qty"] -= qty
                _trade(account_id, order_id, sym, o, px, qty, amount, fee, ts, close_pnl=pnl - fee)
                if pos["qty"] == 0:
                    del st["positions"][sym]


def _insert_order(account_id, order_id, sym, o, px, qty, status, ts):
    db.execute("INSERT INTO sim_orders(id,account_id,order_id,symbol,direction,offset_flag,price,quantity,"
               "filled_quantity,status,ts) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
               (new_id(), account_id, order_id, sym, o["side"], o["offset"], px, o["qty"],
                qty if status == "filled" else 0, status, ts))


def _trade(account_id, order_id, sym, o, px, qty, amount, fee, ts, close_pnl=None):
    _insert_order(account_id, order_id, sym, o, px, qty, "filled", ts)
    db.execute("INSERT INTO sim_trades(id,account_id,trade_id,order_id,symbol,direction,offset_flag,price,"
               "quantity,amount,fee,close_pnl,ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (new_id(), account_id, f"T{new_id()[:12]}", order_id, sym, o["side"], o["offset"], px, qty,
                amount, fee, close_pnl, ts))


def _bars_sequence(symbols: list[str]):
    """合成分钟 bar 序列（最近交易日循环）。"""
    days = cal.all_trading_days()[-30:]
    for day in days * 100:  # 循环播放历史合成行情
        bars_by_sym = {}
        for s in symbols:
            bars = sm.minute_bars(s, day)
            if bars:
                bars_by_sym[s] = bars
        if not bars_by_sym:
            continue
        first = next(iter(bars_by_sym.values()))
        for i in range(len(first)):
            yield {s: bs[min(i, len(bs) - 1)] for s, bs in bars_by_sym.items()}, first[i]["ts"]


def _runner_loop(account_id: str, code: str, stop_event: threading.Event, run_id: str):
    """加速时钟：每秒 60 bar；逐 bar 执行冻结版本策略并模拟撮合。"""
    acc = db.one("SELECT * FROM simulation_accounts WHERE id=?", (account_id,))
    market = acc["market"]
    from . import validator
    params = validator.parse_strategy_params(code) or {}
    symbols = params.get("symbols") or params.get("contracts") or (
        sm.STOCK_POOLS["沪深300"] if market == "stock" else sm.FUTURES_SYMBOLS)
    symbols = [s for s in symbols if s in sm.INSTRUMENT_MAP] or (
        ["600000.SH"] if market == "stock" else ["RB"])
    try:
        safe_builtins = {"min": min, "max": max, "sum": sum, "len": len, "abs": abs, "round": round,
                         "range": range, "sorted": sorted, "list": list, "dict": dict, "tuple": tuple,
                         "int": int, "float": float, "str": str, "enumerate": enumerate, "zip": zip,
                         "isinstance": isinstance, "print": lambda *a, **k: None,
                         "__build_class__": __build_class__, "__name__": "simcode"}
        import math as _m
        import statistics as _st
        ns = {}
        g = {"__builtins__": safe_builtins, "math": _m, "statistics": _st}
        exec(compile(code, "<sim>", "exec"), g, ns)  # noqa: S102（冻结版本已过校验）
    except Exception as e:  # noqa: BLE001
        db.execute("UPDATE simulation_accounts SET status='failed', error_message=?, trading_status='failed' WHERE id=?",
                   (f"策略代码执行失败: {e}", account_id))
        _log(account_id, "ERROR", f"策略代码执行失败: {e}")
        return

    st = _load_state(account_id)
    bar_iter = _bars_sequence(symbols)
    history = {s: [] for s in symbols}
    initialize = ns.get("initialize")
    handle_bar = ns.get("handle_bar")
    ctx = _SimCtx(account_id, st, market, {}, "", params)
    if initialize:
        try:
            initialize(ctx)
        except Exception as e:  # noqa: BLE001
            _log(account_id, "ERROR", f"initialize 异常: {e}")

    def _equity(price):
        eq = st["cash"]
        for sym, p in st["positions"].items():
            px = price.get(sym, p["avg_cost"])
            if market == "futures":
                m = sm.INSTRUMENT_MAP.get(sym, {}).get("contract_multiplier", 1)
                eq += (px - p["avg_cost"]) * m * p["qty"] if p["direction"] == "long" \
                    else (p["avg_cost"] - px) * m * p["qty"]
            else:
                eq += p["qty"] * px
        return eq

    last_day = None
    try:
        while not stop_event.is_set():
            for _ in range(BARS_PER_SECOND):
                try:
                    bars, ts = next(bar_iter)
                except StopIteration:
                    return
                price = {s: b["c"] for s, b in bars.items()}
                for s, b in bars.items():
                    history[s].append({"ts": ts, "o": b["o"], "h": b["h"], "l": b["l"], "c": b["c"],
                                       "v": b["v"], "a": b["a"]})
                    history[s] = history[s][-2000:]
                ctx = _SimCtx(account_id, st, market, price, ts, params)
                bd = BarData(history, [b["ts"] for b in history[symbols[0]]], len(history[symbols[0]]) - 1)
                try:
                    handle_bar(ctx, bd)
                except Exception as e:  # noqa: BLE001
                    _log(account_id, "ERROR", f"handle_bar 异常: {e}")
                _match_sim(account_id, st, market, ctx.orders, price, ts)
                st["bar_index"] += 1
                eq = _equity(price)
                st["equity_curve"].append({"ts": ts, "equity": round(eq, 2),
                                           "pnl": round(eq - acc["init_cash"], 2)})
                day = ts[:10]
                if last_day is not None and day != last_day:
                    st["daily_records"].append({"date": last_day, "equity": round(eq, 2)})
                last_day = day
            _save_state(account_id, st)
            stop_event.wait(1.0)
    finally:
        _save_state(account_id, st)


# ---------- 交易数据查询 ----------

def _version_code(account_id: str) -> str:
    acc = db.one("SELECT * FROM simulation_accounts WHERE id=?", (account_id,))
    v = db.one("SELECT * FROM asset_versions WHERE id=?", (acc["version_id"],))
    return v["code"] if v else ""


def funds(account_id: str, user_id: str) -> dict:
    acc = get_account(account_id, user_id)
    st = _load_state(account_id)
    init = acc["init_cash"]
    eq = st["equity_curve"][-1]["equity"] if st["equity_curve"] else init
    total_fee = db.one("SELECT COALESCE(SUM(fee),0) AS f FROM sim_trades WHERE account_id=?", (account_id,))["f"]
    if acc["market"] == "futures":
        margin = sum(p.get("margin", 0.0) for p in st["positions"].values())
        long_mv = short_mv = 0.0
        holding_pnl = 0.0
        for sym, p in st["positions"].items():
            m = sm.INSTRUMENT_MAP.get(sym, {}).get("contract_multiplier", 1)
            last = (st["equity_curve"][-1]["equity"] if st["equity_curve"] else p["avg_cost"])
            px = p["avg_cost"]
            mv = px * m * p["qty"]
            if p["direction"] == "long":
                long_mv += mv
            else:
                short_mv += mv
        dynamic = st["cash"] + margin + holding_pnl
        return {"availableFunds": round(st["cash"], 2), "margin": round(margin, 2),
                "marginRatio": round(margin / dynamic, 4) if dynamic else None,
                "contractLeverage": round(dynamic / margin, 2) if margin else None,
                "longMarketValue": round(long_mv, 2), "shortMarketValue": round(short_mv, 2),
                "netExposureRatio": round((long_mv - short_mv) / dynamic, 4) if dynamic else None,
                "holdingPnl": round(holding_pnl, 2), "dynamicEquity": round(dynamic, 2),
                "totalProfit": round(eq - init, 2), "totalCommission": round(total_fee, 2)}
    market_value = sum(p["qty"] * p["avg_cost"] for p in st["positions"].values())
    float_pnl = 0.0
    t1_sellable = 0.0
    for sym, p in st["positions"].items():
        t1_sellable += (p["qty"] - p.get("td_qty", 0)) * p["avg_cost"]
    return {"availableFunds": round(st["cash"], 2), "frozenCapital": 0.0,
            "marketValue": round(market_value, 2), "totalProfit": round(eq - init, 2),
            "totalCommission": round(total_fee, 2), "netValue": round(eq / init, 4) if init else None,
            "t1SellableMarketValue": round(t1_sellable, 2), "totalEquity": round(eq, 2)}


def positions(account_id: str, user_id: str) -> list[dict]:
    acc = get_account(account_id, user_id)
    st = _load_state(account_id)
    items = []
    for sym, p in st["positions"].items():
        last = p["avg_cost"]
        if st["equity_curve"]:
            last = p["avg_cost"]  # 简化：无逐标的最新价快照时用成本价
        mv = p["qty"] * last
        float_pnl = (last - p["avg_cost"]) * p["qty"]
        item = {"symbol": sym, "volume": p["qty"], "sellable": p["qty"] - p.get("td_qty", 0),
                "tdPosition": p.get("td_qty", 0), "ydPosition": p["qty"] - p.get("td_qty", 0),
                "frozenPosition": 0, "costPrice": round(p["avg_cost"], 4), "lastPrice": round(last, 2),
                "marketValue": round(mv, 2), "floatPnl": round(float_pnl, 2)}
        if acc["market"] == "futures":
            m = sm.INSTRUMENT_MAP.get(sym, {}).get("contract_multiplier", 1)
            item.update({"direction": p["direction"], "margin": round(p.get("margin", 0.0), 2),
                         "holdPnl": round(float_pnl * m, 2)})
        items.append(item)
    return items


def orders(account_id: str, user_id: str, scope: str | None, skip: int = 0, count: int = 50) -> dict:
    get_account(account_id, user_id)
    where, args = "account_id=?", [account_id]
    if scope and scope != "all":
        where += " AND status=?"
        args.append(scope)
    total = db.one(f"SELECT COUNT(*) AS n FROM sim_orders WHERE {where}", tuple(args))["n"]
    rows = db.query(f"SELECT * FROM sim_orders WHERE {where} ORDER BY ts DESC LIMIT ? OFFSET ?",
                    tuple(args + [count, skip]))
    items = [{"orderId": r["order_id"], "symbol": r["symbol"], "direction": r["direction"],
              "offset": r["offset_flag"], "quantity": r["quantity"], "filledQuantity": r["filled_quantity"],
              "status": r["status"], "price": r["price"], "dateTime": r["ts"]} for r in rows]
    return {"items": items, "total": total, "has_more": skip + count < total}


def trades(account_id: str, user_id: str, scope: str | None, skip: int = 0, count: int = 50) -> dict:
    get_account(account_id, user_id)
    total = db.one("SELECT COUNT(*) AS n FROM sim_trades WHERE account_id=?", (account_id,))["n"]
    rows = db.query("SELECT * FROM sim_trades WHERE account_id=? ORDER BY ts DESC LIMIT ? OFFSET ?",
                    (account_id, count, skip))
    items = [{"tradeId": r["trade_id"], "orderId": r["order_id"], "symbol": r["symbol"],
              "direction": r["direction"], "offset": r["offset_flag"], "price": r["price"],
              "quantity": r["quantity"], "amount": r["amount"], "fee": r["fee"],
              "closePnl": r["close_pnl"], "dateTime": r["ts"]} for r in rows]
    return {"items": items, "total": total, "has_more": skip + count < total}


def minute_curve(account_id: str, user_id: str) -> list[dict]:
    get_account(account_id, user_id)
    st = _load_state(account_id)
    return st["equity_curve"][-5000:]


def logs(account_id: str, user_id: str, level: str | None, count: int = 100) -> list[dict]:
    get_account(account_id, user_id)
    where, args = "account_id=?", [account_id]
    if level:
        where += " AND level=?"
        args.append(level.upper())
    rows = db.query(f"SELECT * FROM sim_logs WHERE {where} ORDER BY id DESC LIMIT ?", tuple(args + [count]))
    return [{"ts": r["ts"], "level": r["level"], "message": r["message"]} for r in rows]


def source(account_id: str, user_id: str) -> dict:
    acc = get_account(account_id, user_id)
    return {"code": _version_code(account_id), "version_id": acc["version_id"],
            "frozen": True, "note": "运行使用冻结版本源码，编辑策略不影响已绑定版本"}


def logs_download(account_id: str, user_id: str, start: str | None, end: str | None) -> str:
    get_account(account_id, user_id)
    where, args = "account_id=?", [account_id]
    if start:
        where += " AND ts >= ?"; args.append(start)
    if end:
        where += " AND ts <= ?"; args.append(end)
    rows = db.query(f"SELECT * FROM sim_logs WHERE {where} ORDER BY id", tuple(args))
    lines = ["ts,level,message"]
    for r in rows:
        msg = r["message"].replace('"', '""')
        lines.append(f"{r['ts']},{r['level']},\"{msg}\"")
    return "\ufeff" + "\n".join(lines) + "\n"


def performance(account_id: str, user_id: str, range_key: str = "all") -> dict:
    acc = get_account(account_id, user_id)
    st = _load_state(account_id)
    daily = st["daily_records"]
    equity = [d["equity"] for d in daily]
    init = acc["init_cash"]
    insufficient = None
    from ..engine import metrics as M
    if len(equity) < 3:
        insufficient = "日度绩效数据不足（依赖交易日结算刷新，至少 3 个交易日）"
    risk = {"total_return": M.total_return(equity, init) if equity else None,
            "annual_return": M.annual_return(equity, init) if equity else None,
            "max_drawdown": M.max_drawdown(equity) if equity else None,
            "sharpe": M.sharpe(equity), "sortino": M.sortino(equity), "calmar": M.calmar(equity, init)}
    # 月度收益
    monthly = {}
    for i in range(1, len(daily)):
        d0, d1 = daily[i - 1], daily[i]
        key = d1["date"][:7]
        monthly.setdefault(key, []).append(d1["equity"] / d0["equity"] - 1)
    monthly_returns = [{"month": k, "return": round(sum(v), 4)} for k, v in sorted(monthly.items())]
    # 标的归因（按成交金额与平仓盈亏）
    attr = db.query("SELECT symbol, SUM(amount) AS amount, SUM(COALESCE(close_pnl,0)) AS pnl, SUM(fee) AS fee"
                    " FROM sim_trades WHERE account_id=? GROUP BY symbol", (account_id,))
    attribution = [{"symbol": a["symbol"], "traded_amount": round(a["amount"], 2),
                    "closed_pnl": round(a["pnl"], 2), "fee": round(a["fee"], 2)} for a in attr]
    # 区间过滤
    curve = st["equity_curve"]
    if range_key != "all" and curve:
        now = dt.date.today()
        if range_key == "today":
            key = now.isoformat()
        elif range_key == "month":
            key = now.isoformat()[:7]
        elif range_key == "year":
            key = str(now.year)
        else:
            key = ""
        curve = [c for c in curve if c["ts"].startswith(key)]
    peaks, dd_series = [], []
    peak = curve[0]["equity"] if curve else 0
    for c in curve:
        peak = max(peak, c["equity"])
        dd_series.append({"ts": c["ts"], "drawdown": round(c["equity"] / peak - 1, 6) if peak else None})
    trade_rows = db.query("SELECT * FROM sim_trades WHERE account_id=?", (account_id,))
    wins = [t for t in trade_rows if (t["close_pnl"] or 0) > 0]
    trade_quality = {"total_trades": len(trade_rows),
                     "win_rate": round(len(wins) / len(trade_rows), 4) if trade_rows else None,
                     "avg_fee": round(sum(t["fee"] for t in trade_rows) / len(trade_rows), 2) if trade_rows else None}
    rejected = db.one("SELECT COUNT(*) AS n FROM sim_orders WHERE account_id=? AND status='rejected'",
                      (account_id,))["n"]
    execution_quality = {"filled": len(trade_rows), "rejected": rejected,
                         "fill_rate": round(len(trade_rows) / (len(trade_rows) + rejected), 4)
                         if (trade_rows or rejected) else None}
    return {"range": range_key, "equity_curve": curve[-500:], "drawdown": dd_series[-500:],
            "risk_adjusted": risk, "trade_quality": trade_quality, "execution_quality": execution_quality,
            "monthly_returns": monthly_returns, "symbol_attribution": attribution,
            "daily_performance": daily[-250:], "insufficient_reason": insufficient}


def daily_report_xlsx(account_id: str, user_id: str) -> bytes:
    import io

    import xlsxwriter
    get_account(account_id, user_id)
    st = _load_state(account_id)
    buf = io.BytesIO()
    wb = xlsxwriter.Workbook(buf, {"in_memory": True})
    ws = wb.add_worksheet("日报")
    daily = st["daily_records"]
    ws.write(0, 0, "日期")
    ws.write(0, 1, "权益")
    for i, d in enumerate(daily, start=1):
        ws.write(i, 0, d["date"])
        ws.write(i, 1, d["equity"])
    note = wb.add_worksheet("说明")
    note.write(0, 0, "尚无日报记录：日度绩效依赖交易日结算数据，运行满一个交易日后生成。"
               if not daily else "数据为合成行情仿真结果（SYNTHETIC-v2），虚拟资金，仅供研究演示。")
    wb.close()
    return buf.getvalue()


def _audit(user_id, action, target, detail):
    db.execute("INSERT INTO audit_log(user_id,action,target,detail,created_at) VALUES(?,?,?,?,?)",
               (user_id, action, target, json.dumps(detail, ensure_ascii=False), now_iso()))
