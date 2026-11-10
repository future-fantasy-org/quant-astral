"""回测引擎：日频驱动、撮合、整手/保证金约束、指标输出。

- 引擎核心（BacktestEngine）在本模块内，可独立单测。
- 用户代码通过 subprocess（user_runner.py）隔离执行：超时与异常 → failed。
- 信号当日生成 → 次日收盘价 + 滑点撮合；股票 100 股整手；期货乘数/保证金检查。
- 拒单（整手不足/资金不足/保证金不足/持仓不足）以 reason 记录到成交流。
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
import traceback
from pathlib import Path
from typing import Any, Callable

from app.engine.metrics import compute_metrics
from app.services import market_data

LOT_SIZE = 100


class CancelledError(Exception):
    pass


# ---------------------------------------------------------------------------
# 账户与撮合
# ---------------------------------------------------------------------------


class Position:
    def __init__(self, symbol: str, side: str, qty: int, avg_price: float, multiplier: float = 1.0):
        self.symbol = symbol
        self.side = side  # long | short（股票恒为 long）
        self.qty = qty
        self.avg_price = avg_price
        self.multiplier = multiplier

    def unrealized(self, price: float) -> float:
        sign = 1.0 if self.side == "long" else -1.0
        return sign * (price - self.avg_price) * self.qty * self.multiplier


class Order:
    def __init__(self, ts: str, symbol: str, side: str, qty: int, offset: str = "open"):
        self.ts = ts
        self.symbol = symbol
        self.side = side  # buy | sell
        self.qty = qty
        self.offset = offset  # open | close（股票 close 等价卖出）
        self.reason = ""


class BacktestEngine:
    """单市场（stock/futures）日频回测。策略通过 ctx 下单。"""

    def __init__(
        self,
        params: dict[str, Any],
        market: str,
        data: dict[str, list[dict[str, Any]]],
        benchmark: list[dict[str, Any]] | None = None,
    ):
        self.params = params
        self.market = market
        self.data = data
        self.benchmark = benchmark or []
        self.days = market_data.trading_days(
            str(params.get("period_start", "20230101")),
            str(params.get("period_end", "20231231")),
        )
        self.init_balance = float(params.get("init_balance", 1_000_000))
        self.commission_rate = float(params.get("commission_rate", 1.0))
        self.slippage = float(params.get("slippage", 0.0))
        self.cash = self.init_balance
        self.positions: dict[str, Position] = {}
        self.pending: list[Order] = []
        self.trades: list[dict[str, Any]] = []
        self.equity_curve: list[dict[str, Any]] = []
        self.log_lines: list[str] = []
        self._fill_keys: set[tuple] = set()
        self._used_margin = 0.0
        self.realized: dict[str, float] = {}
        self.fees: dict[str, float] = {}

    # -- 日频驱动 ---------------------------------------------------------

    def run(self, day_callback: Callable[["BacktestContext", str], None], cancel_check: Callable[[], bool] | None = None) -> None:
        for i, day in enumerate(self.days):
            if cancel_check is not None and cancel_check():
                raise CancelledError("运行已取消")
            self._fill_pending(day)
            # 策略信号：基于当日收盘后状态，次 日成交
            ctx = BacktestContext(self, day, i)
            day_callback(ctx, day)
            self._mark_equity(day)
            if i % 20 == 0 and cancel_check is not None:
                cancel_check()
        self._close_out(self.days[-1] if self.days else "")

    def _bar(self, day: str, symbol: str) -> dict[str, Any] | None:
        bars = self.data.get(symbol)
        if not bars:
            return None
        lo, hi = 0, len(bars) - 1
        # bars 按时间有序；二分找 <= day 的最后一根
        idx = None
        while lo <= hi:
            mid = (lo + hi) // 2
            if bars[mid]["ts"] <= day:
                idx = mid
                lo = mid + 1
            else:
                hi = mid - 1
        return bars[idx] if idx is not None else None

    def _price(self, day: str, symbol: str) -> float | None:
        bar = self._bar(day, symbol)
        return float(bar["close"]) if bar else None

    def _fill_pending(self, day: str) -> None:
        still_pending: list[Order] = []
        for order in self.pending:
            price = self._price(day, order.symbol)
            if price is None:
                still_pending.append(order)
                continue
            filled_price = price * (1 + self.slippage if order.side == "buy" else 1 - self.slippage)
            key = (order.ts, order.symbol, order.side, order.offset)
            if key in self._fill_keys:
                continue  # 同 bar 防重复成交
            self._fill_keys.add(key)
            self._execute(order, round(filled_price, 2), day)
        self.pending = still_pending

    def _execute(self, order: Order, price: float, day: str) -> None:
        bar = self._bar(day, order.symbol) or {}
        if self.market == "futures":
            self._execute_futures(order, price, day, bar)
        else:
            self._execute_stock(order, price, day)

    def _record(self, order: Order, price: float, qty: int, fee: float, day: str, reason: str) -> None:
        self.trades.append(
            {
                "ts": day,
                "symbol": order.symbol,
                "side": order.side,
                "offset": order.offset,
                "price": price if qty > 0 else 0.0,
                "qty": qty,
                "fee": round(fee, 2),
                "reason": reason,
            }
        )
        if reason:
            self.log_lines.append(
                f"{day} 拒单 {order.symbol} {order.side} x{order.qty} offset={order.offset}: {reason}"
            )
        else:
            self.log_lines.append(
                f"{day} 成交 {order.symbol} {order.side} x{qty} @{price} offset={order.offset} fee={fee:.2f}"
            )

    def _execute_stock(self, order: Order, price: float, day: str) -> None:
        pos = self.positions.get(order.symbol)
        if order.side == "buy":
            qty = int(order.qty) // LOT_SIZE * LOT_SIZE  # 整手约束：向下取整手
            if qty <= 0:
                self._record(order, price, 0, 0.0, day, "lot_size")
                return
            fee = qty * price * self.commission_rate
            cost = qty * price + fee
            if cost > self.cash:
                self._record(order, price, 0, 0.0, day, "insufficient_cash")
                return
            self.cash -= cost
            self.fees[order.symbol] = self.fees.get(order.symbol, 0.0) + fee
            if pos is None:
                self.positions[order.symbol] = Position(order.symbol, "long", qty, price)
            else:
                total = pos.qty + qty
                pos.avg_price = (pos.avg_price * pos.qty + qty * price) / total
                pos.qty = total
            self._record(order, price, qty, fee, day, "")
        else:
            if pos is None or pos.qty <= 0:
                self._record(order, price, 0, 0.0, day, "insufficient_position")
                return
            qty = min(int(order.qty), pos.qty)
            fee = qty * price * self.commission_rate
            self.cash += qty * price - fee
            self.fees[order.symbol] = self.fees.get(order.symbol, 0.0) + fee
            realized = (price - pos.avg_price) * qty
            self.realized[order.symbol] = self.realized.get(order.symbol, 0.0) + realized
            pos.qty -= qty
            if pos.qty == 0:
                del self.positions[order.symbol]
            self._record(order, price, qty, fee, day, "")

    def _execute_futures(self, order: Order, price: float, day: str, bar: dict[str, Any]) -> None:
        multiplier = float(bar.get("multiplier", 10.0))
        margin_rate = float(bar.get("margin_rate", 0.12))
        qty = int(order.qty)
        pos = self.positions.get(order.symbol)
        if order.offset == "close":
            if pos is None or pos.qty <= 0:
                self._record(order, price, 0, 0.0, day, "insufficient_position")
                return
            qty = min(qty, pos.qty)
            fee = price * multiplier * qty * self.commission_rate
            pnl = (price - pos.avg_price) * multiplier * qty * (1 if pos.side == "long" else -1)
            margin_release = pos.avg_price * multiplier * qty * margin_rate
            self.cash += margin_release + pnl - fee
            self._used_margin -= margin_release
            self.realized[order.symbol] = self.realized.get(order.symbol, 0.0) + pnl
            self.fees[order.symbol] = self.fees.get(order.symbol, 0.0) + fee
            pos.qty -= qty
            if pos.qty == 0:
                del self.positions[order.symbol]
            self._record(order, price, qty, fee, day, "")
            return
        # 开仓（open）
        if pos is not None and pos.qty > 0 and pos.side == ("short" if order.side == "buy" else "long"):
            self._record(order, price, 0, 0.0, day, "conflicting_position")
            return
        margin_required = price * multiplier * qty * margin_rate
        equity = self._equity_snapshot()
        free = equity - self._used_margin
        if margin_required > free:
            self._record(order, price, 0, 0.0, day, "insufficient_margin")
            return
        fee = price * multiplier * qty * self.commission_rate
        side = "long" if order.side == "buy" else "short"
        self.cash -= margin_required + fee
        self._used_margin += margin_required
        self.fees[order.symbol] = self.fees.get(order.symbol, 0.0) + fee
        if pos is None or pos.qty == 0:
            self.positions[order.symbol] = Position(order.symbol, side, qty, price, multiplier)
        else:
            total = pos.qty + qty
            pos.avg_price = (pos.avg_price * pos.qty + qty * price) / total
            pos.qty = total
        self._record(order, price, qty, fee, day, "")

    def _equity_snapshot(self) -> float:
        eq = self.cash
        for pos in self.positions.values():
            day = self.days[-1] if self.days else ""
            price = self._price(self._current_day or day, pos.symbol)
            if price is not None:
                if self.market == "futures":
                    eq += pos.unrealized(price)
                else:
                    eq += pos.qty * price
        return eq

    _current_day: str | None = None

    def _mark_equity(self, day: str) -> None:
        self._current_day = day
        eq = self.cash
        for pos in self.positions.values():
            price = self._price(day, pos.symbol)
            if price is None:
                continue
            if self.market == "futures":
                eq += pos.unrealized(price)
            else:
                eq += pos.qty * price
        self.equity_curve.append({"ts": day, "equity": round(eq, 2)})

    def _close_out(self, day: str) -> None:
        # 结束日按市值/未实现计权益即可，不强制平仓。
        if not self.equity_curve or (self.days and self.equity_curve[-1]["ts"] != day):
            self._mark_equity(day)

    # -- 结果 -------------------------------------------------------------

    def result(self) -> dict[str, Any]:
        benchmark_curve = self.benchmark
        metrics = compute_metrics(self.equity_curve, benchmark_curve, len(self.trades))
        account_summary = {
            "init_balance": self.init_balance,
            "final_equity": self.equity_curve[-1]["equity"] if self.equity_curve else None,
            "total_fee": round(sum(self.fees.values()), 2),
            "trade_count": len(self.trades),
            "period_start": self.params.get("period_start"),
            "period_end": self.params.get("period_end"),
            "market": self.market,
            "days": len(self.days),
        }
        return {
            "equity": self.equity_curve,
            "trades": self.trades,
            "account_summary": account_summary,
            "symbol_performance": self._symbol_performance(),
            "log": "\n".join(self.log_lines),
            "metrics": metrics,
            "benchmark": [{"ts": b["ts"], "close": b["close"]} for b in benchmark_curve],
        }

    def _symbol_performance(self) -> list[dict[str, Any]]:
        out = []
        symbols = set(self.realized) | set(self.fees) | set(self.positions)
        for sym in sorted(symbols):
            pos = self.positions.get(sym)
            day = self.days[-1] if self.days else ""
            price = self._price(day, sym) if pos else None
            unrealized = pos.unrealized(price) if pos and price is not None else 0.0
            realized = self.realized.get(sym, 0.0)
            fee = self.fees.get(sym, 0.0)
            out.append(
                {
                    "symbol": sym,
                    "direction": pos.side if pos else "flat",
                    "realized": round(realized, 2),
                    "unrealized": round(unrealized, 2),
                    "fee": round(fee, 2),
                    "net": round(realized + unrealized - fee, 2),
                }
            )
        return out


# ---------------------------------------------------------------------------
# 用户代码上下文（ctx）
# ---------------------------------------------------------------------------


class BacktestContext:
    def __init__(self, engine: BacktestEngine, day: str, index: int):
        self._engine = engine
        self.date = day
        self.index = index
        self.cash = engine.cash
        self.symbols = list(engine.data.keys())
        self._submitted: list[Order] = []

    # 行情访问
    def bars(self, symbol: str, count: int = 30) -> list[dict[str, Any]]:
        """截至当日（含）的最近 count 根日 K。"""
        all_bars = self._engine.data.get(symbol, [])
        return [b for b in all_bars if b["ts"] <= self.date][-count:]

    def close(self, symbol: str) -> float | None:
        bar = self._engine._bar(self.date, symbol)
        return float(bar["close"]) if bar else None

    @property
    def positions(self) -> dict[str, Position]:
        return self._engine.positions

    # 下单（信号，次日收盘 + 滑点成交）
    def buy(self, symbol: str, qty: float, offset: str = "open") -> None:
        self._submit(Order(self.date, symbol, "buy", int(qty), offset))

    def sell(self, symbol: str, qty: float, offset: str = "close") -> None:
        self._submit(Order(self.date, symbol, "sell", int(qty), offset))

    def short(self, symbol: str, qty: float) -> None:
        self._submit(Order(self.date, symbol, "sell", int(qty), "open"))

    def cover(self, symbol: str, qty: float) -> None:
        self._submit(Order(self.date, symbol, "buy", int(qty), "close"))

    def _submit(self, order: Order) -> None:
        self._submitted.append(order)
        self._engine.pending.append(order)

    def log(self, message: str) -> None:
        self._engine.log_lines.append(f"{self.date} {message}")


# ---------------------------------------------------------------------------
# 用户代码驱动（runner 内调用）
# ---------------------------------------------------------------------------


def drive_user_code(engine: BacktestEngine, user_module: dict[str, Any]) -> None:
    """按约定驱动用户代码：run(ctx) 或 STRATEGY_PARAMS + select(ctx)。"""

    def on_day(ctx: BacktestContext, day: str) -> None:
        run_fn = user_module.get("run")
        if callable(run_fn):
            run_fn(ctx)
            return
        select = user_module.get("select")
        if callable(select):
            select(ctx)
            return
        raise ValueError("策略代码需定义 run(ctx) 或 select(ctx)")

    engine.run(on_day)


def load_user_module(code: str) -> dict[str, Any]:
    module: dict[str, Any] = {"__name__": "user_strategy"}
    exec(compile(code, "<strategy>", "exec"), module)  # noqa: S102 - 沙箱子进程内执行
    return module


# ---------------------------------------------------------------------------
# 子进程隔离执行
# ---------------------------------------------------------------------------


def build_run_data(params: dict[str, Any], market: str) -> tuple[dict[str, list], list[dict[str, Any]]]:
    start = str(params.get("period_start", "20230101"))
    end = str(params.get("period_end", "20231231"))
    if not market_data.trading_days(start, end):
        # 数据不足：区间内无交易日，禁止生成误导性的成功指标（§11 数据不足）
        raise ValueError(
            f"insufficient_data: 回测区间 {start}~{end} 无可用行情（请检查 period_start/period_end）"
        )
    symbols = params.get("symbols")
    if not symbols:
        symbols = market_data.stock_pool(None, "futures" if market == "futures" else "stock")
        if market == "futures":
            symbols = list(market_data.FUTURES_SYMBOLS.keys())
    unknown = [
        s for s in symbols
        if not market_data.known_symbol(market, s)
    ]
    if unknown:
        raise ValueError(
            f"insufficient_data: 无行情数据 symbol={','.join(unknown)}（不在数据覆盖范围内）"
        )
    data = {sym: market_data.get_klines(market, sym, "1d", start, end) for sym in symbols}
    benchmark_symbol = params.get("standard_symbol") or "000001.SH"
    benchmark = market_data.get_klines("stock", benchmark_symbol, "1d", start, end)
    if not benchmark:
        raise ValueError(f"insufficient_data: 基准 {benchmark_symbol} 在 {start}~{end} 无行情")
    return data, benchmark


def execute_backtest(
    code: str,
    params: dict[str, Any],
    market: str,
    timeout: float = 60.0,
    progress_cb: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """子进程隔离执行用户策略代码；失败/超时抛异常，由调用方落 failed。

    取消请求通过 cancel_requested 状态表达；运行中的取消以状态查询收敛。
    """
    data, benchmark = build_run_data(params, market)
    payload = json.dumps(
        {"code": code, "params": params, "market": market, "data": data, "benchmark": benchmark},
        ensure_ascii=False,
    )
    api_root = str(Path(__file__).resolve().parents[2])
    from app.engine.sandbox_limits import BACKTEST_CPU_SECONDS, make_preexec_fn

    proc = subprocess.run(  # noqa: S603
        [sys.executable, "-m", "app.engine.user_runner"],
        input=payload,
        capture_output=True,
        text=True,
        timeout=timeout,
        cwd=api_root,
        preexec_fn=make_preexec_fn(BACKTEST_CPU_SECONDS),
    )
    if proc.returncode != 0:
        err = proc.stderr.strip().splitlines()[-1] if proc.stderr.strip() else "unknown error"
        raise RuntimeError(f"策略代码执行失败: {err}")
    lines = [ln for ln in proc.stdout.strip().splitlines() if ln.strip()]
    if not lines:
        raise RuntimeError("策略执行无输出")
    result = json.loads(lines[-1])
    if result.get("error") or result.get("ok") is False:
        raise RuntimeError(f"策略代码执行失败: {result.get('error', 'unknown')}")
    if isinstance(result.get("result"), dict):
        result = result["result"]

    return result


def execute_backtest_safe(
    code: str, params: dict[str, Any], market: str, timeout: float = 60.0
) -> dict[str, Any]:
    """返回 {ok, result/error}，供 runner 与测试复用。"""
    try:
        module = load_user_module(code)
        data, benchmark = build_run_data(params, market)
        engine = BacktestEngine(params, market, data, benchmark)
        drive_user_code(engine, module)
        return {"ok": True, "result": engine.result()}
    except Exception as exc:  # 用户代码异常 → failed，不是零收益成功
        tb = traceback.format_exc().strip().splitlines()
        return {"ok": False, "error": tb[-1] if tb else str(exc)}


def isfinite(x: Any) -> bool:
    return isinstance(x, (int, float)) and math.isfinite(float(x))
