"""因子分析引擎测试：IC/RankIC/ICIR 口径、分组、公式解析、最新因子值。"""
import math

import pytest

from app.engine.factor_analysis import (
    analyze_factor,
    eval_formula,
    execute_factor_safe,
    pearson,
    spearman,
)
from app.services import market_data

PARAMS = {
    "period_start": "20240101",
    "period_end": "20241231",
    "adjustment_cycle": 5,
    "group_number": 5,
    "factor_direction": 1,
    "stock_pool": "沪深300",
}


def test_pearson_spearman_hand_values():
    assert pearson([1, 2, 3], [2, 4, 6]) == pytest.approx(1.0)
    assert pearson([1, 2, 3], [6, 4, 2]) == pytest.approx(-1.0)
    assert pearson([1, 1, 1], [1, 2, 3]) is None  # 分母零
    assert spearman([1, 2, 3], [10, 20, 30]) == pytest.approx(1.0)
    assert spearman([3, 1, 2], [30, 10, 20]) == pytest.approx(1.0)


def test_formula_whitelist_and_reject():
    panel = {"close": {"A": [1.0, 2.0, 3.0], "B": [3.0, 2.0, 1.0]}}
    vals = eval_formula("delta(close, 2)", panel, ["A", "B"])
    assert vals["A"] == pytest.approx(2.0)
    assert vals["B"] == pytest.approx(-2.0)
    with pytest.raises(ValueError):
        eval_formula("__import__('os')", panel, ["A"])
    with pytest.raises(ValueError):
        eval_formula("foo(close, 2)", panel, ["A"])
    ranked = eval_formula("rank(delta(close,2))", panel, ["A", "B"])
    assert max(ranked.values()) == 1.0 and min(ranked.values()) == 0.0
    z = eval_formula("zscore(ts_mean(close,2))", panel, ["A", "B"])
    assert z["A"] > z["B"]


def test_python_factor_analysis_outputs():
    code = (
        "from app.engine.factor_base import Factor\n"
        "class Momentum(Factor):\n"
        "    def compute(self, bars):\n"
        "        out = {}\n"
        "        for sym, series in bars.items():\n"
        "            if len(series) >= 10:\n"
        "                out[sym] = series[-1]['close'] / series[-10]['close'] - 1\n"
        "        return out\n"
    )
    res = execute_factor_safe(code, "python", dict(PARAMS))
    assert res["ok"] is True, res.get("error")
    r = res["result"]
    fd = r["factor_data"]
    assert fd["ic_mean"] is not None
    assert fd["rank_ic_mean"] is not None
    assert fd["icir"] is not None
    assert len(r["ic_series"]) >= 2
    assert all("ts" in p and ("ic" in p) for p in r["ic_series"])
    assert r["ic_distribution"]
    assert r["ic_decay"] and r["ic_decay"][0]["lag"] == 1
    assert "ic_autocorr" in r
    assert len(r["group_return"]) == 5
    assert {g["group"] for g in r["group_return"]} == {1, 2, 3, 4, 5}
    assert r["group_curve"] and "group_1" in r["group_curve"][0]
    assert r["long_short_curve"]
    assert r["last_date_top_factor"]
    assert fd["units"]["ic_mean"].startswith("相关系数")
    # 分组单调性用注入的确定性趋势数据单独验证（见 test_group_monotonic_with_injected_data）


def test_direction_flip_changes_group_order():
    code = (
        "from app.engine.factor_base import Factor\n"
        "class F(Factor):\n"
        "    def compute(self, bars):\n"
        "        return {s: x[-1]['close'] for s, x in bars.items() if len(x) >= 10}\n"
    )
    pos = execute_factor_safe(code, "python", dict(PARAMS, factor_direction=1))["result"]
    neg = execute_factor_safe(code, "python", dict(PARAMS, factor_direction=-1))["result"]
    g1_pos = next(g for g in pos["group_return"] if g["group"] == 1)["cumulative_return"]
    g5_pos = next(g for g in pos["group_return"] if g["group"] == 5)["cumulative_return"]
    g1_neg = next(g for g in neg["group_return"] if g["group"] == 1)["cumulative_return"]
    g5_neg = next(g for g in neg["group_return"] if g["group"] == 5)["cumulative_return"]
    # 方向翻转后第 1 组与最后 1 组对调
    assert g1_pos == pytest.approx(g5_neg, abs=1e-6)
    assert g5_pos == pytest.approx(g1_neg, abs=1e-6)


def test_group_monotonic_with_injected_data():
    """注入确定性趋势数据：动量因子（近 5 日收益）高组累计收益应严格更高。"""
    import datetime as dt

    days = []
    d = dt.date(2024, 1, 1)
    while len(days) < 60:
        if d.weekday() < 5:
            days.append(d.strftime("%Y%m%d"))
        d += dt.timedelta(days=1)
    data = {}
    growth = {"A": 0.01, "B": 0.0, "C": -0.01, "D": 0.005, "E": -0.005, "F": 0.002}
    for sym, g in growth.items():
        price = 10.0
        bars = []
        for day in days:
            price *= 1 + g
            bars.append({"ts": day, "open": price, "high": price, "low": price, "close": round(price, 4),
                         "volume": 1000, "amount": 1000 * price})
        data[sym] = bars
    code = (
        "from app.engine.factor_base import Factor\n"
        "class Momentum(Factor):\n"
        "    def compute(self, bars):\n"
        "        return {s: y[-1]['close']/y[-6]['close'] - 1 for s, y in bars.items() if len(y) >= 6}\n"
    )
    r = analyze_factor(code, "python", dict(PARAMS, group_number=3), data=data)
    rets = {g["group"]: g["cumulative_return"] for g in r["group_return"]}
    assert rets[1] > rets[2] > rets[3]
    top = r["last_date_top_factor"][0]["symbol"]
    assert top == "A"


def test_formula_factor_analysis_and_insufficient_sample():
    res = execute_factor_safe("rank(delta(close,5))", "formula", dict(PARAMS))
    assert res["ok"] is True, res.get("error")
    assert res["result"]["last_date_top_factor"]
    short = execute_factor_safe(
        "rank(delta(close,5))", "formula", dict(PARAMS, period_start="20240101", period_end="20240110")
    )
    assert short["ok"] is False
    assert "样本不足" in short["error"]


def test_deterministic_across_runs():
    code = (
        "from app.engine.factor_base import Factor\n"
        "class F(Factor):\n"
        "    def compute(self, bars):\n"
        "        return {s: sum(x['close'] for x in y[:5]) for s, y in bars.items()}\n"
    )
    a = execute_factor_safe(code, "python", dict(PARAMS))["result"]
    b = execute_factor_safe(code, "python", dict(PARAMS))["result"]
    assert a["factor_data"]["ic_mean"] == b["factor_data"]["ic_mean"]
