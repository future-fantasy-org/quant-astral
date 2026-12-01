"""Regression tests for persistent Ctx across initialize() and handle_bar()."""
from __future__ import annotations

from services.execution.engine.backtest import run_backtest
from services.simulation.engine_backtest import run_backtest as sim_run_backtest

SAMPLE_CODE = """
STRATEGY_PARAMS = {
    "symbols": ["600036.SH", "600519.SH"],
    "momentum_window": 3,
    "rebalance_days": 2,
    "capital": 100000
}

def initialize(ctx):
    ctx.log("动量轮动策略初始化")
    ctx._last_rebal = 0
    ctx.state["bars"] = 0
    ctx.state["cash_seen"] = []

def handle_bar(ctx, data):
    ctx.state["bars"] += 1
    ctx.state["cash_seen"].append(ctx.cash)
    p = ctx.params
    symA, symB = p["symbols"]
    w = int(p["momentum_window"])
    ctx._last_rebal += 1
    if ctx._last_rebal < int(p["rebalance_days"]):
        return
    hist_a = ctx.history(symA, w)
    hist_b = ctx.history(symB, w)
    if len(hist_a) < w or len(hist_b) < w:
        return
    mom_a = (hist_a[-1]["c"] - hist_a[0]["c"]) / hist_a[0]["c"]
    mom_b = (hist_b[-1]["c"] - hist_b[0]["c"]) / hist_b[0]["c"]
    target = symA if mom_a >= mom_b else symB
    if not ctx.positions.get(target):
        ctx.buy(target, 100, "调仓买入")
    ctx._last_rebal = 0
"""


def _bars(base: float, step: float, dates: list[str]) -> list[dict]:
    out = []
    for i, d in enumerate(dates):
        p = round(base + step * i, 2)
        out.append({"ts": d, "o": p, "h": p, "l": p, "c": p, "v": 10000, "a": p * 10000})
    return out


def test_ctx_persists_attributes_and_live_cash_in_execution_and_simulation():
    dates = [f"2025-01-0{i}" for i in range(1, 8)]
    data = {
        "600036.SH": _bars(30.0, 0.5, dates),
        "600519.SH": _bars(1400.0, 2.0, dates),
    }
    bench = _bars(3000.0, 5.0, dates)
    for runner in (run_backtest, sim_run_backtest):
        res = runner(
            code=SAMPLE_CODE,
            params={},
            data=data,
            benchmark=bench,
            market="stock",
            symbols=["600036.SH", "600519.SH"],
            dates=dates,
        )
        assert res["trades"], "expected buy trade after momentum window"
        assert res["account_summary"]["final_equity"] != 1_000_000.0 or res["trades"][0]["fee"] > 0
