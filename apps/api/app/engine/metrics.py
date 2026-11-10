"""绩效指标统一口径（独立可测，纯 Python）。

口径约定（系统设计 §8.2）：
- 日收益率 r_i = equity_i / equity_{i-1} - 1；年化系数 252。
- annual_return = (final/initial) ** (252 / (len(equity)-1)) - 1。
- max_drawdown 为正数绝对值口径：绝对金额（max_drawdown）与比例（max_drawdown_rate）。
- sharpe = mean(r) / std(r, ddof=1) * sqrt(252)；sortino 用全样本下行波动。
- calmar = annual_return / max_drawdown_rate。
- 样本不足（收益率样本 < 1）或分母为零 → None（不可得），不返回 0。
"""
from __future__ import annotations

import math
from typing import Any, Sequence

TRADING_DAYS = 252


def _daily_returns(equity: Sequence[float]) -> list[float]:
    out = []
    for i in range(1, len(equity)):
        prev = equity[i - 1]
        if prev == 0:
            continue
        out.append(equity[i] / prev - 1.0)
    return out


def _mean(xs: Sequence[float]) -> float:
    return sum(xs) / len(xs)


def _std(xs: Sequence[float]) -> float | None:
    """样本标准差（ddof=1）；样本 < 2 返回 None。"""
    n = len(xs)
    if n < 2:
        return None
    m = _mean(xs)
    var = sum((x - m) ** 2 for x in xs) / (n - 1)
    return math.sqrt(var)


def compute_metrics(
    equity_curve: Sequence[dict[str, Any]],
    benchmark_curve: Sequence[dict[str, Any]] | None = None,
    trade_count: int = 0,
) -> dict[str, Any]:
    """输入权益曲线 [{ts, equity}]，输出统一口径指标 dict。"""
    equities = [float(p["equity"]) for p in equity_curve]
    result: dict[str, Any] = {
        "total_return": None,
        "annual_return": None,
        "max_drawdown": None,
        "max_drawdown_rate": None,
        "sharpe": None,
        "sortino": None,
        "calmar": None,
        "trade_count": trade_count,
        "benchmark_return": None,
        "final_equity": equities[-1] if equities else None,
    }
    if len(equities) < 2:
        return result
    initial, final = equities[0], equities[-1]
    if initial == 0:
        return result
    result["total_return"] = final / initial - 1.0
    n = len(equities) - 1
    result["annual_return"] = (final / initial) ** (TRADING_DAYS / n) - 1.0

    # 最大回撤（正数绝对值口径）
    peak = equities[0]
    max_dd_rate = 0.0
    max_dd_abs = 0.0
    for e in equities:
        if e > peak:
            peak = e
        dd_rate = 1.0 - e / peak if peak > 0 else 0.0
        if dd_rate > max_dd_rate:
            max_dd_rate = dd_rate
            max_dd_abs = peak - e
    result["max_drawdown"] = max_dd_abs
    result["max_drawdown_rate"] = max_dd_rate

    returns = _daily_returns(equities)
    std = _std(returns)
    mean_r = _mean(returns)
    if std is not None and std > 0:
        result["sharpe"] = mean_r / std * math.sqrt(TRADING_DAYS)
    downside = [min(r, 0.0) for r in returns]
    d_var = sum(d * d for d in downside) / len(downside)
    if d_var > 0:
        result["sortino"] = mean_r / math.sqrt(d_var) * math.sqrt(TRADING_DAYS)

    rate = result["max_drawdown_rate"]
    annual = result["annual_return"]
    if rate and rate > 0 and annual is not None:
        result["calmar"] = annual / rate

    if benchmark_curve and len(benchmark_curve) >= 2:
        b0 = float(benchmark_curve[0]["close"]) if "close" in benchmark_curve[0] else float(benchmark_curve[0]["equity"])
        b1 = float(benchmark_curve[-1]["close"]) if "close" in benchmark_curve[-1] else float(benchmark_curve[-1]["equity"])
        if b0 != 0:
            result["benchmark_return"] = b1 / b0 - 1.0
    return result
