# 行情路由：标的/快照/分时/K线翻页与增量/五档/上下文（契约 §7.1，数据 SYNTHETIC-v2）
import datetime as dt
import hashlib
import random

from fastapi import APIRouter, Depends

from ..core import calendar as cal
from ..core import synthetic_market as sm
from ..core.auth import require_user
from ..core.pagination import page_payload, parse_page

router = APIRouter(prefix="/market", tags=["market"])


@router.get("/instruments")
def instruments(market: str | None = None, asset_type: str | None = None, q: str | None = None,
                offset: int = 0, limit: int = 20, user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items = sm.search_instruments(market, asset_type, q)
    return page_payload(items[offset:offset + limit], offset, limit, len(items))


def _last_two(symbol: str):
    bars = sm.daily_bars(symbol)
    last, prev = bars[-1], (bars[-2] if len(bars) > 1 else bars[-1])
    return last, prev


def _market_status(ts_now: dt.datetime) -> str:
    if ts_now.weekday() >= 5 or not cal.is_trading_day(ts_now.date()):
        return "closed"
    hm = ts_now.hour * 60 + ts_now.minute
    if 9 * 60 + 30 <= hm <= 11 * 60 + 30 or 13 * 60 <= hm <= 15 * 60:
        return "trading"
    return "closed"


@router.get("/snapshot")
def snapshot(market: str, symbol: str, user: dict = Depends(require_user)):
    inst = sm.INSTRUMENT_MAP.get(symbol)
    if not inst or (market and inst["market"] != market):
        from ..core.errors import ApiError
        raise ApiError(40401, f"标的 {symbol} 不存在")
    last, prev = _last_two(symbol)
    out = {"symbol": symbol, "name": inst["name"], "last": last["c"], "open": last["o"], "high": last["h"],
           "low": last["l"], "prev_close": prev["c"], "change": round(last["c"] - prev["c"], 2),
           "change_pct": round(last["c"] / prev["c"] - 1, 4), "volume": last["v"], "amount": last["a"],
           "ts": f"{last['ts']}T15:00:00", "market_status": _market_status(dt.datetime.now())}
    if inst["asset_type"] == "futures":
        rng = random.Random(int(hashlib.sha256((symbol + last["ts"]).encode()).hexdigest(), 16))
        out.update({"settlement_price": round(last["c"] * (1 + rng.uniform(-0.002, 0.002)), 2),
                    "open_interest": int(1_500_000 * (1 + rng.uniform(-0.2, 0.2))),
                    "dominant_id": inst["dominant_id"],
                    "contract_multiplier": inst["contract_multiplier"]})
    return out


@router.get("/intraday")
def intraday(market: str, symbol: str, user: dict = Depends(require_user)):
    if symbol not in sm.INSTRUMENT_MAP:
        from ..core.errors import ApiError
        raise ApiError(40401, f"标的 {symbol} 不存在")
    days = cal.all_trading_days()
    bars = []
    for d in reversed(days):
        bars = sm.minute_bars(symbol, d)
        if bars:
            trading_day = d.isoformat()
            break
    last, prev = _last_two(symbol)
    return {"trading_day": trading_day, "prev_close": prev["c"], "bars": bars}


@router.get("/klines")
def klines(market: str, symbol: str, period: str = "1d", limit: int = 100,
           before: str | None = None, end_date: str | None = None,
           user: dict = Depends(require_user)):
    if symbol not in sm.INSTRUMENT_MAP:
        from ..core.errors import ApiError
        raise ApiError(40401, f"标的 {symbol} 不存在")
    if period not in ("1m", "5m", "15m", "60m", "1d", "1w", "1M"):
        from ..core.errors import ApiError
        raise ApiError(40001, "period 必须为 1m/5m/15m/60m/1d/1w/1M")
    limit = min(max(limit, 1), 1000)
    series = sm.kline_series(symbol, period)
    if end_date:
        series = [b for b in series if b["ts"][:10] <= end_date[:10]]
    if before:
        series = [b for b in series if b["ts"] < before]
    window = series[-limit:] if limit else []
    has_more = len(series) > len(window)
    return {"bars": window, "has_more": has_more,
            "next_before": window[0]["ts"] if has_more and window else None}


@router.get("/klines/updates")
def kline_updates(market: str, symbol: str, period: str = "1d", since: str | None = None,
                  limit: int = 100, user: dict = Depends(require_user)):
    if symbol not in sm.INSTRUMENT_MAP:
        from ..core.errors import ApiError
        raise ApiError(40401, f"标的 {symbol} 不存在")
    series = sm.kline_series(symbol, period)
    if since:
        # since 边界：严格大于 since 的新 bar（同时间戳 bar 由客户端按服务端定义替换）
        series = [b for b in series if b["ts"] > since]
    return {"bars": series[:limit], "has_more": len(series) > limit}


@router.get("/close-quote")
def close_quote(market: str, symbol: str, user: dict = Depends(require_user)):
    if symbol not in sm.INSTRUMENT_MAP:
        from ..core.errors import ApiError
        raise ApiError(40401, f"标的 {symbol} 不存在")
    last, _ = _last_two(symbol)
    rng = random.Random(int(hashlib.sha256((symbol + ":quote:" + last["ts"]).encode()).hexdigest(), 16))
    px = last["c"]
    tick = max(px * 0.0002, 0.01)
    bids = [[round(px - tick * (i + 1), 2), int(1000 * (1 + rng.uniform(0, 3)))] for i in range(5)]
    asks = [[round(px + tick * (i + 1), 2), int(1000 * (1 + rng.uniform(0, 3)))] for i in range(5)]
    return {"bids": bids, "asks": asks, "ts": f"{last['ts']}T15:00:00"}


@router.get("/context")
def context(market: str, symbol: str, user: dict = Depends(require_user)):
    inst = sm.INSTRUMENT_MAP.get(symbol)
    if not inst:
        from ..core.errors import ApiError
        raise ApiError(40401, f"标的 {symbol} 不存在")
    last, prev = _last_two(symbol)
    rng = random.Random(int(hashlib.sha256((symbol + ":ctx:" + last["ts"]).encode()).hexdigest(), 16))
    chg = last["c"] / prev["c"] - 1
    groups = [
        {"topic": "risk", "items": [
            {"label": "20日波动率（合成）", "value": f"{rng.uniform(0.15, 0.45):.1%}"},
            {"label": "年内最大回撤（合成）", "value": f"{rng.uniform(0.1, 0.35):.1%}"},
        ]},
        {"topic": "events", "items": [
            {"label": "最近事件", "value": rng.choice(["季报披露", "指数调样", "无重大事件", "行业会议"])},
            {"label": "事件影响评估", "value": "低（合成标签，仅演示）"},
        ]},
        {"topic": "flows", "items": [
            {"label": "近5日资金净流（合成）", "value": f"{rng.uniform(-3, 3):.1f} 亿元"},
            {"label": "主力持仓变化（合成）", "value": f"{rng.uniform(-5, 5):+.1f}%"},
        ]},
        {"topic": "positions", "items": [
            {"label": "持仓量（合成）", "value": f"{int(rng.uniform(1, 5) * 10000)} 手"},
            {"label": "当日涨跌", "value": f"{chg:+.2%}"},
        ]},
    ]
    return {"ts": f"{last['ts']}T15:00:00", "partial": False, "groups": groups}
