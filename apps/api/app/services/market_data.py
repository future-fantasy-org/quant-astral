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


def known_symbol(market: str, symbol: str) -> bool:
    """数据覆盖范围校验：股票池/期货/ETF/基准指数之外视为无行情（数据不足）。"""
    if symbol in BENCHMARK_SYMBOLS:
        return True
    if market == "futures":
        return symbol in FUTURES_SYMBOLS
    if market == "stock":
        return symbol in DEFAULT_STOCK_POOL or symbol in ETF_SYMBOLS
    return False


def benchmark_klines(start: str, end: str) -> list[dict[str, Any]]:
    return get_klines("stock", "000001.SH", "1d", start, end)


def instrument_name(symbol: str) -> str:
    if symbol in BENCHMARK_SYMBOLS:
        return "上证指数"
    return symbol


# ---------------------------------------------------------------------------
# 07 行情扩展：多周期合成与固定休市缺口
# ---------------------------------------------------------------------------

# 固定休市日缺口（交易日历内的缺失日，用于缺口语义测试；不伪造成交量）
GAP_DAYS = {"20240315", "20240617"}

_INTRADAY_MINUTES = 240  # 每日 4 小时（9:30-11:30, 13:00-15:00）


def daily_bars(market: str, symbol: str, start: str = "20230101", end: str = "20251231") -> list[dict[str, Any]]:
    """含缺口的日 K（升序）；GAP_DAYS 内不生成 bar。"""
    return [b for b in get_klines(market, symbol, "1d", start, end) if b["ts"] not in GAP_DAYS]


def _intraday_for_day(market: str, symbol: str, day_bar: dict[str, Any]) -> list[dict[str, Any]]:
    """由日 K 确定性合成 1m bar（240 根），首尾贴齐日 open/close。"""
    sym = _resolve_symbol(symbol)
    state = _seed(f"{market}:{sym}:{day_bar['ts']}:1m")
    o, h, l, c = day_bar["open"], day_bar["high"], day_bar["low"], day_bar["close"]
    n = _INTRADAY_MINUTES
    # 路径：线性插值 + 确定性扰动，收敛到 close
    bars: list[dict[str, Any]] = []
    base_hhmm = []
    for i in range(120):  # 09:30-11:29
        base_hhmm.append(f"09{(30 + i) // 60:02d}{(30 + i) % 60:02d}" if 30 + i < 60 else f"10{(i - 30):02d}")
    for i in range(120):  # 13:00-14:59
        base_hhmm.append(f"13{i // 60:02d}{i % 60:02d}" if i < 60 else f"14{(i - 60):02d}")
    prev_close = o
    for i in range(n):
        r1, state = _rand(state)
        r2, state = _rand(state)
        w = (i + 1) / n
        trend = o + (c - o) * w
        close = max(0.1, trend * (1 + (r1 - 0.5) * 0.002))
        open_ = prev_close
        high = max(open_, close) * (1 + r2 * 0.001)
        low = min(open_, close) * (1 - r2 * 0.001)
        vol = max(1, int(day_bar["volume"] / n * (0.5 + r1)))
        ts = f"{day_bar['ts']}{base_hhmm[i]}"
        bar = {
            "ts": ts,
            "open": round(open_, 3),
            "high": max(high, close, open_, low),
            "low": min(low, open_, close),
            "close": round(close, 3),
            "volume": vol,
            "amount": round(vol * close, 2),
        }
        bar["high"] = round(max(bar["high"], o, c, day_bar["high"] * 0.999), 3)
        bar["low"] = round(min(bar["low"], o, c), 3)
        bars.append(bar)
        prev_close = close
    # 末根强制贴齐日收盘，首根贴齐日开盘
    bars[0]["open"] = o
    bars[-1]["close"] = c
    return bars


def _aggregate(bars: list[dict[str, Any]], key_of) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    cur_key, bucket = None, []
    for b in bars:
        k = key_of(b["ts"])
        if k != cur_key and bucket:
            out.append(_merge_bucket(cur_key, bucket))
            bucket = []
        cur_key = k
        bucket.append(b)
    if bucket:
        out.append(_merge_bucket(cur_key, bucket))
    return out


def _merge_bucket(key: str, bucket: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "ts": key,
        "open": bucket[0]["open"],
        "high": max(b["high"] for b in bucket),
        "low": min(b["low"] for b in bucket),
        "close": bucket[-1]["close"],
        "volume": sum(b["volume"] for b in bucket),
        "amount": round(sum(b["amount"] for b in bucket), 2),
    }


VALID_PERIODS = ("1m", "5m", "15m", "60m", "1d", "1w", "1M")


def get_klines_period(market: str, symbol: str, period: str) -> list[dict[str, Any]]:
    """全周期 K 线（升序）。日内周期由 1m 确定性合成并聚合；周/月由日 K 聚合。"""
    if period not in VALID_PERIODS:
        raise ValueError(f"不支持的周期 {period}")
    if period == "1d":
        return daily_bars(market, symbol)
    day = daily_bars(market, symbol)
    if period == "1w":
        return _aggregate(day, _week_key)
    if period == "1M":
        return _aggregate(day, lambda ts: ts[:6])
    minute = []
    for d in day:
        minute.extend(_intraday_for_day(market, symbol, d))
    if period == "1m":
        return minute
    size = {"5m": 5, "15m": 15, "60m": 60}[period]
    return _aggregate(minute, lambda ts: f"{ts[:8]}{_bucket_hhmm(ts[8:], size)}")


def _bucket_hhmm(hhmm: str, size: int) -> str:
    minutes = int(hhmm[:2]) * 60 + int(hhmm[2:])
    day_start_am, day_start_pm = 9 * 60 + 30, 13 * 60
    if minutes < 11 * 60 + 30:
        idx = (minutes - day_start_am) // size
        base = day_start_am + idx * size
    else:
        idx = (minutes - day_start_pm) // size
        base = day_start_pm + idx * size
    return f"{base // 60:02d}{base % 60:02d}"


def _week_key(ts: str) -> str:
    d = dt.datetime.strptime(ts, "%Y%m%d").date()
    iso = d.isocalendar()
    return f"{iso[0]}W{iso[1]:02d}"


def prev_trading_bar(bars: list[dict[str, Any]], ts: str) -> dict[str, Any] | None:
    """升序序列中小于 ts 的最后一根。"""
    prev = None
    for b in bars:
        if b["ts"] >= ts:
            break
        prev = b
    return prev
