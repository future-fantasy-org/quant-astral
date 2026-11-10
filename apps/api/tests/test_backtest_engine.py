"""回测引擎单元测试：撮合、整手、费用、保证金、防重复成交、子进程执行。"""
import pytest

from app.engine.backtest import (
    BacktestEngine,
    BacktestContext,
    execute_backtest_safe,
)
from app.services import market_data

PARAMS = {
    "init_balance": 1_000_000,
    "frequency": "1d",
    "commission_rate": 0.001,
    "slippage": 0.0,
    "period_start": "20240101",
    "period_end": "20240331",
    "standard_symbol": "000001.SH",
}


def make_engine(market="stock", params=None, symbols=None):
    params = params or dict(PARAMS)
    syms = symbols or ["600000.SH"]
    data = {s: market_data.get_klines(market, s, "1d", params["period_start"], params["period_end"]) for s in syms}
    return BacktestEngine(params, market, data)


def test_stock_lot_size_floor():
    """83 股不足一手 → 拒单 lot_size；183 股 → 向下取整手成交 100。"""
    eng = make_engine()
    eng.run(lambda ctx, day: ctx.buy("600000.SH", 83) if day == eng.days[0] else None)
    rejected = [t for t in eng.trades if t["reason"]]
    assert rejected and rejected[0]["reason"] == "lot_size"

    eng2 = make_engine()
    eng2.run(lambda ctx, day: ctx.buy("600000.SH", 183) if day == eng2.days[0] else None)
    fills = [t for t in eng2.trades if t["reason"] == ""]
    assert fills and fills[0]["qty"] == 100


def test_stock_commission_fee():
    eng = make_engine()
    eng.run(lambda ctx, day: ctx.buy("600000.SH", 200) if day == eng.days[0] else None)
    fill = next(t for t in eng.trades if t["reason"] == "")
    expected_fee = round(fill["qty"] * fill["price"] * 0.001, 2)
    assert fill["fee"] == pytest.approx(expected_fee)


def test_buy_more_than_cash_rejected():
    params = dict(PARAMS, init_balance=10000, commission_rate=0.0)
    eng = make_engine(params=params)
    eng.run(lambda ctx, day: ctx.buy("600000.SH", 10_000) if day == eng.days[0] else None)
    rejected = [t for t in eng.trades if t["reason"]]
    assert rejected and rejected[0]["reason"] == "insufficient_cash"


def test_sell_without_position_rejected():
    eng = make_engine()
    eng.run(lambda ctx, day: ctx.sell("600000.SH", 100) if day == eng.days[0] else None)
    rejected = [t for t in eng.trades if t["reason"]]
    assert rejected and rejected[0]["reason"] == "insufficient_position"


def test_same_bar_no_duplicate_fill():
    """同一 (ts,symbol,side,offset) 信号只成交一次。"""
    eng = make_engine()

    def on_day(ctx: BacktestContext, day: str):
        if day == eng.days[0]:
            ctx.buy("600000.SH", 100)
            ctx.buy("600000.SH", 100)  # 重复信号

    eng.run(on_day)
    fills = [t for t in eng.trades if t["reason"] == "" and t["side"] == "buy"]
    assert len(fills) == 1


def test_signal_fills_next_day_close():
    eng = make_engine()
    day0 = eng.days[0]
    day1 = eng.days[1]
    eng.run(lambda ctx, day: ctx.buy("600000.SH", 100) if day == day0 else None)
    fills = [t for t in eng.trades if t["reason"] == ""]
    assert fills[0]["ts"] == day1
    bar1 = next(b for b in eng.data["600000.SH"] if b["ts"] == day1)
    assert fills[0]["price"] == pytest.approx(bar1["close"])


def test_futures_margin_insufficient_rejected():
    params = dict(PARAMS, init_balance=50_000)
    eng = make_engine(market="futures", params=params, symbols=["IF2412"])
    eng.run(lambda ctx, day: ctx.buy("IF2412", 10) if day == eng.days[0] else None)
    rejected = [t for t in eng.trades if t["reason"]]
    assert rejected and rejected[0]["reason"] == "insufficient_margin"


def test_futures_open_close_pnl_and_margin():
    params = dict(PARAMS)
    eng = make_engine(market="futures", params=params, symbols=["IF2412"])

    def on_day(ctx: BacktestContext, day: str):
        if ctx.index == 0:
            ctx.buy("IF2412", 1)
        elif ctx.index == 2:
            ctx.sell("IF2412", 1, offset="close")

    eng.run(on_day)
    fills = [t for t in eng.trades if t["reason"] == ""]
    opens = [t for t in fills if t["offset"] == "open"]
    closes = [t for t in fills if t["offset"] == "close"]
    assert len(opens) == 1 and len(closes) == 1
    mult = 300.0
    pnl = (closes[0]["price"] - opens[0]["price"]) * mult
    sym = next(s for s in eng._symbol_performance() if s["symbol"] == "IF2412")
    assert sym["realized"] == pytest.approx(pnl, abs=1.0)


def test_metrics_in_result_and_failure_not_zero_success():
    res = execute_backtest_safe(
        "def run(ctx):\n    if ctx.index == 0:\n        ctx.buy(ctx.symbols[0], 100)\n",
        dict(PARAMS),
        "stock",
    )
    assert res["ok"] is True
    assert res["result"]["metrics"]["total_return"] is not None
    assert res["result"]["account_summary"]["init_balance"] == 1_000_000

    bad = execute_backtest_safe("def broken(:\n", dict(PARAMS), "stock")
    assert bad["ok"] is False
    assert bad["error"]

    no_run = execute_backtest_safe("x = 1\n", dict(PARAMS), "stock")
    assert no_run["ok"] is False


def test_failed_run_has_no_fake_zero_metrics():
    """失败运行不产出零收益成功结果：ok=False 且无 metrics。"""
    bad = execute_backtest_safe("raise RuntimeError('boom')\n", dict(PARAMS), "stock")
    assert bad["ok"] is False
    assert "boom" in bad["error"]
    assert "result" not in bad or not bad.get("result")
