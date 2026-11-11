# 日频回测引擎（在 runner 子进程内运行，接收 JSON 任务）
# 撮合规则（契约 §3）：次日开盘价 ± 滑点；股票 100 股整手、T+1、费率万 2.5×倍率最低 5 元；
# 期货保证金 12%×保证金倍数、乘数按品种。
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from app.core.synthetic_market import INSTRUMENT_MAP  # noqa: E402
from . import metrics as M  # noqa: E402


class BarData:
    """data.bars(symbol, n)：截至当日（含）最近 n 根日线，含预热区间。"""

    def __init__(self, history: dict, dates: list, idx: int):
        self._h = history
        self._dates = dates
        self._idx = idx

    def bars(self, symbol: str, n: int = 1) -> list[dict]:
        series = self._h.get(symbol) or []
        upto = [b for b in series if b["ts"] <= self._dates[self._idx]]
        return upto[-max(n, 0):] if n else upto

    def date(self) -> str:
        return self._dates[self._idx]

    @property
    def symbols(self):
        return list(self._h.keys())


class Position:
    def __init__(self, symbol, qty=0, avg_cost=0.0, direction="long"):
        self.symbol, self.qty, self.avg_cost = symbol, qty, avg_cost
        self.td_qty = 0          # 今仓（T+1 不可卖）
        self.direction = direction
        self.realized_pnl = 0.0
        self.unrealized_pnl = 0.0
        self.fee = 0.0


class Context:
    """策略执行上下文：ctx.buy/sell/positions/params/cash/log；期货 open/close long/short。"""

    def __init__(self, params: dict, cash: float, market: str):
        self.params = params
        self.cash = cash
        self.market = market
        self.positions: dict[str, Position] = {}
        self.logs: list[str] = []
        self.orders: list[dict] = []
        self.is_futures = market == "futures"
        # 引擎内部
        self._margin_used = 0.0
        self._total_fee = 0.0
        self._closed_pnls: list[float] = []

    # ---- 股票/ETF ----
    def buy(self, symbol, qty, reason=""):
        if qty and qty > 0:
            self.orders.append({"symbol": symbol, "side": "buy", "offset": "open", "qty": int(qty), "reason": reason})

    def sell(self, symbol, qty, reason=""):
        if qty and qty > 0:
            self.orders.append({"symbol": symbol, "side": "sell", "offset": "close", "qty": int(qty), "reason": reason})

    # ---- 期货 ----
    def open_long(self, contract, lots, reason=""):
        self._fut(contract, "buy", "open", lots, reason)

    def open_short(self, contract, lots, reason=""):
        self._fut(contract, "sell", "open", lots, reason)

    def close_long(self, contract, lots, reason=""):
        self._fut(contract, "sell", "close", lots, reason)

    def close_short(self, contract, lots, reason=""):
        self._fut(contract, "buy", "close", lots, reason)

    def _fut(self, sym, side, offset, lots, reason):
        if self.is_futures and lots and lots > 0:
            self.orders.append({"symbol": sym, "side": side, "offset": offset, "qty": int(lots), "reason": reason})

    def log(self, msg):
        self.logs.append(str(msg))


def _multiplier(sym):
    return INSTRUMENT_MAP.get(sym, {}).get("contract_multiplier", 1)


def _exec_user_code(code: str, ctx: Context) -> dict:
    """AST 白名单校验后 exec，返回模块命名空间。"""
    safe_builtins = {"min": min, "max": max, "sum": sum, "len": len, "abs": abs, "round": round,
                     "range": range, "sorted": sorted, "list": list, "dict": dict, "tuple": tuple,
                     "int": int, "float": float, "str": str, "bool": bool, "enumerate": enumerate,
                     "zip": zip, "map": map, "isinstance": isinstance, "print": lambda *a, **k: None, "__build_class__": __build_class__, "__name__": "usercode"}
    import math
    import statistics
    g = {"__builtins__": safe_builtins, "math": math, "statistics": statistics}
    ns = {}
    exec(compile(code, "<strategy>", "exec"), g, ns)  # noqa: S102（提交前已过 AST 白名单校验）
    return ns


def run_backtest(job: dict, on_progress=None) -> dict:
    params = job["params"]
    dates = job["dates"]
    history = job["history"]
    benchmark = job.get("benchmark") or []
    market = job.get("market", "stock")
    is_futures = market == "futures"
    init_cash = float(params.get("init_balance", 1_000_000))
    commission_rate = float(params.get("commission_rate", 1.0))
    slippage = float(params.get("slippage", 0.0))
    margin_mult = float(params.get("margin_multiplier", 1.0))

    ctx = Context(job.get("strategy_params") or {}, init_cash, market)
    ns = _exec_user_code(job["code"], ctx)
    trades: list[dict] = []
    equity_curve: list[dict] = []
    pending: list[dict] = []

    def bar_of(sym, d):
        for b in reversed(history.get(sym) or []):
            if b["ts"] == d:
                return b
        return None

    def mark_to_market(d, i):
        equity = ctx.cash
        for sym, pos in ctx.positions.items():
            bar = bar_of(sym, d)
            px = bar["c"] if bar else pos.avg_cost
            if is_futures:
                m = _multiplier(sym)
                if pos.direction == "long":
                    pos.unrealized_pnl = (px - pos.avg_cost) * m * pos.qty
                else:
                    pos.unrealized_pnl = (pos.avg_cost - px) * m * pos.qty
                equity += pos.unrealized_pnl
            else:
                pos.unrealized_pnl = (px - pos.avg_cost) * pos.qty
                equity += pos.qty * px
        bench_c = benchmark[i]["c"] if i < len(benchmark) else None
        return equity, bench_c

    if on_progress:
        on_progress("loading_data", 5, "行情加载完成")
    if "initialize" in ns:
        ns["initialize"](ctx)

    total = len(dates)
    for i, d in enumerate(dates):
        # 1) 开盘撮合昨日订单（次日开盘价 ± 滑点）
        for o in pending:
            bar = bar_of(o["symbol"], d)
            if not bar:
                continue
            px = bar["o"] * (1 + slippage) if o["side"] == "buy" else bar["o"] * (1 - slippage)
            pos = ctx.positions.get(o["symbol"])
            if not is_futures:
                if o["side"] == "buy":
                    qty = (o["qty"] // 100) * 100  # 整手
                    if qty <= 0:
                        continue
                    amount = px * qty
                    fee = max(amount * 0.00025 * commission_rate, 5.0)
                    if amount + fee > ctx.cash:  # 现金不足则缩量
                        qty = int(ctx.cash / (px * 1.001) / 100) * 100
                        if qty <= 0:
                            continue
                        amount, fee = px * qty, max(px * qty * 0.00025 * commission_rate, 5.0)
                    ctx.cash -= amount + fee
                    ctx._total_fee += fee
                    if pos:
                        pos.avg_cost = (pos.avg_cost * pos.qty + amount) / (pos.qty + qty)
                        pos.qty += qty
                    else:
                        ctx.positions[o["symbol"]] = Position(o["symbol"], qty, px)
                    pos = ctx.positions[o["symbol"]]
                    pos.td_qty += qty
                    pos.fee += fee
                    trades.append({"ts": d, "symbol": o["symbol"], "side": "buy", "offset": "open",
                                   "price": round(px, 2), "qty": qty, "fee": round(fee, 2), "reason": o["reason"]})
                elif pos:  # 卖出：T+1 昨仓可卖
                    qty = min(o["qty"], pos.qty - pos.td_qty)
                    if qty <= 0:
                        continue
                    amount = px * qty
                    fee = max(amount * 0.00025 * commission_rate, 5.0)
                    pnl = (px - pos.avg_cost) * qty - fee
                    pos.realized_pnl += pnl
                    ctx._closed_pnls.append(pnl)
                    pos.qty -= qty
                    pos.td_qty = max(pos.td_qty - qty, 0)
                    ctx.cash += amount - fee
                    ctx._total_fee += fee
                    pos.fee += fee
                    trades.append({"ts": d, "symbol": o["symbol"], "side": "sell", "offset": "close",
                                   "price": round(px, 2), "qty": qty, "fee": round(fee, 2), "reason": o["reason"]})
                    if pos.qty == 0:
                        del ctx.positions[o["symbol"]]
            else:
                # 期货
                m = _multiplier(o["symbol"])
                amount = px * m * o["qty"]
                if o["offset"] == "open":
                    direction = "long" if o["side"] == "buy" else "short"
                    if pos and pos.direction != direction:
                        continue  # 不支持双向锁仓
                    margin = amount * 0.12 * margin_mult
                    fee = amount * 0.00025 * commission_rate
                    if margin + fee > ctx.cash:  # 可用资金（含已释放保证金之外）不足
                        continue
                    ctx.cash -= margin + fee
                    ctx._margin_used += margin
                    ctx._total_fee += fee
                    if pos:
                        pos.avg_cost = (pos.avg_cost * pos.qty + amount) / (pos.qty + o["qty"])
                        pos.qty += o["qty"]
                    else:
                        ctx.positions[o["symbol"]] = Position(o["symbol"], o["qty"], px, direction)
                    ctx.positions[o["symbol"]].fee += fee
                    trades.append({"ts": d, "symbol": o["symbol"], "side": o["side"], "offset": "open",
                                   "price": round(px, 2), "qty": o["qty"], "fee": round(fee, 2), "reason": o["reason"]})
                elif pos:
                    qty = min(o["qty"], pos.qty)
                    if qty <= 0:
                        continue
                    close_amount = px * m * qty
                    fee = close_amount * 0.00025 * commission_rate
                    if pos.direction == "long":
                        pnl = (px - pos.avg_cost) * m * qty
                    else:
                        pnl = (pos.avg_cost - px) * m * qty
                    released = pos.avg_cost * m * qty * 0.12 * margin_mult
                    ctx.cash += released + pnl - fee
                    ctx._margin_used -= released
                    pos.qty -= qty
                    pos.realized_pnl += pnl - fee
                    ctx._closed_pnls.append(pnl - fee)
                    ctx._total_fee += fee
                    pos.fee += fee
                    trades.append({"ts": d, "symbol": o["symbol"], "side": o["side"], "offset": "close",
                                   "price": round(px, 2), "qty": qty, "fee": round(fee, 2), "reason": o["reason"]})
                    if pos.qty == 0:
                        del ctx.positions[o["symbol"]]
        pending = []
        # 2) 执行策略 handle_bar
        try:
            ns["handle_bar"](ctx, BarData(history, dates, i))
        except Exception as e:
            ctx.logs.append(f"策略异常: {type(e).__name__}: {e}")
            raise
        pending, ctx.orders = ctx.orders, []
        # 3) 日终结算：今仓转昨仓（T+1 次日可卖）
        for pos in ctx.positions.values():
            pos.td_qty = 0
        # 4) 净值
        equity, bench_c = mark_to_market(d, i)
        equity_curve.append({"ts": d, "equity": round(equity, 2), "benchmark": bench_c,
                             "return_pct": round(equity / init_cash - 1, 6) if init_cash else None})
        if on_progress and total and i % max(1, total // 10) == 0:
            on_progress("running", 10 + int(80 * (i + 1) / total), f"回测进度 {i + 1}/{total}")

    if on_progress:
        on_progress("calculating", 92, "计算指标")
    equity = [p["equity"] for p in equity_curve]
    bench = [p["benchmark"] for p in equity_curve if p["benchmark"] is not None]
    m = M.compute_metrics(equity, init_cash, bench, len(trades), ctx._closed_pnls)
    if on_progress:
        on_progress("archiving", 97, "归档结果")

    symbol_perf = [{"symbol": p.symbol, "direction": p.direction,
                    "realized_pnl": round(p.realized_pnl, 2), "unrealized_pnl": round(p.unrealized_pnl, 2),
                    "fee": round(p.fee, 2), "net_pnl": round(p.realized_pnl + p.unrealized_pnl - p.fee, 2)}
                   for p in ctx.positions.values()]
    logs = [{"ts": equity_curve[i]["ts"] if i < len(equity_curve) else "", "level": "info", "message": msg}
            for i, msg in enumerate(ctx.logs)]
    return {
        "metrics": m,
        "equity": equity_curve,
        "trades": trades,
        "account_summary": {"init_cash": init_cash,
                            "final_equity": round(equity[-1], 2) if equity else init_cash,
                            "total_fee": round(ctx._total_fee, 2),
                            "total_pnl": round(equity[-1] - init_cash, 2) if equity else 0.0},
        "symbol_performance": symbol_perf,
        "log": logs,
    }
