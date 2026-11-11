# 合成确定性行情（数据版本 SYNTHETIC-v2）
# 见契约 §1：sha256(symbol) 种子驱动的 GBM + 温和趋势/波动簇；日历 2018-01-01~今天。
# 所有输出可复现：同 symbol + 同日期 → 同 bar。
import datetime as _dt
import hashlib
import math
import random

from . import calendar as cal

DATA_VERSION = "SYNTHETIC-v2"

# 标的清单：symbol -> 元数据
INSTRUMENTS: list[dict] = [
    {"symbol": "600000.SH", "name": "浦发银行", "asset_type": "stock", "market": "stock", "exchange": "SSE", "trading_code": "600000", "base": 11.5, "vol": 0.26, "drift": 0.02},
    {"symbol": "600519.SH", "name": "贵州茅台", "asset_type": "stock", "market": "stock", "exchange": "SSE", "trading_code": "600519", "base": 1500.0, "vol": 0.30, "drift": 0.06},
    {"symbol": "000001.SZ", "name": "平安银行", "asset_type": "stock", "market": "stock", "exchange": "SZSE", "trading_code": "000001", "base": 13.0, "vol": 0.28, "drift": 0.01},
    {"symbol": "600036.SH", "name": "招商银行", "asset_type": "stock", "market": "stock", "exchange": "SSE", "trading_code": "600036", "base": 38.0, "vol": 0.25, "drift": 0.05},
    {"symbol": "000858.SZ", "name": "五粮液", "asset_type": "stock", "market": "stock", "exchange": "SZSE", "trading_code": "000858", "base": 180.0, "vol": 0.32, "drift": 0.04},
    {"symbol": "601318.SH", "name": "中国平安", "asset_type": "stock", "market": "stock", "exchange": "SSE", "trading_code": "601318", "base": 60.0, "vol": 0.27, "drift": 0.03},
    {"symbol": "510300.SH", "name": "沪深300ETF", "asset_type": "etf", "market": "stock", "exchange": "SSE", "trading_code": "510300", "base": 4.0, "vol": 0.18, "drift": 0.04},
    {"symbol": "510050.SH", "name": "上证50ETF", "asset_type": "etf", "market": "stock", "exchange": "SSE", "trading_code": "510050", "base": 2.7, "vol": 0.17, "drift": 0.035},
    {"symbol": "159915.SZ", "name": "创业板ETF", "asset_type": "etf", "market": "stock", "exchange": "SZSE", "trading_code": "159915", "base": 2.5, "vol": 0.24, "drift": 0.03},
    {"symbol": "RB", "name": "螺纹钢主连", "asset_type": "futures", "market": "futures", "exchange": "SHFE", "trading_code": "RB", "base": 3600.0, "vol": 0.22, "drift": 0.0,
     "dominant_id": "RB2601", "underlying_symbol": "RB", "contract_multiplier": 10, "trading_hours": "09:00-15:00"},
    {"symbol": "CU", "name": "沪铜主连", "asset_type": "futures", "market": "futures", "exchange": "SHFE", "trading_code": "CU", "base": 68000.0, "vol": 0.19, "drift": 0.01,
     "dominant_id": "CU2601", "underlying_symbol": "CU", "contract_multiplier": 5, "trading_hours": "09:00-15:00"},
    {"symbol": "IF", "name": "沪深300股指主连", "asset_type": "futures", "market": "futures", "exchange": "CFFEX", "trading_code": "IF", "base": 3900.0, "vol": 0.20, "drift": 0.03,
     "dominant_id": "IF2601", "underlying_symbol": "IF", "contract_multiplier": 300, "trading_hours": "09:00-15:00"},
    {"symbol": "AU", "name": "沪金主连", "asset_type": "futures", "market": "futures", "exchange": "SHFE", "trading_code": "AU", "base": 560.0, "vol": 0.15, "drift": 0.05,
     "dominant_id": "AU2601", "underlying_symbol": "AU", "contract_multiplier": 1000, "trading_hours": "09:00-15:00"},
]

INSTRUMENT_MAP = {i["symbol"]: i for i in INSTRUMENTS}
BENCHMARK = "SH000001"
BENCHMARK_NAME = "上证指数"

# 股票池（确定性子集）
STOCK_POOLS = {
    "沪深300": ["600000.SH", "600519.SH", "600036.SH"],
    "中证500": ["000001.SZ", "000858.SZ", "601318.SH"],
    "全市场": [i["symbol"] for i in INSTRUMENTS if i["asset_type"] == "stock"],
}
FUTURES_SYMBOLS = [i["symbol"] for i in INSTRUMENTS if i["asset_type"] == "futures"]


def _seed(symbol: str) -> random.Random:
    return random.Random(int(hashlib.sha256(symbol.encode()).hexdigest(), 16))


def _seed2(symbol: str, date: _dt.date) -> random.Random:
    return random.Random(int(hashlib.sha256(f"{symbol}:{date.isoformat()}".encode()).hexdigest(), 16))


# ---- 日线（全日历缓存） ----
_daily_cache: dict[str, list[dict]] = {}


def _gen_daily(symbol: str, base: float, vol: float, drift: float) -> list[dict]:
    rng = _seed(symbol)
    days = cal.all_trading_days()
    bars = []
    price = base
    regime = 0.0  # 温和趋势簇（AR(1)）
    vol_cluster = 1.0
    for i, d in enumerate(days):
        regime = 0.92 * regime + 0.08 * rng.gauss(0, 1)
        vol_cluster = 0.9 * vol_cluster + 0.1 * abs(rng.gauss(0, 1))
        daily_vol = (vol / math.sqrt(252)) * (0.6 + 0.8 * vol_cluster)
        ret = drift / 252 + 0.0008 * regime + daily_vol * rng.gauss(0, 1)
        prev_close = price
        price = max(price * (1 + ret), 0.01)
        gap = prev_close * 0.002 * rng.gauss(0, 1)
        open_ = max(prev_close + gap, 0.01)
        hi = max(open_, price) * (1 + abs(rng.gauss(0, 0.003)))
        lo = min(open_, price) * (1 - abs(rng.gauss(0, 0.003)))
        v = int(1_000_000 * math.exp(rng.gauss(0, 0.4)))
        a = v * price
        bars.append({
            "ts": d.isoformat(), "date": d,
            "o": round(open_, 2), "h": round(hi, 2), "l": round(lo, 2), "c": round(price, 2),
            "v": v, "a": round(a, 0),
        })
    return bars


def daily_bars(symbol: str) -> list[dict]:
    if symbol in _daily_cache:
        return _daily_cache[symbol]
    if symbol == BENCHMARK:
        bars = _gen_daily(symbol, 3400.0, 0.17, 0.04)
    else:
        inst = INSTRUMENT_MAP.get(symbol)
        if not inst:
            return []
        bars = _gen_daily(symbol, inst["base"], inst["vol"], inst["drift"])
    _daily_cache[symbol] = bars
    return bars


def daily_range(symbol: str, start, end) -> list[dict]:
    if isinstance(start, str):
        start = _dt.date.fromisoformat(start[:10])
    if isinstance(end, str):
        end = _dt.date.fromisoformat(end[:10])
    return [b for b in daily_bars(symbol) if start <= b["date"] <= end]


def benchmark_range(start, end) -> list[dict]:
    return daily_range(BENCHMARK, start, end)


# ---- 分钟线：由当日日线细分 ----
_stock_minutes = [f"{9 * 60 + 30 + i // 60:02d}:{i % 60:02d}" for i in range(120)] + \
                 [f"{13 * 60 + i // 60:02d}:{i % 60:02d}" for i in range(120)]
_futures_minutes = [f"{(9 * 60 + i) // 60:02d}:{(9 * 60 + i) % 60:02d}" for i in range(360)]


def minute_bars(symbol: str, date: _dt.date) -> list[dict]:
    day_bar = next((b for b in daily_bars(symbol) if b["date"] == date), None)
    if day_bar is None:
        return []
    rng = _seed2(symbol, date)
    is_futures = symbol in FUTURES_SYMBOLS
    times = _futures_minutes if is_futures else _stock_minutes
    n = len(times)
    opens, close = day_bar["o"], day_bar["c"]
    # 随机游走桥：从开盘到收盘
    steps = [rng.gauss(0, 1) for _ in range(n + 1)]
    path, cur = [], 0.0
    for s in steps:
        cur += s
        path.append(cur)
    total = path[-1] or 1.0
    scale = (close - opens) / total
    bars = []
    total_v = day_bar["v"]
    for i in range(n):
        price = opens + scale * path[i] + opens * 0.0004 * rng.gauss(0, 1)
        price = max(price, 0.01)
        v = int(total_v / n * math.exp(rng.gauss(0, 0.5)))
        hi = price * (1 + abs(rng.gauss(0, 0.0008)))
        lo = price * (1 - abs(rng.gauss(0, 0.0008)))
        bars.append({"ts": f"{date.isoformat()}T{times[i]}:00", "o": round(price, 2), "h": round(hi, 2),
                     "l": round(lo, 2), "c": round(price, 2), "v": v, "a": round(v * price, 0)})
    return bars


# ---- 聚合周期 K 线 ----
def _agg(bars: list[dict], key_fn) -> list[dict]:
    out, groups = [], {}
    for b in bars:
        groups.setdefault(key_fn(b), []).append(b)
    for k in sorted(groups, key=lambda x: (x[0], x[1]) if isinstance(x, tuple) else x):
        g = groups[k]
        out.append({
            "ts": g[0]["ts"][:10],
            "o": g[0]["o"], "h": max(x["h"] for x in g), "l": min(x["l"] for x in g),
            "c": g[-1]["c"], "v": sum(x["v"] for x in g), "a": round(sum(x["a"] for x in g), 0),
        })
    return out


def kline_series(symbol: str, period: str) -> list[dict]:
    """全量周期序列（升序），供翻页/增量切片。"""
    if period in ("1m", "5m", "15m", "60m"):
        bars = []
        days = cal.all_trading_days()[-30:]  # 分钟线仅保留最近 30 个交易日
        for d in days:
            bars.extend(minute_bars(symbol, d))
        step = {"1m": 1, "5m": 5, "15m": 15, "60m": 60}[period]
        if step == 1:
            return bars
        out = []
        for i in range(0, len(bars), step):
            g = bars[i:i + step]
            if not g:
                break
            out.append({"ts": g[0]["ts"], "o": g[0]["o"], "h": max(x["h"] for x in g),
                        "l": min(x["l"] for x in g), "c": g[-1]["c"], "v": sum(x["v"] for x in g),
                        "a": round(sum(x["a"] for x in g), 0)})
        return out
    daily = [{k: v for k, v in b.items() if k != "date"} for b in daily_bars(symbol)]
    if period == "1d":
        return daily
    if period == "1w":
        return _agg(daily, lambda b: (_dt.date.fromisoformat(b["ts"][:10]) - _dt.timedelta(days=_dt.date.fromisoformat(b["ts"][:10]).weekday())).isoformat())
    if period == "1M":
        return _agg(daily, lambda b: b["ts"][:7])
    raise ValueError(f"不支持的周期: {period}")


def search_instruments(market: str | None = None, asset_type: str | None = None, q: str | None = None) -> list[dict]:
    items = INSTRUMENTS
    if market:
        items = [i for i in items if i["market"] == market]
    if asset_type:
        items = [i for i in items if i["asset_type"] == asset_type]
    if q:
        ql = q.lower()
        items = [i for i in items if ql in i["symbol"].lower() or ql in i["name"].lower() or ql in i.get("trading_code", "").lower()]
    return [public_instrument(i) for i in items]


def public_instrument(i: dict) -> dict:
    out = {"symbol": i["symbol"], "name": i["name"], "asset_type": i["asset_type"], "market": i["market"],
           "trading_code": i.get("trading_code"), "exchange": i.get("exchange")}
    if i["asset_type"] == "futures":
        out.update({"dominant_id": i["dominant_id"], "underlying_symbol": i["underlying_symbol"],
                    "contract_multiplier": i["contract_multiplier"], "trading_hours": i["trading_hours"]})
    return out
