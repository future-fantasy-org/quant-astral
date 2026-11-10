"""合成行情数据源：确定性伪随机（按 symbol 种子），可替换为真实数据源。

- 交易日历：跳过周末（不含节假日）。
- get_klines(market, symbol, period, start, end) -> bars[{ts, open, high, low, close, volume, amount}]。
- 期货 bar 额外携带 multiplier / margin_rate。
- 基准指数：上证指数 symbol=000001.SH（别名「上证指数」）。
"""
from __future__ import annotations

import datetime as dt
import hashlib
import math
from typing import Any

BENCHMARK_SYMBOLS = {"000001.SH", "上证指数"}

# 因子分析用默认股票池（合成标的）
DEFAULT_STOCK_POOL = ["600000.SH", "600036.SH", "000001.SZ", "000002.SZ", "600519.SH",
                      "601318.SH", "000858.SZ", "600030.SH", "601888.SH", "600276.SH"]

FUTURES_SYMBOLS = {
    "IF2412": {"multiplier": 300.0, "margin_rate": 0.12},
    "RB2605": {"multiplier": 10.0, "margin_rate": 0.13},
    "CU2606": {"multiplier": 5.0, "margin_rate": 0.10},
}

ETF_SYMBOLS = ["510300.SH", "510500.SH", "159915.SZ"]

BASE_PRICE: dict[str, float] = {"000001.SH": 3000.0}


def _seed(symbol: str) -> int:
    return int(hashlib.sha256(symbol.encode("utf-8")).hexdigest()[:12], 16)


def _rand(seed_state: int) -> tuple[float, int]:
    # xorshift 确定性伪随机，输出 [0, 1)
    x = seed_state ^ (seed_state << 13) & 0xFFFFFFFFFFFFFFFF
    x ^= x >> 7
    x ^= (x << 17) & 0xFFFFFFFFFFFFFFFF
    return (x % 1000000) / 1000000.0, x


def trading_days(start: str, end: str) -> list[str]:
    """[start, end] 内交易日（YYYYMMDD，跳过周末）。"""
    d0 = dt.datetime.strptime(start, "%Y%m%d").date()
    d1 = dt.datetime.strptime(end, "%Y%m%d").date()
    days = []
    cur = d0
    while cur <= d1:
        if cur.weekday() < 5:
            days.append(cur.strftime("%Y%m%d"))
        cur += dt.timedelta(days=1)
    return days


def _resolve_symbol(symbol: str) -> str:
    return "000001.SH" if symbol in BENCHMARK_SYMBOLS else symbol


def _gen_series(market: str, symbol: str, days: list[str]) -> list[dict[str, Any]]:
    sym = _resolve_symbol(symbol)
    state = _seed(f"{market}:{sym}")
    base = BASE_PRICE.get(sym)
    if base is None:
        r, state = _rand(state)
        base = 5.0 + r * (400.0 if market == "futures" else 40.0)
    fut = FUTURES_SYMBOLS.get(sym, {})
    if market == "futures" and not fut:
        fut = {"multiplier": 10.0, "margin_rate": 0.12}
    bars: list[dict[str, Any]] = []
    price = base
    for day in days:
        r1, state = _rand(state)
        r2, state = _rand(state)
        r3, state = _rand(state)
        # 日收益 ±2%，带一点趋势项避免纯噪声
        ret = (r1 - 0.5) * 0.04 + 0.0005
        close = max(0.1, price * (1 + ret))
        open_ = price
        high = max(open_, close) * (1 + r2 * 0.01)
        low = min(open_, close) * (1 - r3 * 0.01)
        volume = 100000 + int(r1 * 900000)
        bar: dict[str, Any] = {
            "ts": day,
            "open": round(open_, 2),
            "high": round(high, 2),
            "low": round(low, 2),
            "close": round(close, 2),
            "volume": volume,
            "amount": round(volume * close, 2),
        }
        if fut:
            bar["multiplier"] = fut["multiplier"]
            bar["margin_rate"] = fut["margin_rate"]
        bars.append(bar)
        price = close
    return bars


def get_klines(
    market: str, symbol: str, period: str = "1d", start: str = "20230101", end: str = "20251231"
) -> list[dict[str, Any]]:
    """日 K 序列；period 目前仅支持 1d（合成数据源）。"""
    if period != "1d":
        raise ValueError(f"合成数据源暂不支持周期 {period}")
    days = trading_days(start, end)
    return _gen_series(market, symbol, days)


def get_close_series(market: str, symbol: str, start: str, end: str) -> dict[str, float]:
    return {b["ts"]: b["close"] for b in get_klines(market, symbol, "1d", start, end)}


def stock_pool(pool: str | None, market: str = "stock") -> list[str]:
    """解析股票池；合成数据源统一返回内置标的列表。"""
    _ = pool
    if market == "futures":
        return list(FUTURES_SYMBOLS.keys())
    return list(DEFAULT_STOCK_POOL)


def benchmark_klines(start: str, end: str) -> list[dict[str, Any]]:
    return get_klines("stock", "000001.SH", "1d", start, end)


def instrument_name(symbol: str) -> str:
    if symbol in BENCHMARK_SYMBOLS:
        return "上证指数"
    return symbol
