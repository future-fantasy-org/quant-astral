"""Market data routes (contract §7.1) — thin wrappers over synthetic_market."""
from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter

from ..core import synthetic_market as mkt
from ..core.auth import UserDep
from ..core.envelope import CODE_BAD_PARAM, CODE_NOT_FOUND, ApiError, ok, page

router = APIRouter()

_PERIODS = ("1m", "5m", "15m", "60m", "1d", "1w", "1M")


def _instrument_item(i: dict) -> dict:
    out = {k: i[k] for k in ("symbol", "name", "trading_code", "exchange", "market", "asset_type")}
    for k in ("dominant_id", "underlying_symbol", "contract_multiplier", "trading_hours"):
        if k in i:
            out[k] = i[k]
    return out


@router.get("/market/instruments")
def instruments(user: dict = UserDep, market: Optional[str] = None, asset_type: Optional[str] = None,
                q: str = "", offset: int = 0, limit: int = 20):
    limit = max(1, min(limit, 100))
    items = [_instrument_item(i) for i in mkt.INSTRUMENTS
             if (not market or i["market"] == market)
             and (not asset_type or i["asset_type"] == asset_type)
             and (not q or q.upper() in i["symbol"].upper() or q in i["name"])]
    return ok(page(items[offset:offset + limit], len(items), offset, limit))


@router.get("/market/snapshot")
def snapshot(user: dict = UserDep, market: Optional[str] = None, symbol: str = ""):
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    data = mkt.snapshot(mkt.resolve_symbol(market or "stock", symbol))
    if market and data.get("market") != market:
        raise ApiError(CODE_NOT_FOUND, f"{symbol} 不属于市场 {market}")
    return ok(data)


@router.get("/market/intraday")
def intraday(user: dict = UserDep, market: Optional[str] = None, symbol: str = ""):
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    mkt.resolve_symbol(market or "stock", symbol)
    bars = mkt.minute(symbol)
    prev = mkt.daily(symbol, count=2)
    prev_close = prev[0]["c"] if len(prev) > 1 else (prev[0]["c"] if prev else None)
    return ok({"symbol": symbol, "trading_day": bars[0]["ts"][:10] if bars else None,
               "prev_close": prev_close, "bars": bars})


@router.get("/market/klines")
def klines(user: dict = UserDep, market: Optional[str] = None, symbol: str = "", period: str = "1d",
           limit: int = 250, before: Optional[str] = None, end_date: Optional[str] = None):
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    if period not in _PERIODS:
        raise ApiError(CODE_BAD_PARAM, f"period 必须是 {'|'.join(_PERIODS)}")
    mkt.resolve_symbol(market or "stock", symbol)
    limit = max(1, min(limit, 1000))
    end = None
    if end_date:
        end = date.fromisoformat(end_date.replace("-", "")[:4] + "-" + end_date.replace("-", "")[4:6] + "-" + end_date.replace("-", "")[6:8]) if len(end_date.replace("-", "")) == 8 else None
    out = mkt.klines(symbol, period, limit=limit + (1 if before else 0), before=None, end_date=end)
    bars = out["bars"]
    if before:
        # keep bars strictly older than `before`
        cut_idx = next((i for i, b in enumerate(bars) if b["ts"] >= before), None)
        bars = bars[:cut_idx] if cut_idx is not None else []
        bars = bars[-limit:]
    has_more = len(bars) == limit and len(out["bars"]) > limit
    return ok({"symbol": symbol, "period": period, "bars": bars,
               "has_more": has_more, "next_before": bars[0]["ts"] if has_more and bars else None})


@router.get("/market/klines/updates")
def klines_updates(user: dict = UserDep, market: Optional[str] = None, symbol: str = "",
                   period: str = "1d", since: Optional[str] = None, limit: int = 250):
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    if period not in _PERIODS:
        raise ApiError(CODE_BAD_PARAM, f"period 必须是 {'|'.join(_PERIODS)}")
    mkt.resolve_symbol(market or "stock", symbol)
    out = mkt.klines(symbol, period, limit=100000)
    bars = [b for b in out["bars"] if since is None or b["ts"] > since]
    return ok({"symbol": symbol, "period": period, "bars": bars[-max(1, min(limit, 1000)):], "since": since})


@router.get("/market/close-quote")
def close_quote(user: dict = UserDep, market: Optional[str] = None, symbol: str = ""):
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    return ok(mkt.close_quote(mkt.resolve_symbol(market or "stock", symbol)))


@router.get("/market/context")
def market_context(user: dict = UserDep, market: Optional[str] = None, symbol: str = ""):
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    return ok(mkt.context(mkt.resolve_symbol(market or "stock", symbol)))
