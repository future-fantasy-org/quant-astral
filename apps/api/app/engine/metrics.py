# 回测/分析指标口径（契约 §3）：年化 252 交易日、无风险利率 0；样本不足返回 None


def _returns_from_equity(equity: list[float]) -> list[float]:
    return [(equity[i] / equity[i - 1] - 1) for i in range(1, len(equity)) if equity[i - 1] > 0]


def mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def std(xs, ddof: int = 1):
    xs = [x for x in xs if x is not None]
    if len(xs) <= ddof:
        return None
    m = sum(xs) / len(xs)
    return (sum((x - m) ** 2 for x in xs) / (len(xs) - ddof)) ** 0.5


def total_return(equity: list[float], init_cash: float) -> float | None:
    if len(equity) < 1 or init_cash <= 0:
        return None
    return equity[-1] / init_cash - 1


def annual_return(equity: list[float], init_cash: float, periods: int = 252) -> float | None:
    n = len(equity) - 1  # 期数（收益点数）
    if n < 1 or init_cash <= 0:
        return None
    total = equity[-1] / init_cash
    if total <= 0:
        return -1.0
    return total ** (periods / max(n, 1)) - 1


def max_drawdown(equity: list[float]) -> float | None:
    if len(equity) < 2:
        return None
    peak, mdd = equity[0], 0.0
    for e in equity:
        peak = max(peak, e)
        if peak > 0:
            mdd = min(mdd, e / peak - 1)
    return mdd  # 负数（或 0）


def sharpe(equity: list[float], periods: int = 252, rf: float = 0.0) -> float | None:
    rets = _returns_from_equity(equity)
    if len(rets) < 3:
        return None
    m = mean(rets)
    s = std(rets)
    if s is None or s == 0:
        return None
    return (m - rf / periods) / s * (periods ** 0.5)


def sortino(equity: list[float], periods: int = 252) -> float | None:
    rets = _returns_from_equity(equity)
    if len(rets) < 3:
        return None
    m = mean(rets)
    downside = [r for r in rets if r < 0]
    if not downside:
        return None
    dd = (sum(r * r for r in downside) / len(downside)) ** 0.5
    if dd == 0:
        return None
    return m / dd * (periods ** 0.5)


def calmar(equity: list[float], init_cash: float) -> float | None:
    ar = annual_return(equity, init_cash)
    mdd = max_drawdown(equity)
    if ar is None or mdd is None or mdd >= 0:
        return None
    return ar / abs(mdd)


def win_rate(pnls: list[float]) -> float | None:
    closed = [p for p in pnls if p is not None]
    if not closed:
        return None
    wins = sum(1 for p in closed if p > 0)
    return wins / len(closed)


def compute_metrics(equity: list[float], init_cash: float, benchmark_equity: list[float] | None,
                    trade_count: int, closed_pnls: list[float]) -> dict:
    """统一指标：样本不足字段为 None。"""
    return {
        "total_return": total_return(equity, init_cash),
        "annual_return": annual_return(equity, init_cash),
        "max_drawdown": max_drawdown(equity),
        "sharpe": sharpe(equity),
        "sortino": sortino(equity),
        "calmar": calmar(equity, init_cash),
        "trade_count": trade_count,
        "benchmark_return": total_return(benchmark_equity, benchmark_equity[0]) if benchmark_equity and len(benchmark_equity) >= 1 else None,
        "win_rate": win_rate(closed_pnls),
    }
