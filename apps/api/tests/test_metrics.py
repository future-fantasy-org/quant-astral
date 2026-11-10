"""指标口径单元测试：手算期望值作为独立真源。"""
import math

import pytest

from app.engine.metrics import compute_metrics


def curve(*equities):
    return [{"ts": f"2024-01-{i + 1:02d}", "equity": e} for i, e in enumerate(equities)]


def test_known_series_hand_computed():
    # equity: 100 -> 110 -> 99；r = [0.10, -0.10]
    m = compute_metrics(curve(100, 110, 99), trade_count=3)
    assert m["total_return"] == pytest.approx(-0.01)
    # annual = 0.99^(252/2) - 1
    assert m["annual_return"] == pytest.approx(0.99 ** 126 - 1)
    # 回撤：峰值 110，谷 99 → rate 0.1，绝对 11.0（正数口径）
    assert m["max_drawdown_rate"] == pytest.approx(0.10)
    assert m["max_drawdown"] == pytest.approx(11.0)
    # sharpe：mean=0，std=sqrt((0.01+0.01)/1)=sqrt(0.02) → 0
    assert m["sharpe"] == pytest.approx(0.0)
    # sortino：mean(r)=0 → 0（分母非零）
    assert m["sortino"] == pytest.approx(0.0)
    # calmar：annual / 0.10
    assert m["calmar"] == pytest.approx((0.99 ** 126 - 1) / 0.10)
    assert m["trade_count"] == 3
    assert m["final_equity"] == 99


def test_flat_curve_drawdown_zero_and_sharpe_none():
    m = compute_metrics(curve(100, 100, 100, 100))
    assert m["max_drawdown"] == 0.0
    assert m["max_drawdown_rate"] == 0.0
    # std=0 → sharpe 不可得（None），不是 0
    assert m["sharpe"] is None
    assert m["total_return"] == pytest.approx(0.0)
    # calmar 分母为 0 → None
    assert m["calmar"] is None


def test_insufficient_sample_returns_none_not_zero():
    m = compute_metrics(curve(100))
    for key in (
        "total_return",
        "annual_return",
        "max_drawdown",
        "max_drawdown_rate",
        "sharpe",
        "sortino",
        "calmar",
        "benchmark_return",
    ):
        assert m[key] is None, key
    assert m["final_equity"] == 100
    m0 = compute_metrics([])
    assert m0["final_equity"] is None


def test_positive_series_sharpe_hand_computed():
    # r = [0.05, 0.05]；mean=0.05，std(ddof=1)=0 → None
    m = compute_metrics(curve(100, 105, 110.25))
    assert m["sharpe"] is None
    # r = [0.05, -0.05] → std = sqrt((0.005+0.005)/1)=sqrt(0.01)=0.1
    m2 = compute_metrics(curve(100, 105, 99.75))
    expected = (0.0 / 0.1) * math.sqrt(252)
    assert m2["sharpe"] == pytest.approx(expected)


def test_benchmark_return():
    bench = [{"ts": "d1", "close": 3000}, {"ts": "d2", "close": 3300}]
    m = compute_metrics(curve(100, 100, 100), benchmark_curve=bench)
    assert m["benchmark_return"] == pytest.approx(0.10)
