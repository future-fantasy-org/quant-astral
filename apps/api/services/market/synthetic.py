"""Deterministic synthetic market data (SYNTHETIC-v2).

Geometric brownian motion + gentle trend/volatility clusters seeded by sha256(symbol).

Migrated from app/core/synthetic_market.py (v2) — import switched to qalib.
Function names and behavior preserved: INSTRUMENTS/daily/daily_range/minute/
snapshot/close_quote/context/klines/is_trading_day/trading_days.
"""
from __future__ import annotations

import hashlib
import math
import random
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from functools import lru_cache
from typing import Optional

from qalib.envelope import ApiError, CODE_NOT_FOUND, CODE_DATA_INSUFFICIENT

DATA_START = date(2018, 1, 1)

INSTRUMENTS = [
    {"symbol": "600000.SH", "name": "浦发银行", "trading_code": "600000", "exchange": "SSE", "market": "stock", "asset_type": "stock", "seed_price": 11.20},
    {"symbol": "600519.SH", "name": "贵州茅台", "trading_code": "600519", "exchange": "SSE", "market": "stock", "asset_type": "stock", "seed_price": 690.0},
    {"symbol": "000001.SZ", "name": "平安银行", "trading_code": "000001", "exchange": "SZSE", "market": "stock", "asset_type": "stock", "seed_price": 12.5},
    {"symbol": "600036.SH", "name": "招商银行", "trading_code": "600036", "exchange": "SSE", "market": "stock", "asset_type": "stock", "seed_price": 35.8},
    {"symbol": "000858.SZ", "name": "五粮液", "trading_code": "000858", "exchange": "SZSE", "market": "stock", "asset_type": "stock", "seed_price": 145.0},
    {"symbol": "601318.SH", "name": "中国平安", "trading_code": "601318", "exchange": "SSE", "market": "stock", "asset_type": "stock", "seed_price": 62.0},
    {"symbol": "510300.SH", "name": "沪深300ETF", "trading_code": "510300", "exchange": "SSE", "market": "stock", "asset_type": "etf", "seed_price": 4.0},
    {"symbol": "510050.SH", "name": "上证50ETF", "trading_code": "510050", "exchange": "SSE", "market": "stock", "asset_type": "etf", "seed_price": 2.9},
    {"symbol": "159915.SZ", "name": "创业板ETF", "trading_code": "159915", "exchange": "SZSE", "market": "stock", "asset_type": "etf", "seed_price": 2.5},
    {"symbol": "RB", "name": "螺纹钢主连", "trading_code": "RB", "exchange": "SHFE", "market": "futures", "asset_type": "futures", "seed_price": 3800.0,
     "dominant_id": "RB2601", "underlying_symbol": "RB", "contract_multiplier": 10, "trading_hours": "09:00-15:00"},
    {"symbol": "CU", "name": "沪铜主连", "trading_code": "CU", "exchange": "SHFE", "market": "futures", "asset_type": "futures", "seed_price": 68000.0,
     "dominant_id": "CU2601", "underlying_symbol": "CU", "contract_multiplier": 5, "trading_hours": "09:00-15:00"},
    {"symbol": "IF", "name": "沪深300股指主连", "trading_code": "IF", "exchange": "CFFEX", "market": "futures", "asset_type": "futures", "seed_price": 3900.0,
     "dominant_id": "IF2601", "underlying_symbol": "IF", "contract_multiplier": 300, "trading_hours": "09:30-15:00"},
    {"symbol": "AU", "name": "沪金主连", "trading_code": "AU", "exchange": "SHFE", "market": "futures", "asset_type": "futures", "seed_price": 480.0,
     "dominant_id": "AU2601", "underlying_symbol": "AU", "contract_multiplier": 1000, "trading_hours": "09:00-15:00"},
    {"symbol": "SH000001", "name": "上证指数", "trading_code": "000001", "exchange": "SSE", "market": "stock", "asset_type": "index", "seed_price": 3300.0},
]

_BY_SYMBOL = {i["symbol"]: i for i in INSTRUMENTS}


def register_dynamic(symbol: str, name: Optional[str] = None, seed_price: float = 10.0,
                     asset_type: str = "stock") -> dict:
    """Register a non-builtin symbol so the synthetic generators can serve it.

    Used when akshare returns real instruments beyond the built-in 14 (full
    A-share list); synthetic fallback then works for them too.
    """
    inst = _BY_SYMBOL.get(symbol)
    if inst:
        return inst
    code = symbol.split(".")[0]
    exch = "SZSE" if symbol.endswith(".SZ") else "SSE"
    inst = {"symbol": symbol, "name": name or symbol, "trading_code": code,
            "exchange": exch, "market": "futures" if asset_type == "futures" else "stock",
            "asset_type": asset_type, "seed_price": seed_price}
    INSTRUMENTS.append(inst)
    _BY_SYMBOL[symbol] = inst
    return inst


def is_trading_day(d: date) -> bool:
    if d.weekday() >= 5:
        return False
    md = (d.month, d.day)
    if md in ((1, 1), (1, 2), (1, 3), (5, 1), (5, 2), (5, 3)) or (10, 1) <= md <= (10, 7):
        return False
    return True


def trading_days(start: date, end: date) -> list[date]:
    out, d = [], start
    while d <= end:
        if is_trading_day(d):
            out.append(d)
        d += timedelta(days=1)
    return out


def all_trading_days() -> list[date]:
    return trading_days(DATA_START, date.today())


def get_instrument(symbol: str) -> dict:
    inst = _BY_SYMBOL.get(symbol)
    if not inst:
        raise ApiError(CODE_NOT_FOUND, f"标的不存在: {symbol}")
    return inst


def find_instrument(symbol: str) -> Optional[dict]:
    return _BY_SYMBOL.get(symbol)


@dataclass(frozen=True)
class _DailySeries:
    dates: list[date]
    bars: list[dict]

    def up_to(self, end: date) -> "tuple[int, int]":
        return 0, len(self.dates)


@lru_cache(maxsize=64)
def _gen_daily(symbol: str) -> tuple[list[str], list[dict]]:
    inst = _BY_SYMBOL[symbol]
    rng = random.Random(int(hashlib.sha256(symbol.encode()).hexdigest()[:16], 16))
    days = all_trading_days()
    price = inst["seed_price"]
    drift = rng.uniform(-0.00018, 0.00035)
    vol = rng.uniform(0.010, 0.022)
    regime_left = 0
    cur_drift, cur_vol = drift, vol
    dates, bars = [], []
    for d in days:
        if regime_left <= 0:
            regime_left = rng.randint(25, 90)
            cur_drift = drift * rng.uniform(0.2, 2.2)
            cur_vol = vol * rng.uniform(0.5, 1.9)
        regime_left -= 1
        shock = rng.gauss(0, 1)
        ret = cur_drift + cur_vol * shock
        open_px = price
        close = max(0.05, price * math.exp(ret))
        hi = max(open_px, close) * (1 + abs(rng.gauss(0, cur_vol * 0.4)))
        lo = min(open_px, close) * (1 - abs(rng.gauss(0, cur_vol * 0.4)))
        base_vol_shares = 2_000_000 if inst["asset_type"] in ("stock", "etf") else 80_000
        volume = int(base_vol_shares * rng.uniform(0.5, 1.8) * (1 + abs(ret) * 12))
        amount = round(volume * close, 2)
        bars.append({
            "ts": d.isoformat(),
            "o": round(open_px, 3), "h": round(hi, 3), "l": round(lo, 3), "c": round(close, 3),
            "v": volume, "a": amount,
        })
        dates.append(d.isoformat())
        price = close
    return dates, bars


def daily(symbol: str, end: Optional[date] = None, count: Optional[int] = None) -> list[dict]:
    dates, bars = _gen_daily(symbol)
    if end is not None:
        idx = 0
        for i, ds in enumerate(dates):
            if date.fromisoformat(ds) <= end:
                idx = i + 1
        bars = bars[:idx]
    if count is not None:
        bars = bars[-count:] if len(bars) > count else bars
    return bars


def daily_range(symbol: str, start: date, end: date) -> list[dict]:
    dates, bars = _gen_daily(symbol)
    out = []
    for ds, b in zip(dates, bars):
        d = date.fromisoformat(ds)
        if start <= d <= end:
            out.append(b)
    return out


def resolve_symbol(market: str, symbol: str) -> str:
    """Allow querying futures by dominant id etc. For simplicity, pass-through with validation."""
    inst = _BY_SYMBOL.get(symbol)
    if not inst:
        raise ApiError(CODE_NOT_FOUND, f"标的不存在: {symbol}")
    return symbol


def minute(symbol: str, trading_day: Optional[date] = None) -> list[dict]:
    dates, bars = _gen_daily(symbol)
    if not bars:
        return []
    if trading_day is None or date.fromisoformat(dates[-1]) <= trading_day:
        day_bar = bars[-1]
        sessions = [(9 * 60 + 30, 11 * 60 + 30), (13 * 60, 15 * 60)]
    else:
        idx = None
        for i, ds in enumerate(dates):
            if date.fromisoformat(ds) == trading_day:
                idx = i
                break
        if idx is None:
            return []
        day_bar = bars[idx]
        sessions = [(9 * 60 + 30, 11 * 60 + 30), (13 * 60, 15 * 60)]
    out = []
    total_slots = sum(e - s for s, e in sessions)
    n = 0
    rng = random.Random(int(hashlib.sha256(f"{symbol}-{day_bar['ts']}-m".encode()).hexdigest()[:16], 16))
    prev = day_bar["o"]
    for s, e in sessions:
        for mins in range(s, e):
            n += 1
            ret = rng.gauss(0, 0.0016)
            c = prev * math.exp(ret)
            o = prev
            hi = max(o, c) * (1 + abs(rng.gauss(0, 0.0008)))
            lo = min(o, c) * (1 - abs(rng.gauss(0, 0.0008)))
            v = int(day_bar["v"] / total_slots * rng.uniform(0.4, 1.8))
            out.append({
                "ts": f"{day_bar['ts']}T{mins // 60:02d}:{mins % 60:02d}:00",
                "o": round(o, 3), "h": round(hi, 3), "l": round(lo, 3), "c": round(c, 3),
                "v": v, "a": round(v * c, 2),
            })
            prev = c
    # pin last close to daily close
    if out:
        drift = day_bar["c"] - out[-1]["c"]
        for i, b in enumerate(out):
            b["c"] = round(b["c"] + drift * (i + 1) / len(out), 3)
    return out


def snapshot(symbol: str) -> dict:
    inst = get_instrument(symbol)
    bars = daily(symbol, count=2)
    if not bars:
        raise ApiError(CODE_DATA_INSUFFICIENT, f"{symbol} 无行情数据")
    last, prev = bars[-1], bars[-2] if len(bars) > 1 else bars[-1]
    change = last["c"] - prev["c"]
    data = {
        "symbol": symbol, "name": inst["name"], "market": inst["market"],
        "last": last["c"], "change": round(change, 3), "change_pct": round(change / prev["c"] * 100, 2) if prev["c"] else 0,
        "open": last["o"], "high": last["h"], "low": last["l"], "prev_close": prev["c"],
        "volume": last["v"], "amount": last["a"], "ts": f"{last['ts']}T15:00:00+08:00",
        "market_status": "closed",
    }
    if inst["market"] == "futures":
        data["settlement"] = round(last["c"] * 1.001, 2)
        data["open_interest"] = 180_000 + (hash(symbol) % 90_000)
    return data


def close_quote(symbol: str) -> dict:
    snap = snapshot(symbol)
    last = snap["last"]
    rng = random.Random(int(hashlib.sha256(f"ob-{symbol}-{snap['ts'][:10]}".encode()).hexdigest()[:12], 16))
    tick = max(0.01, last * 0.0004)
    bids, asks = [], []
    for i in range(5):
        bids.append([round(last - tick * (i + 1), 3), int(rng.uniform(500, 90000))])
        asks.append([round(last + tick * (i + 1), 3), int(rng.uniform(500, 90000))])
    return {"symbol": symbol, "bids": bids, "asks": asks, "ts": snap["ts"]}


def context(symbol: str) -> dict:
    inst = get_instrument(symbol)
    snap = snapshot(symbol)
    rng = random.Random(int(hashlib.sha256(f"ctx-{symbol}".encode()).hexdigest()[:12], 16))
    pe = round(rng.uniform(6, 45), 2)
    groups = [
        {"topic": "risk", "items": [
            {"label": "波动率(20日)", "value": f"{rng.uniform(12, 45):.1f}%"},
            {"label": "beta(60日)", "value": f"{rng.uniform(0.4, 1.6):.2f}"},
        ]},
        {"topic": "events", "items": [
            {"label": "最近公告", "value": rng.choice(["季度报告披露", "股东大会决议", "重大合同公告", "无重大事件"])},
            {"label": "下次解禁", "value": f"{rng.randint(1, 12)} 个月后"},
        ]},
        {"topic": "flows", "items": [
            {"label": "主力净流入(5日)", "value": f"{rng.uniform(-3, 6):.2f} 亿"},
            {"label": "北向持股占比", "value": f"{rng.uniform(0.5, 8):.2f}%"},
        ]},
        {"topic": "positions", "items": [
            {"label": "市盈率", "value": f"{pe}"} if inst["market"] == "stock" else {"label": "持仓量", "value": f"{snap.get('open_interest', 0):,}"},
            {"label": "总市值", "value": f"{rng.uniform(50, 8000):.0f} 亿"},
        ]},
    ]
    return {"ts": snap["ts"], "partial": False, "groups": groups}


def period_days(period: str) -> int:
    return {"1m": 1, "5m": 1, "15m": 1, "60m": 3, "1d": 1, "1w": 7, "1M": 30}[period]


def klines(symbol: str, period: str, limit: int = 250, before: Optional[str] = None, end_date: Optional[date] = None) -> dict:
    if period in ("1m", "5m", "15m", "60m"):
        bars = minute(symbol)
        agg = {"1m": 1, "5m": 5, "15m": 15, "60m": 60}[period]
        out = []
        chunk = []
        for b in bars:
            chunk.append(b)
            minute_of_day = int(b["ts"][11:13]) * 60 + int(b["ts"][14:16])
            if minute_of_day % agg == agg - 1:
                out.append({
                    "ts": chunk[0]["ts"], "o": chunk[0]["o"], "h": max(x["h"] for x in chunk),
                    "l": min(x["l"] for x in chunk), "c": chunk[-1]["c"],
                    "v": sum(x["v"] for x in chunk), "a": round(sum(x["a"] for x in chunk), 2),
                })
                chunk = []
        out = out[-limit:]
        return {"bars": out, "has_more": False, "next_before": None}
    dates, dbars = _gen_daily(symbol)
    out = []
    for b in dbars:
        if end_date and date.fromisoformat(b["ts"]) > end_date:
            continue
        out.append(b)
    if period == "1w":
        out = _aggregate_week(out)
    elif period == "1M":
        out = _aggregate_month(out)
    has_more = len(out) > limit
    if has_more:
        out = out[-limit:]
    next_before = out[0]["ts"] if has_more else None
    return {"bars": out, "has_more": has_more, "next_before": next_before}


def _aggregate_week(bars: list[dict]) -> list[dict]:
    weeks: dict[str, list[dict]] = {}
    order = []
    for b in bars:
        d = date.fromisoformat(b["ts"])
        iso = d.isocalendar()
        key = f"{iso[0]}-W{iso[1]:02d}"
        if key not in weeks:
            weeks[key] = []
            order.append(key)
        weeks[key].append(b)
    return [{
        "ts": g[0]["ts"], "o": g[0]["o"], "h": max(x["h"] for x in g), "l": min(x["l"] for x in g),
        "c": g[-1]["c"], "v": sum(x["v"] for x in g), "a": round(sum(x["a"] for x in g), 2),
    } for g in (weeks[k] for k in order)]


def _aggregate_month(bars: list[dict]) -> list[dict]:
    months: dict[str, list[dict]] = {}
    order = []
    for b in bars:
        key = b["ts"][:7]
        if key not in months:
            months[key] = []
            order.append(key)
        months[key].append(b)
    return [{
        "ts": g[0]["ts"], "o": g[0]["o"], "h": max(x["h"] for x in g), "l": min(x["l"] for x in g),
        "c": g[-1]["c"], "v": sum(x["v"] for x in g), "a": round(sum(x["a"] for x in g), 2),
    } for g in (months[k] for k in order)]
