"""Pure backtest engine. Runs validated strategy code bar-by-bar with a restricted namespace.

Usable both in-process and from the subprocess runner. No DB / network access.
"""
from __future__ import annotations

import math
import statistics
from typing import Any, Optional

BENCHMARK = "SH000001"


class Ctx:
    """Trading context handed to user strategy code."""

    def __init__(self, engine: "BacktestEngine"):
        self._engine = engine
        self.state: dict = {}

    @property
    def params(self) -> dict:
        return self._engine.strategy_params

    @property
    def cash(self) -> float:
        return self._engine.cash

    # --- info helpers -------------------------------------------------
    @property
    def date(self) -> str:
        return self._engine.current_ts

    @property
    def positions(self) -> dict:
        return {s: dict(p) for s, p in self._engine.positions.items()}

    def history(self, symbol: str, n: int = 20) -> list[dict]:
        return self._engine.history(symbol, n)

    def log(self, msg: str) -> None:
        self._engine.logs.append({"ts": self._engine.current_ts, "level": "info", "message": str(msg)})

    # --- orders (executed next bar open) --------------------------------
    def buy(self, symbol: str, qty: int, reason: str = "") -> None:
        self._engine.submit_order("buy", symbol, qty, reason)

    def sell(self, symbol: str, qty: int, reason: str = "") -> None:
        self._engine.submit_order("sell", symbol, qty, reason)

    def open_long(self, contract: str, lots: int, reason: str = "") -> None:
        self._engine.submit_order("buy", contract, lots, reason)

    def close_long(self, contract: str, lots: int, reason: str = "") -> None:
        self._engine.submit_order("sell", contract, lots, reason)

    def open_short(self, contract: str, lots: int, reason: str = "") -> None:
        self._engine.submit_order("short", contract, lots, reason)

    def close_short(self, contract: str, lots: int, reason: str = "") -> None:
        self._engine.submit_order("cover", contract, lots, reason)


class BacktestEngine:
    """Daily-frequency backtest over synthetic bars."""

    def __init__(self, *, market: str, symbols: list[str], bars_by_symbol: dict[str, list[dict]],
                 benchmark_bars: list[dict], strategy_params: dict, init_cash: float = 1_000_000.0,
                 slippage: float = 0.0, commission_rate: float = 1.0, margin_rate: float = 1.0):
        self.market = market
        self.symbols = symbols
        self.bars_by_symbol = bars_by_symbol
        self.benchmark_bars = benchmark_bars
        self.strategy_params = strategy_params
        self.cash = float(init_cash)
        self.init_cash = float(init_cash)
        self.slippage = slippage
        self.commission_rate = commission_rate
        self.margin_base = 0.12
        self.margin_rate = margin_rate
        self.positions: dict[str, dict] = {}     # symbol -> {qty, avg_cost, side, lots}
        self.trades: list[dict] = []
        self.logs: list[dict] = []
        self.pending_orders: list[dict] = []
        self.equity_curve: list[dict] = []
        self.current_ts: str = ""
        self.symbol_stats: dict[str, dict] = {}
        self.ctx = Ctx(self)

    # --- data -----------------------------------------------------------
    def history(self, symbol: str, n: int) -> list[dict]:
        bars = self.bars_by_symbol.get(symbol, [])
        idx = self._bar_index.get(symbol, len(bars))
        return bars[max(0, idx - n):idx]

    def _price(self, symbol: str) -> Optional[float]:
        bars = self.bars_by_symbol.get(symbol, [])
        idx = self._bar_index.get(symbol, len(bars))
        return bars[idx - 1]["c"] if 0 < idx <= len(bars) else None

    # --- orders ----------------------------------------------------------
    def submit_order(self, side: str, symbol: str, qty: int, reason: str) -> None:
        if qty is None or qty <= 0:
            return
        self.pending_orders.append({"side": side, "symbol": symbol, "qty": int(qty), "reason": str(reason or "")})

    def _fee(self, amount: float) -> float:
        if self.market == "futures":
            return max(5.0 * self.commission_rate, amount * 0.00005 * self.commission_rate)
        return max(5.0, amount * 0.00025 * self.commission_rate)

    def _execute_orders(self, exec_bars: dict[str, dict]) -> None:
        for order in self.pending_orders:
            side, symbol, qty = order["side"], order["symbol"], order["qty"]
            bar = exec_bars.get(symbol)
            if bar is None:
                self.logs.append({"ts": self.current_ts, "level": "warn", "message": f"订单跳过：{symbol} 当日无行情"})
                continue
            raw = bar["o"]
            slip = self.slippage
            if side in ("buy", "short"):
                price = raw * (1 + slip)
            else:
                price = raw * (1 - slip)
            amount = price * qty * (self._multiplier(symbol) if self.market == "futures" else 1)
            fee = self._fee(amount)
            if side == "buy":
                if self.market == "futures":
                    margin = amount * self.margin_base * self.margin_rate
                    if margin + fee > self.cash:
                        self.logs.append({"ts": self.current_ts, "level": "warn", "message": f"资金不足，放弃开多 {symbol} {qty} 手"})
                        continue
                    self.cash -= margin + fee
                    pos = self.positions.setdefault(symbol, {"qty": 0, "avg_cost": 0.0, "side": "long"})
                    pos["qty"] += qty
                    pos["avg_cost"] = (pos["avg_cost"] * (pos["qty"] - qty) + price * qty) / pos["qty"]
                    self._record_trade("buy", "open", symbol, price, qty, fee, order["reason"])
                else:
                    qty_lots = (qty // 100) * 100
                    if qty_lots <= 0:
                        self.logs.append({"ts": self.current_ts, "level": "warn", "message": f"股票买入需 100 股整数倍: {symbol}"})
                        continue
                    amount = price * qty_lots
                    fee = self._fee(amount)
                    if amount + fee > self.cash:
                        qty_affordable = int(self.cash // (price * 100)) * 100
                        if qty_affordable <= 0:
                            self.logs.append({"ts": self.current_ts, "level": "warn", "message": f"资金不足，放弃买入 {symbol}"})
                            continue
                        qty_lots = qty_affordable
                        amount = price * qty_lots
                        fee = self._fee(amount)
                    self.cash -= amount + fee
                    pos = self.positions.setdefault(symbol, {"qty": 0, "avg_cost": 0.0, "td_qty": 0, "side": "long"})
                    pos["qty"] += qty_lots
                    pos["td_qty"] += qty_lots
                    pos["avg_cost"] = (pos["avg_cost"] * (pos["qty"] - qty_lots) + price * qty_lots) / pos["qty"]
                    self._record_trade("buy", "open", symbol, price, qty_lots, fee, order["reason"])
            elif side == "sell":
                pos = self.positions.get(symbol)
                if not pos or pos["qty"] <= 0:
                    continue
                sellable = pos["qty"]
                if self.market != "futures":
                    sellable = pos["qty"] - pos.get("td_qty", 0)  # T+1
                sell_qty = min(qty, sellable)
                if sell_qty <= 0:
                    self.logs.append({"ts": self.current_ts, "level": "warn", "message": f"{symbol} 无可卖仓位（T+1）"})
                    continue
                mult = self._multiplier(symbol) if self.market == "futures" else 1
                amount = price * sell_qty * mult
                fee = self._fee(amount)
                realized = (price - pos["avg_cost"]) * sell_qty * mult
                self.cash += amount - (amount * self.margin_base * self.margin_rate if self.market == "futures" else 0) - fee + (0 if self.market == "futures" else 0)
                if self.market == "futures":
                    self.cash += realized
                pos["qty"] -= sell_qty
                if self.market != "futures":
                    pos["td_qty"] = max(0, pos.get("td_qty", 0) - 0)
                if pos["qty"] == 0:
                    self.positions.pop(symbol)
                self._record_trade("sell", "close", symbol, price, sell_qty, fee, order["reason"])
            elif side == "short":
                if self.market != "futures":
                    self.logs.append({"ts": self.current_ts, "level": "warn", "message": "股票市场不支持做空"})
                    continue
                margin = amount * self.margin_base * self.margin_rate
                if margin + fee > self.cash:
                    continue
                self.cash -= margin + fee
                pos = self.positions.setdefault(symbol + "#S", {"qty": 0, "avg_cost": 0.0, "side": "short", "symbol": symbol})
                pos["qty"] += qty
                pos["avg_cost"] = (pos["avg_cost"] * (pos["qty"] - qty) + price * qty) / pos["qty"]
                self._record_trade("short", "open", symbol, price, qty, fee, order["reason"], display_symbol=symbol)
            elif side == "cover":
                pos = self.positions.get(symbol + "#S")
                if not pos:
                    continue
                cover_qty = min(qty, pos["qty"])
                amount = price * cover_qty * self._multiplier(symbol)
                fee = self._fee(amount)
                realized = (pos["avg_cost"] - price) * cover_qty * self._multiplier(symbol)
                self.cash += amount * self.margin_base * self.margin_rate + realized - fee
                pos["qty"] -= cover_qty
                if pos["qty"] == 0:
                    self.positions.pop(symbol + "#S")
                self._record_trade("cover", "close", symbol, price, cover_qty, fee, order["reason"])
        self.pending_orders = []

    # local multiplier table (v3: instruments live in the market service)
    MULTIPLIERS = {"RB": 10, "CU": 5, "IF": 300, "AU": 1000}

    def _multiplier(self, symbol: str) -> int:
        return int(self.MULTIPLIERS.get(symbol, 1))

    def _record_trade(self, side: str, offset: str, symbol: str, price: float, qty: int, fee: float, reason: str, display_symbol: str = None) -> None:
        trade = {"ts": self.current_ts, "symbol": display_symbol or symbol, "side": side if side in ("buy", "sell") else ("buy" if side in ("short",) else "sell"),
                 "offset": offset, "price": round(price, 3), "qty": qty, "fee": round(fee, 2), "reason": reason}
        raw_side = side
        self.trades.append(trade)
        st = self.symbol_stats.setdefault(symbol, {"symbol": symbol, "direction": "long", "realized_pnl": 0.0, "unrealized_pnl": 0.0, "fee": 0.0, "net_pnl": 0.0, "buy_amount": 0.0, "buy_qty": 0, "sell_amount": 0.0, "sell_qty": 0})
        st["fee"] += fee
        mult = self._multiplier(symbol) if self.market == "futures" else 1
        if raw_side in ("buy", "short"):
            st["buy_amount"] += price * qty * mult
            st["buy_qty"] += qty
        else:
            pos_avg = self.positions.get(symbol, self.positions.get(symbol + "#S", {})).get("avg_cost", price)
            pnl_sign = -1 if symbol.endswith("#S") or self.positions.get(symbol + "#S") else 1
            st["sell_amount"] += price * qty * mult
            st["sell_qty"] += qty

    # --- equity -----------------------------------------------------------
    def _market_value(self) -> float:
        total = self.cash
        for key, pos in self.positions.items():
            symbol = pos.get("symbol", key)
            price = self._price_now(symbol) or pos["avg_cost"]
            mult = self._multiplier(symbol) if self.market == "futures" else 1
            total += price * pos["qty"] * mult if pos.get("side", "long") != "short" else pos["avg_cost"] * pos["qty"] * mult
        return total

    def _price_now(self, symbol: str) -> Optional[float]:
        bars = self.bars_by_symbol.get(symbol, [])
        idx = self._bar_index.get(symbol, len(bars))
        return bars[idx - 1]["c"] if 0 < idx <= len(bars) else None

    # --- main loop ----------------------------------------------------------
    _bar_index: dict[str, int]

    def run(self, user_ns: dict, dates: list[str]) -> None:
        self._bar_index = {s: 0 for s in self.bars_by_symbol}
        # warm-up: start bar indexes at 0; handle_bar called once per date after advancing
        initialize = user_ns.get("initialize")
        handle_bar = user_ns.get("handle_bar")
        if initialize:
            initialize(self.ctx)
        bench_map = {b["ts"]: b["c"] for b in self.benchmark_bars}
        bench_first = self.benchmark_bars[0]["c"] if self.benchmark_bars else None
        for d in dates:
            self.current_ts = d
            for s, bars in self.bars_by_symbol.items():
                while self._bar_index[s] < len(bars) and bars[self._bar_index[s]]["ts"] <= d:
                    self._bar_index[s] += 1
            # advance td_qty for T+1
            for pos in self.positions.values():
                pos["td_qty"] = 0
            # execute yesterday's pending orders at today's open
            exec_bars = {}
            for s, bars in self.bars_by_symbol.items():
                idx = self._bar_index[s]
                if 0 < idx <= len(bars) and bars[idx - 1]["ts"] == d:
                    exec_bars[s] = bars[idx - 1]
            self._execute_orders(exec_bars)
            data = _BarData(self)
            if handle_bar:
                handle_bar(self.ctx, data)
            equity = self._market_value()
            bench = bench_map.get(d, self.equity_curve[-1]["benchmark"] if self.equity_curve else bench_first or equity)
            self.equity_curve.append({
                "ts": d, "equity": round(equity, 2),
                "benchmark": round(bench, 2),
                "return_pct": round((equity / self.init_cash - 1) * 100, 4),
            })
            if len(self.equity_curve) % 500 == 0:
                self.logs.append({"ts": d, "level": "info", "message": f"权益 {equity:,.0f}"})


class _BarData(dict):
    def __init__(self, engine: BacktestEngine):
        super().__init__()
        self.ts = engine.current_ts
        for s, bars in engine.bars_by_symbol.items():
            idx = engine._bar_index.get(s, 0)
            if 0 < idx <= len(bars) and bars[idx - 1]["ts"] == engine.current_ts:
                self[s] = bars[idx - 1]

    def close(self, symbol: str) -> Optional[float]:
        b = self.get(symbol)
        return b["c"] if b else None


def compute_metrics(equity_curve: list[dict], trades: list[dict], init_cash: float, market: str) -> Optional[dict]:
    if not equity_curve or len(equity_curve) < 2:
        return None
    eq = [p["equity"] for p in equity_curve]
    bench = [p["benchmark"] for p in equity_curve]
    n = len(eq)
    total_return = eq[-1] / init_cash - 1
    annual_return = (eq[-1] / init_cash) ** (252 / max(n, 1)) - 1
    rets = [(eq[i] / eq[i - 1] - 1) if eq[i - 1] else 0.0 for i in range(1, n)]
    peak = eq[0]
    max_dd = 0.0
    for v in eq:
        peak = max(peak, v)
        max_dd = min(max_dd, v / peak - 1)
    mean_r = statistics.mean(rets) if rets else 0.0
    std_r = statistics.pstdev(rets) if len(rets) > 1 else 0.0
    sharpe = (mean_r / std_r * math.sqrt(252)) if std_r > 1e-12 else None
    downside = [r for r in rets if r < 0]
    dstd = statistics.pstdev(downside) if len(downside) > 1 else 0.0
    sortino = (mean_r / dstd * math.sqrt(252)) if dstd > 1e-12 else None
    calmar = (annual_return / abs(max_dd)) if max_dd < -1e-12 else None
    bench_return = (bench[-1] / bench[0] - 1) if bench and bench[0] else None
    wins = 0
    losses = 0
    by_symbol: dict[str, dict] = {}
    for t in trades:
        st = by_symbol.setdefault(t["symbol"], {"buy_amount": 0.0, "buy_qty": 0, "sell_amount": 0.0, "sell_qty": 0})
        if t["side"] == "buy" and t["offset"] == "open":
            st["buy_amount"] += t["price"] * t["qty"]
            st["buy_qty"] += t["qty"]
        elif t["side"] == "sell" and t["offset"] == "close":
            st["sell_amount"] += t["price"] * t["qty"]
            st["sell_qty"] += t["qty"]
    for st in by_symbol.values():
        if st["sell_qty"] > 0 and st["buy_qty"] > 0:
            pnl = st["sell_amount"] - st["buy_amount"] * (st["sell_qty"] / max(st["buy_qty"], 1))
            if pnl >= 0:
                wins += 1
            else:
                losses += 1
    win_rate = (wins / (wins + losses)) if (wins + losses) > 0 else None
    return {
        "total_return": round(total_return, 6),
        "annual_return": round(annual_return, 6),
        "max_drawdown": round(max_dd, 6),
        "sharpe": round(sharpe, 4) if sharpe is not None else None,
        "sortino": round(sortino, 4) if sortino is not None else None,
        "calmar": round(calmar, 4) if calmar is not None else None,
        "trade_count": len(trades),
        "benchmark_return": round(bench_return, 6) if bench_return is not None else None,
        "win_rate": round(win_rate, 4) if win_rate is not None else None,
    }


SAFE_BUILTINS = {
    "abs": abs, "min": min, "max": max, "sum": sum, "len": len, "range": range,
    "round": round, "sorted": sorted, "list": list, "dict": dict, "set": set,
    "tuple": tuple, "enumerate": enumerate, "zip": zip, "map": map, "filter": filter,
    "float": float, "int": int, "str": str, "bool": bool, "print": lambda *a, **k: None,
    "isinstance": isinstance, "True": True, "False": False, "None": None,
    "any": any, "all": all, "reversed": reversed, "divmod": divmod, "pow": pow,
}


def build_namespace() -> dict:
    import math as _math
    import statistics as _stats
    ns = {"__builtins__": SAFE_BUILTINS, "math": _math, "statistics": _stats}
    return ns


def run_backtest(*, code: str, params: dict, data: dict[str, list[dict]], benchmark: list[dict],
                 market: str, symbols: list[str], dates: list[str]) -> dict:
    """Compile and run one backtest. Returns engine result dict. Raises on user-code error."""
    ns = build_namespace()
    exec(compile(code, "<strategy>", "exec"), ns)  # noqa: S102 - validated by AST whitelist
    sp = dict(ns.get("STRATEGY_PARAMS", {}))
    if params.get("strategy"):
        sp.update(params["strategy"] or {})
    engine = BacktestEngine(
        market=market, symbols=symbols, bars_by_symbol=data, benchmark_bars=benchmark,
        strategy_params=sp, init_cash=float(params.get("backtest", {}).get("init_balance", 1_000_000)),
        slippage=float(params.get("backtest", {}).get("slippage", 0) or 0),
        commission_rate=float(params.get("backtest", {}).get("commission_rate", 1) or 1),
        margin_rate=float(params.get("backtest", {}).get("margin_rate", 1) or 1),
    )
    engine.run(ns, dates)
    metrics = compute_metrics(engine.equity_curve, engine.trades, engine.init_cash, market)
    total_fee = round(sum(t["fee"] for t in engine.trades), 2)
    sym_perf = []
    for st in engine.symbol_stats.values():
        realized = 0.0
        sym_perf.append({
            "symbol": st["symbol"], "direction": st["direction"],
            "realized_pnl": round(st["sell_amount"] - st["buy_amount"] * (st["sell_qty"] / max(st["buy_qty"], 1)) if st["buy_qty"] else 0.0, 2),
            "unrealized_pnl": 0.0,
            "fee": round(st["fee"], 2),
            "net_pnl": round(st["sell_amount"] - st["buy_amount"], 2),
            "buy_qty": st["buy_qty"], "sell_qty": st["sell_qty"],
        })
    return {
        "equity": engine.equity_curve,
        "trades": engine.trades,
        "metrics": metrics,
        "account_summary": {
            "init_cash": engine.init_cash,
            "final_equity": engine.equity_curve[-1]["equity"] if engine.equity_curve else engine.init_cash,
            "total_fee": total_fee,
            "total_pnl": round((engine.equity_curve[-1]["equity"] if engine.equity_curve else engine.init_cash) - engine.init_cash, 2),
        },
        "symbol_performance": sym_perf,
        "log": engine.logs[-500:],
    }
