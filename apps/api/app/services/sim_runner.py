"""仿真运行器：加载冻结版本代码，按合成行情 bar 推进模拟撮合并持久化账户数据。

- 复用回测引擎的策略约定：run(ctx) / select(ctx)，ctx 提供 buy/sell/short/cover/close/bars/log。
- 股票：100 股整手、T+1（可卖=昨仓）；期货：乘数/保证金率/开平、动态保证金按最新价。
- 一笔委托可多笔成交（每 bar 最多成交剩余量的一半，至少 1 手/股）；(order_id, bar) 防重复成交。
- 每交易日写权益点与 SimDailySettlement；stop 先阻止新委托再等线程退出，持仓保留不平仓。
- execution_mode="inline" 供测试同步推进固定 bar 数（确定性）。
"""
from __future__ import annotations

import threading
import time
import traceback
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.engine.backtest import load_user_module
from app.models import (
    SimDailySettlementModel,
    SimEquityPointModel,
    SimLogModel,
    SimOrderModel,
    SimPositionModel,
    SimTradeModel,
    utcnow,
)
from app.services import market_data

# 测试可切换 inline 同步推进；inline 下启动即推进 INLINE_BARS 根 bar。
execution_mode = "thread"

# 交易侧故障注入（测试「绑定正常但交易侧不可用→状态未知」）。
fault_mode = False

INLINE_BARS = 8
SIM_PERIOD_START = "20250101"
SIM_PERIOD_END = "20250401"
STOCK_LOT = 100
COMMISSION_RATE = 0.0003
SLIPPAGE = 0.001
BAR_INTERVAL_SECONDS = 0.05

_lock = threading.Lock()
_runners: dict[int, "SimRunner"] = {}


def reset_registry() -> None:
    with _lock:
        for r in list(_runners.values()):
            r.stop_event.set()
        _runners.clear()


def get_runner(account_id: int) -> SimRunner | None:
    with _lock:
        return _runners.get(account_id)


def list_runners() -> list[int]:
    with _lock:
        return list(_runners.keys())


# ---------------------------------------------------------------------------
# 内存账户状态（撮合在内存完成，逐步持久化）
# ---------------------------------------------------------------------------


class _Pos:
    def __init__(self, symbol: str, side: str, multiplier: float, margin_rate: float):
        self.symbol = symbol
        self.side = side  # long | short（股票恒 long）
        self.volume = 0
        self.yd = 0
        self.td = 0
        self.frozen = 0
        self.cost = 0.0
        self.last = 0.0
        self.multiplier = multiplier
        self.margin_rate = margin_rate

    def unrealized(self) -> float:
        sign = 1.0 if self.side == "long" else -1.0
        return sign * (self.last - self.cost) * self.volume * self.multiplier


class SimContext:
    """策略代码可见的上下文（沿用回测引擎约定）。"""

    def __init__(self, runner: "SimRunner", day: str, index: int):
        self._runner = runner
        self.date = day
        self.index = index
        self.cash = runner.cash
        self.symbols = list(runner.data.keys())

    def bars(self, symbol: str, count: int = 30) -> list[dict[str, Any]]:
        bars = self._runner.data.get(symbol, [])
        return [b for b in bars if b["ts"] <= self.date][-count:]

    def close(self, symbol: str) -> float | None:
        bar = self._runner.bar_at(symbol, self.date)
        return float(bar["close"]) if bar else None

    @property
    def positions(self) -> dict[str, _Pos]:
        return {s: p for s, p in self._runner.positions.items() if p.volume > 0}

    def buy(self, symbol: str, qty: float, offset: str = "open") -> None:
        self._runner.submit(self.date, symbol, "buy", int(qty), offset)

    def sell(self, symbol: str, qty: float, offset: str = "close") -> None:
        self._runner.submit(self.date, symbol, "sell", int(qty), offset)

    def short(self, symbol: str, qty: float) -> None:
        self._runner.submit(self.date, symbol, "sell", int(qty), "open")

    def cover(self, symbol: str, qty: float) -> None:
        self._runner.submit(self.date, symbol, "buy", int(qty), "close")

    def log(self, message: str) -> None:
        self._runner.log("info", f"{self.date} {message}")


# ---------------------------------------------------------------------------
# 运行器
# ---------------------------------------------------------------------------


class SimRunner:
    def __init__(self, account_id: int, user_id: int, market: str, code: str, init_cash: float):
        self.account_id = account_id
        self.user_id = user_id
        self.market = market
        self.code = code
        self.init_cash = init_cash
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None
        self.crashed = False
        self.error: str | None = None
        self.run_id = uuid.uuid4().hex

        self.symbols = market_data.stock_pool(None, market)
        self.data = {
            sym: market_data.get_klines(market, sym, "1d", SIM_PERIOD_START, SIM_PERIOD_END)
            for sym in self.symbols
        }
        self.days = market_data.trading_days(SIM_PERIOD_START, SIM_PERIOD_END)
        self.cash = init_cash
        self.used_margin = 0.0
        self.positions: dict[str, _Pos] = {}
        self.pending: list[dict[str, Any]] = []  # 策略委托（bar 内信号）
        self.orders: dict[int, dict[str, Any]] = {}  # order_id -> 行
        self.day_commission = 0.0
        self.day_realized = 0.0
        self._fill_keys: set[tuple[int, str]] = set()
        self._prev_equity = init_cash
        self._prev_day = ""
        self._bar_index = 0
        self.module: dict[str, Any] = {}

    # -- 行情 ------------------------------------------------------------

    def bar_at(self, symbol: str, day: str) -> dict[str, Any] | None:
        bars = self.data.get(symbol, [])
        found = None
        for b in bars:
            if b["ts"] <= day:
                found = b
            else:
                break
        return found

    # -- 日志 / 权益 -------------------------------------------------------

    def log(self, level: str, text: str) -> None:
        session = self._session()
        try:
            session.add(SimLogModel(account_id=self.account_id, user_id=self.user_id,
                                    level=level, text=str(text)[:2000]))
            session.commit()
        finally:
            session.close()

    def equity(self) -> float:
        eq = self.cash
        for p in self.positions.values():
            if p.volume <= 0:
                continue
            if self.market == "futures":
                eq += p.unrealized()
            else:
                eq += p.volume * p.last
        if self.market == "futures":
            eq += self.used_margin  # 保证金从 cash 划出，权益需加回
        return eq

    def market_value(self) -> float:
        if self.market == "futures":
            return 0.0
        return sum(p.volume * p.last for p in self.positions.values() if p.volume > 0)

    # -- 委托与撮合 --------------------------------------------------------

    def submit(self, day: str, symbol: str, direction: str, qty: int, offset: str) -> None:
        if self.stop_event.is_set():
            self.log("warn", f"{day} 已停止，忽略新委托 {symbol} {direction} x{qty}")
            return
        if qty <= 0:
            return
        session = self._session()
        try:
            o = SimOrderModel(account_id=self.account_id, user_id=self.user_id, symbol=symbol,
                              direction=direction, offset=offset, quantity=qty,
                              filled_quantity=0, status="pending", price=0.0)
            session.add(o)
            session.commit()
            row = {"order_id": o.id, "symbol": symbol, "direction": direction,
                   "offset": offset, "remaining": qty}
            self.orders[o.id] = row
            self.pending.append(row)
        finally:
            session.close()

    def _new_order_row(self, day, symbol, direction, offset, qty, price, status, reason=""):
        session = self._session()
        try:
            o = SimOrderModel(account_id=self.account_id, user_id=self.user_id, symbol=symbol,
                              direction=direction, offset=offset, quantity=qty,
                              filled_quantity=0, status=status, price=price, reason=reason)
            session.add(o)
            session.commit()
        finally:
            session.close()

    def _mark_prices(self, day: str) -> None:
        for p in self.positions.values():
            bar = self.bar_at(p.symbol, day)
            if bar:
                p.last = float(bar["close"])

    def _rollover_day(self, day: str) -> None:
        """新交易日：今仓转昨仓（股票 T+1 生效）。"""
        if self._prev_day and self._prev_day != day:
            for p in self.positions.values():
                p.yd += p.td
                p.td = 0
        self._prev_day = day

    def _fill_pending(self, day: str) -> None:
        still: list[dict[str, Any]] = []
        for row in self.pending:
            if self.stop_event.is_set():
                # 停止后未成交委托撤销，阻止新成交
                self._set_order_status(row["order_id"], "cancelled")
                continue
            key = (row["order_id"], day)
            if key in self._fill_keys:
                still.append(row)
                continue
            self._fill_keys.add(key)
            filled = self._fill_one(row, day)
            if row["remaining"] > 0 and filled > 0:
                still.append(row)
            elif row["remaining"] > 0:
                # 无可成交量（资金/持仓/保证金不足）→ 拒单
                self._set_order_status(row["order_id"], "rejected", reason="rejected")
                self.log("warn", f"{day} 委托 {row['order_id']} 被拒绝：无可成交量")
        self.pending = [r for r in still if not self.stop_event.is_set()]
        for r in self.pending:
            if self.stop_event.is_set():
                self._set_order_status(r["order_id"], "cancelled")

    def _fill_chunk(self, row: dict[str, Any]) -> int:
        """每 bar 成交量：剩余量的一半（至少 1），使一笔委托可多笔成交。

        股票买入受整手约束：不足以一手时按全部剩余量一次成交（收尾）。
        """
        rem = row["remaining"]
        chunk = max(1, rem // 2)
        if self.market == "stock" and row["direction"] == "buy":
            if chunk < STOCK_LOT:
                chunk = rem
        return chunk

    def _fill_one(self, row: dict[str, Any], day: str) -> int:
        bar = self.bar_at(row["symbol"], day)
        if bar is None:
            return 0
        price = float(bar["close"])
        mult = float(bar.get("multiplier", 1.0))
        mrate = float(bar.get("margin_rate", 0.0))
        chunk = self._fill_chunk(row)
        filled_price = round(price * (1 + SLIPPAGE if row["direction"] == "buy" else 1 - SLIPPAGE), 2)
        fee = 0.0
        qty_done = 0
        close_pnl = 0.0
        equity = self.equity()
        if self.market == "stock":
            qty_done, fee, close_pnl, reject = self._fill_stock(row, chunk, filled_price)
            if reject:
                return 0
        else:
            qty_done, fee, close_pnl, reject = self._fill_futures(row, chunk, filled_price, mult,
                                                                  mrate, equity)
            if reject:
                return 0
        amount = round(filled_price * qty_done * (mult if self.market == "futures" else 1.0), 2)
        self._record_trade(row, filled_price, qty_done, amount, fee, close_pnl, day, mult)
        row["remaining"] -= qty_done
        self.day_commission += fee
        self._sync_fills(row)
        if row["remaining"] <= 0:
            self._set_order_status(row["order_id"], "filled", price=filled_price)
        else:
            self._set_order_status(row["order_id"], "pending", price=filled_price)
        self.log("info",
                 f"{day} 成交 {row['symbol']} {row['direction']} x{qty_done} @{filled_price} "
                 f"offset={row['offset']} fee={fee:.2f}")
        return qty_done

    # -- 股票撮合 ----------------------------------------------------------

    def _fill_stock(self, row, chunk, price):
        pos = self.positions.get(row["symbol"])
        reject = False
        qty_done = 0
        fee = 0.0
        close_pnl = 0.0
        if row["direction"] == "buy":
            qty = chunk // STOCK_LOT * STOCK_LOT
            if qty <= 0:
                reject = True
                self.log("warn", f"买入 {row['symbol']} 不足一手(100 股)")
            else:
                fee = round(qty * price * COMMISSION_RATE, 2)
                cost = qty * price + fee
                if cost > self.cash:
                    reject = True
                    self.log("warn", f"买入 {row['symbol']} 可用资金不足")
                else:
                    self.cash -= cost
                    if pos is None:
                        pos = _Pos(row["symbol"], "long", 1.0, 0.0)
                        self.positions[row["symbol"]] = pos
                    pos.cost = (pos.cost * pos.volume + price * qty) / (pos.volume + qty)
                    pos.volume += qty
                    pos.td += qty
                    qty_done = qty
        else:
            if pos is None or pos.yd <= 0:
                reject = True
                self.log("warn", f"卖出 {row['symbol']} 无可卖持仓（T+1）")
            else:
                qty_done = min(chunk, pos.yd)
                fee = round(qty_done * price * COMMISSION_RATE, 2)
                self.cash += qty_done * price - fee
                close_pnl = round((price - pos.cost) * qty_done, 2)
                pos.yd -= qty_done
                pos.volume -= qty_done
                pos.frozen = min(pos.frozen, pos.volume)
                if pos.volume == 0:
                    self.positions.pop(row["symbol"], None)
        return qty_done, fee, close_pnl, reject

    # -- 期货撮合 ----------------------------------------------------------

    def _fill_futures(self, row, chunk, price, mult, mrate, equity):
        pos = self.positions.get(row["symbol"])
        reject = False
        qty_done = 0
        fee = 0.0
        close_pnl = 0.0
        fee_unit = price * mult * COMMISSION_RATE
        if row["offset"] == "close":
            if pos is None or pos.volume <= 0:
                reject = True
                self.log("warn", f"平仓 {row['symbol']} 无可平持仓")
            else:
                qty_done = min(chunk, pos.volume)
                fee = round(fee_unit * qty_done, 2)
                sign = 1.0 if pos.side == "long" else -1.0
                close_pnl = round(sign * (price - pos.cost) * mult * qty_done, 2)
                margin_release = pos.cost * mult * qty_done * mrate
                self.cash += margin_release + close_pnl - fee
                self.used_margin -= margin_release
                pos.volume -= qty_done
                if pos.volume == 0:
                    self.positions.pop(row["symbol"], None)
                else:
                    pos.frozen = min(pos.frozen, pos.volume)
        else:
            side = "long" if row["direction"] == "buy" else "short"
            if pos is not None and pos.volume > 0 and pos.side != side:
                reject = True
                self.log("warn", f"开仓 {row['symbol']} 与现有持仓方向冲突")
            else:
                margin_required = price * mult * chunk * mrate
                if margin_required > equity - self.used_margin:
                    reject = True
                    self.log("warn", f"开仓 {row['symbol']} 保证金不足")
                else:
                    fee = round(fee_unit * chunk, 2)
                    self.cash -= margin_required + fee
                    self.used_margin += margin_required
                    if pos is None or pos.volume == 0:
                        pos = _Pos(row["symbol"], side, mult, mrate)
                        self.positions[row["symbol"]] = pos
                    pos.cost = (pos.cost * pos.volume + price * chunk) / (pos.volume + chunk)
                    pos.volume += chunk
                    pos.td += chunk
                    qty_done = chunk
        return qty_done, fee, close_pnl, reject

    # -- 持久化 ------------------------------------------------------------

    def _session(self) -> Session:
        from app.db import get_session

        return get_session()

    def _record_trade(self, row, price, qty, amount, fee, close_pnl, day, mult):
        session = self._session()
        try:
            session.add(SimTradeModel(
                account_id=self.account_id, user_id=self.user_id, order_id=row["order_id"],
                symbol=row["symbol"], direction=row["direction"], offset=row["offset"],
                price=price, quantity=qty, amount=amount, fee=fee, close_pnl=close_pnl,
                ts=utcnow(), trade_day=day))
            session.commit()
        finally:
            session.close()

    def _set_order_status(self, order_id: int, status: str, price: float | None = None,
                          reason: str | None = None) -> None:
        session = self._session()
        try:
            o = session.get(SimOrderModel, order_id)
            if o is None:
                return
            o.status = status
            if price is not None:
                o.price = price
            if reason:
                o.reason = reason
            session.commit()
        finally:
            session.close()

    def _sync_fills(self, row) -> None:
        """把内存中的累计成交量同步回订单行。"""
        session = self._session()
        try:
            o = session.get(SimOrderModel, row["order_id"])
            if o is not None:
                o.filled_quantity = o.quantity - row["remaining"]
                session.commit()
        finally:
            session.close()

    def _sync_positions(self) -> None:
        session = self._session()
        try:
            existing = {
                p.symbol: p
                for p in session.scalars(
                    select(SimPositionModel).where(SimPositionModel.account_id == self.account_id)
                ).all()
            }
            for sym, p in self.positions.items():
                if p.volume <= 0:
                    continue
                row = existing.get(sym)
                if row is None:
                    row = SimPositionModel(account_id=self.account_id, user_id=self.user_id,
                                           symbol=sym)
                    session.add(row)
                row.side = p.side
                row.volume = p.volume
                row.yd_position = p.yd
                row.td_position = p.td
                row.frozen_position = p.frozen
                row.cost_price = round(p.cost, 4)
                row.last_price = p.last
                row.multiplier = p.multiplier
                row.margin_rate = p.margin_rate
            session.commit()
        finally:
            session.close()

    def _record_day(self, day: str) -> None:
        """交易日权益点 + 日结算。"""
        eq = round(self.equity(), 2)
        pnl = round(eq - self._prev_equity, 2)
        daily_return = (eq / self._prev_equity - 1.0) if self._prev_equity else None
        session = self._session()
        try:
            for hm in ("0930", "1030", "1400", "1500"):
                session.add(SimEquityPointModel(
                    account_id=self.account_id, user_id=self.user_id, granularity="minute",
                    trade_day=day, point_time=f"{day}{hm}", equity=eq, pnl=pnl))
            session.add(SimEquityPointModel(
                account_id=self.account_id, user_id=self.user_id, granularity="day",
                trade_day=day, point_time=day, equity=eq, pnl=pnl))
            session.add(SimDailySettlementModel(
                account_id=self.account_id, user_id=self.user_id, trade_date=day, equity=eq,
                net_value=round(eq / self.init_cash, 6), pnl=pnl, daily_return=daily_return,
                total_pnl=round(eq - self.init_cash, 2),
                commission=round(self.day_commission, 2),
                market_value=round(self.market_value(), 2)))
            session.commit()
        finally:
            session.close()
        self._prev_equity = eq
        self.day_commission = 0.0

    # -- 驱动 ---------------------------------------------------------------

    def _process_bar(self, day: str) -> None:
        self._rollover_day(day)
        self._fill_pending(day)
        self._mark_prices(day)
        self._sync_positions()
        ctx = SimContext(self, day, self._bar_index)
        self._call_user(ctx)
        self._record_day(day)
        self._bar_index += 1

    def _call_user(self, ctx: SimContext) -> None:
        run_fn = self.module.get("run")
        if callable(run_fn):
            run_fn(ctx)
            return
        select_fn = self.module.get("select")
        if callable(select_fn):
            select_fn(ctx)
            return
        raise ValueError("策略代码需定义 run(ctx) 或 select(ctx)")

    def bootstrap(self) -> None:
        """加载冻结版本代码；失败抛异常由调用方置 failed。"""
        self.module = load_user_module(self.code)

    def loop(self) -> None:
        """后台线程主体：逐 bar 推进直到数据尽或 stop。"""
        announced = False
        while self._bar_index < len(self.days) and not self.stop_event.is_set():
            day = self.days[self._bar_index]
            try:
                self._process_bar(day)
            except Exception:
                self.crashed = True
                self.error = traceback.format_exc().strip().splitlines()[-1]
                self._mark_account("failed", self.error)
                self.log("error", f"运行器异常：{self.error}")
                with _lock:
                    _runners.pop(self.account_id, None)
                return
            if not announced:
                self._mark_account("running", None)
                announced = True
            if execution_mode == "inline":
                if self._bar_index >= INLINE_BARS:
                    break
            else:
                time.sleep(BAR_INTERVAL_SECONDS)
        if not self.crashed:
            self._mark_account("running", None)

    def _mark_account(self, status: str, error: str | None) -> None:
        session = self._session()
        try:
            from app.models import SimulationAccountModel

            acct = session.get(SimulationAccountModel, self.account_id)
            if acct is not None:
                acct.status = status
                acct.error = error
                acct.run_id = self.run_id
                session.commit()
        finally:
            session.close()


# ---------------------------------------------------------------------------
# 控制入口（状态机由路由层校验）
# ---------------------------------------------------------------------------


def start(account_id: int, user_id: int, market: str, code: str, init_cash: float) -> SimRunner:
    """创建并注册运行器；inline 模式同步推进，thread 模式起后台线程。"""
    runner = SimRunner(account_id, user_id, market, code, init_cash)
    runner.bootstrap()  # 代码加载失败 → 异常上抛，账户置 failed
    with _lock:
        existing = _runners.get(account_id)
        if existing is not None and not existing.stop_event.is_set():
            return existing  # 已有运行器：不建第二个
        _runners[account_id] = runner
    if execution_mode == "inline":
        runner.loop()
    else:
        runner.thread = threading.Thread(target=runner.loop, daemon=True)
        runner.thread.start()
    return runner


def stop(runner: SimRunner) -> None:
    """停止：先阻止新委托（撤销未成交委托），再等线程退出；持仓保留不平仓。"""
    runner.stop_event.set()
    if runner.thread is not None and runner.thread.is_alive():
        runner.thread.join(timeout=5.0)
    session = runner._session()
    try:
        pending = session.scalars(
            select(SimOrderModel).where(SimOrderModel.account_id == runner.account_id,
                                        SimOrderModel.status == "pending")
        ).all()
        for o in pending:
            o.status = "cancelled"
        session.commit()
    finally:
        session.close()
    with _lock:
        _runners.pop(runner.account_id, None)
