"""market service (v3) — akshare real data + SQLite cache + synthetic fallback.

External routes are mounted at the FULL gateway path
(/quantApi/agent_quant/api/market/**) because the gateway forwards paths
verbatim; internal routes live under /int/** (X-Internal-Token).
"""
from __future__ import annotations

import bisect
import logging
import threading
from collections import Counter
from datetime import date, timedelta
from typing import Optional

from fastapi import Depends, FastAPI, Request

from qalib import config
from qalib import envelope as env
from qalib.envelope import (ApiError, CODE_BAD_PARAM, CODE_DATA_INSUFFICIENT,
                            CODE_NOT_FOUND, ok, page)
from qalib.jwt_auth import current_user, require_internal

from . import akshare_adapter as adapter
from . import synthetic as syn
from .cache import CACHE_START, MarketCache
from .models import BENCHMARK_SYMBOL, DATA_VERSIONS, FUTURES_DOMINANT

logger = logging.getLogger("market")

app = FastAPI(title="quant-astral market service")
app.add_exception_handler(ApiError, env.api_error_handler)
app.add_exception_handler(Exception, env.unhandled_error_handler)

cache = MarketCache()

EXT = config.API_PREFIX  # /quantApi/agent_quant/api
_PERIODS = ("1m", "5m", "15m", "60m", "1d", "1w", "1M")
_MINUTE_PERIODS = ("1m", "5m", "15m", "60m")


# ---------------- data-source helpers ----------------

def _mode() -> str:
    return (config.DATA_SOURCE or "auto").lower()


def _wants_real() -> bool:
    return _mode() in ("auto", "akshare")


def _meta_source(src: str) -> dict:
    return {"data_source": src, "data_version": DATA_VERSIONS[src]}


def classify(symbol: str) -> str:
    """asset_type for a symbol: built-in table first, then exchange conventions."""
    inst = syn.find_instrument(symbol)
    if inst:
        return inst["asset_type"]
    if symbol in FUTURES_DOMINANT:
        return "futures"
    if symbol == BENCHMARK_SYMBOL:
        return "index"
    if symbol.endswith(".SH"):
        return "etf" if symbol.startswith(("51", "52", "56", "58", "5")) else "stock"
    if symbol.endswith(".SZ"):
        return "etf" if symbol.startswith("15") else "stock"
    if "." not in symbol and symbol.isalpha():
        return "futures"
    return "stock"


def market_of(symbol: str) -> str:
    return "futures" if classify(symbol) == "futures" else "stock"


def _to_ak_code(symbol: str) -> str:
    return symbol.split(".")[0] if "." in symbol else symbol


# ---------------- instrument list ----------------

def _instrument_item(i: dict) -> dict:
    out = {k: i[k] for k in ("symbol", "name", "trading_code", "exchange", "market", "asset_type")}
    for k in ("dominant_id", "underlying_symbol", "contract_multiplier", "trading_hours"):
        if k in i:
            out[k] = i[k]
    return out


def _ak_stock_instruments() -> list[dict]:
    """Full A-share list from akshare, cached for the day; [] on failure."""
    key, day = "ak_stock_list", date.today().isoformat()
    cached = cache.meta_get_json(key)
    if cached and cached.get("day") == day:
        return cached.get("items", [])
    try:
        raw = adapter.stock_list() if _wants_real() else None
    except Exception as exc:  # never let a list failure break the request
        logger.warning("stock_list failed: %s", exc)
        raw = None
    items = []
    for r in raw or []:
        code = r["code"]
        suffix = ".SZ" if code.startswith(("0", "3")) else ".SH"
        items.append({"symbol": code + suffix, "name": r["name"], "trading_code": code,
                      "exchange": "SZSE" if suffix == ".SZ" else "SSE",
                      "market": "stock", "asset_type": "stock"})
    if items:
        cache.meta_set_json(key, {"day": day, "items": items})
    return items


def _ak_etf_instruments() -> list[dict]:
    """Full A-share ETF list from akshare (Sina), cached for the day."""
    key, day = "ak_etf_list", date.today().isoformat()
    cached = cache.meta_get_json(key)
    if cached and cached.get("day") == day:
        return cached.get("items", [])
    try:
        items = adapter.etf_list() if _wants_real() else None
    except Exception as exc:
        logger.warning("etf_list failed: %s", exc)
        items = None
    items = items or []
    if items:
        cache.meta_set_json(key, {"day": day, "items": items})
    return items


def _ak_futures_instruments() -> list[dict]:
    """Full domestic futures dominant contracts from akshare (Sina), cached for the day."""
    key, day = "ak_futures_list", date.today().isoformat()
    cached = cache.meta_get_json(key)
    if cached and cached.get("day") == day:
        return cached.get("items", [])
    try:
        items = adapter.futures_list() if _wants_real() else None
    except Exception as exc:
        logger.warning("futures_list failed: %s", exc)
        items = None
    items = items or []
    if items:
        cache.meta_set_json(key, {"day": day, "items": items})
    return items


def all_instruments() -> list[dict]:
    """akshare full A-shares + full ETFs + full domestic futures + built-ins (deduped)."""
    by_symbol: dict[str, dict] = {}
    # Put curated built-ins first so flagship ETFs/futures/bluechips appear at top
    for i in syn.INSTRUMENTS:
        by_symbol[i["symbol"]] = i
    for loader in (_ak_stock_instruments, _ak_etf_instruments, _ak_futures_instruments):
        for i in loader():
            if i["symbol"] not in by_symbol:
                by_symbol[i["symbol"]] = i
    return list(by_symbol.values())


def name_map() -> dict[str, str]:
    return {i["symbol"]: i["name"] for i in all_instruments()}


# ---------------- trading calendar ----------------

def trading_calendar() -> list[str]:
    key, day = "trade_calendar", date.today().isoformat()
    cached = cache.meta_get_json(key)
    if cached and cached.get("day") == day:
        return cached.get("days", [])
    try:
        days = adapter.trade_dates() if _wants_real() else None
    except Exception as exc:  # fall back to the weekend+holiday approximation
        logger.warning("trade_dates failed: %s", exc)
        days = None
    if not days:
        days = [d.isoformat() for d in syn.trading_days(CACHE_START, date.today())]
    else:
        days = [d for d in days if d >= CACHE_START.isoformat()]
    cache.meta_set_json(key, {"day": day, "days": days})
    return days


def push_back_warmup(start: date, warmup_days: int) -> date:
    """Move `start` back `warmup_days` trading days using the calendar."""
    if warmup_days <= 0:
        return start
    cal = trading_calendar()
    iso = start.isoformat()
    idx = bisect.bisect_left(cal, iso)
    if idx == 0:
        return start - timedelta(days=int(warmup_days * 1.5) + 2)
    return date.fromisoformat(cal[max(0, idx - warmup_days)])


# ---------------- real (akshare) daily bars ----------------

_fetch_locks: dict[str, threading.Lock] = {}
_fetch_locks_guard = threading.Lock()


def _symbol_lock(symbol: str) -> threading.Lock:
    with _fetch_locks_guard:
        if symbol not in _fetch_locks:
            _fetch_locks[symbol] = threading.Lock()
        return _fetch_locks[symbol]


def real_daily(symbol: str, start: date, end: date, *, bypass_cache: bool = False) -> Optional[tuple[list[dict], str]]:
    """Fetch daily bars via akshare (cache-first, single-flight per symbol).
    None -> caller falls back to synthetic."""
    if not _wants_real():
        return None
    if not bypass_cache:
        cached = cache.get_daily(symbol, start, end)
        if cached is not None:
            return cached
    # single-flight: concurrent requests for the same symbol collapse into one pull
    with _symbol_lock(symbol):
        if not bypass_cache:
            cached = cache.get_daily(symbol, start, end)  # re-check after wait
            if cached is not None:
                return cached
        atype = classify(symbol)
        bars = None
        try:
            if atype == "stock":
                bars = adapter.stock_daily(symbol, CACHE_START, date.today())
            elif atype == "etf":
                bars = adapter.etf_daily(symbol, CACHE_START, date.today())
            elif atype == "index":
                bars = adapter.index_daily("sh000001", CACHE_START, date.today())
            elif atype == "futures":
                bars = adapter.futures_daily(FUTURES_DOMINANT.get(symbol, symbol + "0"),
                                             CACHE_START, date.today())
        except Exception as exc:  # adapter must not raise, but belt-and-braces
            logger.warning("real_daily(%s) unexpected error: %s", symbol, exc)
            bars = None
        if not bars:
            return None
        cache.save_daily(symbol, bars, "akshare")
        lo, hi = start.isoformat(), end.isoformat()
        clipped = [b for b in bars if lo <= b["ts"] <= hi]
        return (clipped, "akshare") if clipped else None


def real_minute(symbol: str, period: str) -> Optional[tuple[list[dict], str]]:
    """Real minute bars for stocks, ETFs, and domestic futures via akshare."""
    if not _wants_real():
        return None
    atype = classify(symbol)
    try:
        if atype in ("stock", "etf"):
            bars = adapter.minute_bars(symbol, period)
        elif atype == "futures":
            dom = FUTURES_DOMINANT.get(symbol, symbol + "0")
            bars = adapter.futures_minute_bars(dom, period)
        else:
            bars = None
    except Exception as exc:
        logger.warning("real_minute(%s) failed: %s", symbol, exc)
        bars = None
    return (bars, "akshare") if bars else None


def _ensure_synthetic(symbol: str, seed_from_real: bool = True) -> None:
    if syn.find_instrument(symbol):
        return
    seed = 10.0
    if seed_from_real:
        got = real_daily(symbol, date.today() - timedelta(days=30), date.today())
        if got and got[0]:
            seed = got[0][-1]["c"]
    names = name_map()
    syn.register_dynamic(symbol, names.get(symbol, symbol), seed, classify(symbol))


def _synthetic_daily(symbol: str, start: date, end: date) -> list[dict]:
    _ensure_synthetic(symbol)
    if not syn.find_instrument(symbol):
        return []
    return syn.daily_range(symbol, start, end)


def daily_with_source(symbol: str, start: date, end: date) -> tuple[list[dict], str]:
    got = real_daily(symbol, start, end)
    if got:
        return got
    return _synthetic_daily(symbol, start, end), "synthetic"


def _require_symbol(symbol: str, market: Optional[str]) -> str:
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    if symbol != BENCHMARK_SYMBOL and not syn.find_instrument(symbol):
        # unknown symbols are only valid if present in the instrument list
        if symbol not in name_map():
            raise ApiError(CODE_NOT_FOUND, f"标的不存在: {symbol}")
    if market and market_of(symbol) != market:
        raise ApiError(CODE_NOT_FOUND, f"{symbol} 不属于市场 {market}")
    return symbol


# ---------------- health ----------------

@app.get("/healthz")
def healthz() -> dict:
    return {"status": "ok", "service": "market", "data_source": _mode(),
            "em_breaker": adapter.breaker.state()}


# ---------------- external routes (full gateway path + bare alias) ----------------

def _register_external(router_app):
    prefix_full = f"{EXT}/market"
    for path in ("/instruments", "/snapshot", "/intraday", "/klines", "/klines/updates",
                 "/close-quote", "/context"):
        handler = _EXT_HANDLERS[path]
        router_app.get(f"{prefix_full}{path}")(handler)
        router_app.get(f"/market{path}")(handler)


def ext_instruments(request: Request, market: Optional[str] = None, asset_type: Optional[str] = None,
                    q: str = "", offset: int = 0, limit: int = 20):
    current_user(request)
    limit = max(1, min(limit, 100))
    items = [_instrument_item(i) for i in all_instruments()
             if (not market or i["market"] == market)
             and (not asset_type or i["asset_type"] == asset_type)
             and (not q or q.upper() in i["symbol"].upper() or q in i["name"])]
    return ok(page(items[offset:offset + limit], len(items), offset, limit))


def ext_snapshot(request: Request, market: Optional[str] = None, symbol: str = "", refresh: bool = False):
    current_user(request)
    symbol = _require_symbol(symbol, market)
    got = real_daily(symbol, date.today() - timedelta(days=20), date.today(), bypass_cache=refresh)
    if got and len(got[0]) >= 1:
        bars, src = got
        last = bars[-1]
        prev = bars[-2] if len(bars) > 1 else bars[-1]
        names = name_map()
        data = {
            "symbol": symbol, "name": names.get(symbol, symbol), "market": market_of(symbol),
            "last": last["c"], "change": round(last["c"] - prev["c"], 3),
            "change_pct": round((last["c"] - prev["c"]) / prev["c"] * 100, 2) if prev["c"] else 0,
            "open": last["o"], "high": last["h"], "low": last["l"], "prev_close": prev["c"],
            "volume": last["v"], "amount": last["a"], "ts": f"{last['ts']}T15:00:00+08:00",
            "market_status": "closed",
        }
        if market_of(symbol) == "futures":
            data["settlement"] = round(last["c"] * 1.001, 2)
            data["open_interest"] = 180_000 + (hash(symbol) % 90_000)
        data.update(_meta_source(src))
        return ok(data)
    # synthetic fallback
    _ensure_synthetic(symbol)
    if syn.find_instrument(symbol):
        data = syn.snapshot(symbol)
        data.update(_meta_source("synthetic"))
        return ok(data)
    raise ApiError(CODE_DATA_INSUFFICIENT, f"{symbol} 无行情数据")


def _last_day_only(bars: list[dict]) -> list[dict]:
    """akshare minute endpoints return several recent days; keep the latest day."""
    if not bars:
        return bars
    last_day = bars[-1]["ts"][:10]
    return [b for b in bars if b["ts"].startswith(last_day)]


def ext_intraday(request: Request, market: Optional[str] = None, symbol: str = ""):
    current_user(request)
    symbol = _require_symbol(symbol, market)
    src = "synthetic"
    bars: Optional[list[dict]] = None
    got = real_minute(symbol, "1")
    if got:
        bars, src = _last_day_only(got[0]), got[1]
    if not bars:
        _ensure_synthetic(symbol)
        bars = syn.minute(symbol)
    if not bars:
        raise ApiError(CODE_DATA_INSUFFICIENT, f"{symbol} 无行情数据")
    if src == "synthetic":
        prev = syn.daily(symbol, count=2)
        prev_close = prev[0]["c"] if prev else None
    else:
        daily = real_daily(symbol, date.today() - timedelta(days=20), date.today())
        if daily and len(daily[0]) > 1:
            prev_close = daily[0][-2]["c"]
        elif daily and daily[0]:
            prev_close = daily[0][-1]["c"]
        else:
            _ensure_synthetic(symbol)
            pd_ = syn.daily(symbol, count=2)
            prev_close = pd_[0]["c"] if pd_ else None
    data = {"symbol": symbol, "trading_day": bars[0]["ts"][:10], "prev_close": prev_close,
            "bars": bars}
    data.update(_meta_source(src))
    return ok(data)


def _parse_end_date(end_date: Optional[str]) -> Optional[date]:
    if not end_date:
        return None
    s = end_date.replace("-", "")
    if len(s) != 8 or not s.isdigit():
        raise ApiError(CODE_BAD_PARAM, "end_date 格式应为 YYYYMMDD 或 YYYY-MM-DD")
    return date(int(s[:4]), int(s[4:6]), int(s[6:8]))


def ext_klines(request: Request, market: Optional[str] = None, symbol: str = "", period: str = "1d",
               limit: int = 250, before: Optional[str] = None, end_date: Optional[str] = None):
    current_user(request)
    symbol = _require_symbol(symbol, market)
    if period not in _PERIODS:
        raise ApiError(CODE_BAD_PARAM, f"period 必须是 {'|'.join(_PERIODS)}")
    limit = max(1, min(limit, 1000))
    end = _parse_end_date(end_date)
    src = "synthetic"
    if period in _MINUTE_PERIODS:
        # real minute bars (stocks/ETFs) with matching akshare period; futures stay synthetic
        got = real_minute(symbol, {"1m": "1", "5m": "5", "15m": "15", "60m": "60"}[period])
        if got:
            bars, src = got
            out = {"bars": bars[-limit:]}
        else:
            _ensure_synthetic(symbol)
            out = syn.klines(symbol, period, limit=limit)
    else:
        bars, src = daily_with_source(symbol, CACHE_START, end or date.today())
        if not bars:
            raise ApiError(CODE_DATA_INSUFFICIENT, f"{symbol} 无行情数据")
        if period == "1w":
            bars = syn._aggregate_week(bars)
        elif period == "1M":
            bars = syn._aggregate_month(bars)
        out = {"bars": bars}
    bars = out["bars"]
    if before:
        cut_idx = next((i for i, b in enumerate(bars) if b["ts"] >= before), None)
        bars = bars[:cut_idx] if cut_idx is not None else []
        bars = bars[-limit:]
        has_more = False
    else:
        has_more = len(bars) > limit
        if has_more:
            bars = bars[-limit:]
    data = {"symbol": symbol, "period": period, "bars": bars, "has_more": has_more,
            "next_before": bars[0]["ts"] if has_more and bars else None}
    data.update(_meta_source(src))
    return ok(data)


def ext_klines_updates(request: Request, market: Optional[str] = None, symbol: str = "",
                       period: str = "1d", since: Optional[str] = None, limit: int = 250):
    current_user(request)
    symbol = _require_symbol(symbol, market)
    if period not in _PERIODS:
        raise ApiError(CODE_BAD_PARAM, f"period 必须是 {'|'.join(_PERIODS)}")
    src = "synthetic"
    if period in _MINUTE_PERIODS:
        got = real_minute(symbol, {"1m": "1", "5m": "5", "15m": "15", "60m": "60"}[period])
        if got:
            out = {"bars": got[0]}
            src = got[1]
        else:
            _ensure_synthetic(symbol)
            out = syn.klines(symbol, period, limit=100000)
    else:
        bars, src = daily_with_source(symbol, CACHE_START, date.today())
        out = {"bars": bars}
    bars = [b for b in out["bars"] if since is None or b["ts"] > since]
    data = {"symbol": symbol, "period": period,
            "bars": bars[-max(1, min(limit, 1000)):], "since": since}
    data.update(_meta_source(src))
    return ok(data)


def ext_close_quote(request: Request, market: Optional[str] = None, symbol: str = ""):
    current_user(request)
    symbol = _require_symbol(symbol, market)
    _ensure_synthetic(symbol)
    data = syn.close_quote(symbol)
    # Re-anchor 5-level orderbook prices to the latest real akshare close when available
    got = real_daily(symbol, date.today() - timedelta(days=20), date.today()) if _wants_real() else None
    raw_close = (got[0][-1].get("c") or got[0][-1].get("close")) if (got and got[0]) else None
    if raw_close:
        real_last = float(raw_close)
        tick = 0.01 if real_last < 100 else 0.05
        asks = data.get("asks") or []
        bids = data.get("bids") or []
        for idx, row in enumerate(asks):
            p = round(real_last + tick * (idx + 1), 2)
            if isinstance(row, dict):
                row["price"] = p
            elif isinstance(row, list) and row:
                row[0] = p
        for idx, row in enumerate(bids):
            p = round(max(0.01, real_last - tick * (idx + 1)), 2)
            if isinstance(row, dict):
                row["price"] = p
            elif isinstance(row, list) and row:
                row[0] = p
        data["last"] = round(real_last, 2)
        data["ts"] = f"{got[0][-1]['ts']}T15:00:00+08:00"
        data.update(_meta_source(got[1]))
    else:
        data.update(_meta_source("synthetic"))
    return ok(data)


def ext_context(request: Request, market: Optional[str] = None, symbol: str = ""):
    current_user(request)
    symbol = _require_symbol(symbol, market)
    got = real_daily(symbol, date.today() - timedelta(days=380), date.today())
    if got and len(got[0]) >= 5:
        bars, src = got
        closes = [b["c"] for b in bars]
        vols = [b["v"] for b in bars]
        amts = [b.get("a", 0.0) for b in bars]
        last = bars[-1]
        hi_52w = max(b["h"] for b in bars)
        lo_52w = min(b["l"] for b in bars)
        ret_20 = ((closes[-1] / closes[-21]) - 1) * 100 if len(closes) > 20 and closes[-21] else 0.0
        ret_60 = ((closes[-1] / closes[-61]) - 1) * 100 if len(closes) > 60 and closes[-61] else 0.0
        rets = [(closes[i] / closes[i - 1] - 1) for i in range(max(1, len(closes) - 20), len(closes)) if closes[i - 1]]
        mean_r = sum(rets) / len(rets) if rets else 0.0
        vol_20 = ((sum((r - mean_r) ** 2 for r in rets) / max(1, len(rets))) ** 0.5) * (252 ** 0.5) * 100
        avg_amt_20 = sum(amts[-20:]) / min(20, len(amts)) if amts else 0.0
        avg_vol_20 = sum(vols[-20:]) / min(20, len(vols)) if vols else 0.0
        data = {
            "symbol": symbol,
            "groups": [
                {
                    "topic": "区间统计 (AKShare 真实行情)",
                    "items": [
                        {"label": "最新交易日", "value": str(last["ts"])[:10]},
                        {"label": "20日涨跌幅", "value": f"{ret_20:+.2f}%"},
                        {"label": "60日涨跌幅", "value": f"{ret_60:+.2f}%"},
                        {"label": "20日年化波动", "value": f"{vol_20:.2f}%"},
                    ],
                },
                {
                    "topic": "流动性与区间极值",
                    "items": [
                        {"label": "52周最高价", "value": f"{hi_52w:.2f}"},
                        {"label": "52周最低价", "value": f"{lo_52w:.2f}"},
                        {"label": "20日均成交额", "value": f"{avg_amt_20 / 1e8:.2f} 亿" if avg_amt_20 >= 1e7 else f"{avg_amt_20 / 1e4:.1f} 万"},
                        {"label": "20日均成交量", "value": f"{avg_vol_20 / 1e4:.1f} 万股"},
                    ],
                },
            ],
            **_meta_source(src),
        }
        return ok(data)
    _ensure_synthetic(symbol)
    data = syn.context(symbol)
    data.update(_meta_source("synthetic"))
    return ok(data)


_EXT_HANDLERS = {
    "/instruments": ext_instruments,
    "/snapshot": ext_snapshot,
    "/intraday": ext_intraday,
    "/klines": ext_klines,
    "/klines/updates": ext_klines_updates,
    "/close-quote": ext_close_quote,
    "/context": ext_context,
}

_register_external(app)


# ---------------- internal routes (/int/**, X-Internal-Token) ----------------

@app.post("/int/daily-range")
def int_daily_range(payload: dict, request: Request):
    require_internal(request)
    symbols = payload.get("symbols") or []
    if not isinstance(symbols, list) or not symbols:
        raise ApiError(CODE_BAD_PARAM, "symbols 必须是非空数组")
    try:
        start = date.fromisoformat(payload["start"])
        end = date.fromisoformat(payload["end"])
    except (KeyError, TypeError, ValueError):
        raise ApiError(CODE_BAD_PARAM, "start/end 必须是 YYYY-MM-DD")
    warmup = int(payload.get("warmup_days") or 0)
    start_eff = push_back_warmup(start, warmup)

    data: dict[str, list[dict]] = {}
    per_source: dict[str, str] = {}
    for sym in symbols:
        try:
            bars, src = daily_with_source(sym, start_eff, end)
        except ApiError:
            raise
        except Exception as exc:
            logger.warning("daily-range %s failed: %s", sym, exc)
            bars, src = [], "synthetic"
        data[sym] = bars
        per_source[sym] = src

    bench_src = None
    benchmark: list[dict] = []
    try:
        benchmark, bench_src = daily_with_source(BENCHMARK_SYMBOL, start_eff, end)
    except Exception as exc:
        logger.warning("daily-range benchmark failed: %s", exc)
    if bench_src:
        per_source[BENCHMARK_SYMBOL] = bench_src

    counts = Counter(per_source.values())
    majority = "akshare" if counts.get("akshare", 0) >= counts.get("synthetic", 0) else "synthetic"
    return ok({
        "start": start_eff.isoformat(), "end": end.isoformat(),
        "data": data,
        "benchmark": benchmark,
        "names": {s: name_map().get(s, s) for s in symbols},
        **_meta_source(majority),
        "per_symbol_source": per_source,
    })


@app.get("/int/instruments")
def int_instruments(request: Request, market: Optional[str] = None,
                    asset_type: Optional[str] = None):
    require_internal(request)
    items = [_instrument_item(i) for i in all_instruments()
             if (not market or i["market"] == market)
             and (not asset_type or i["asset_type"] == asset_type)]
    return ok({"items": items, "total": len(items),
               **_meta_source("akshare" if _ak_stock_instruments() else "synthetic")})


@app.get("/int/trading-days")
def int_trading_days(request: Request, start: Optional[str] = None, end: Optional[str] = None):
    require_internal(request)
    cal = trading_calendar()
    if start:
        cal = [d for d in cal if d >= start]
    if end:
        cal = [d for d in cal if d <= end]
    return ok(cal)


@app.get("/int/last-daily")
def int_last_daily(request: Request, symbol: str = ""):
    require_internal(request)
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    cached = cache.last_daily(symbol)
    if cached and _wants_real():
        bar, src = cached
        return ok({"symbol": symbol, "bar": bar, **_meta_source(src)})
    _ensure_synthetic(symbol)
    bars = syn.daily(symbol, count=1)
    if not bars:
        raise ApiError(CODE_DATA_INSUFFICIENT, f"{symbol} 无行情数据")
    return ok({"symbol": symbol, "bar": bars[-1], **_meta_source("synthetic")})


@app.post("/int/minute")
def int_minute(payload: dict, request: Request):
    require_internal(request)
    symbol = payload.get("symbol") or ""
    if not symbol:
        raise ApiError(CODE_BAD_PARAM, "symbol 必填")
    got = real_minute(symbol, "1")
    if got:
        bars, src = _last_day_only(got[0]), got[1]
    else:
        _ensure_synthetic(symbol)
        bars, src = syn.minute(symbol), "synthetic"
    return ok({"symbol": symbol, "bars": bars, **_meta_source(src)})


@app.get("/int/universe")
def int_universe(request: Request, pool: str = "hs300", limit: int = 50):
    """Constituent universe for factor analysis. HS300 from 中证指数官网
    (csindex — not EM, unaffected by push2 bans), cached per day; falls back to
    the built-in demo pool with a fallback flag."""
    require_internal(request)
    limit = max(1, min(limit, 300))
    if pool != "hs300":
        raise ApiError(CODE_BAD_PARAM, f"未知股票池: {pool}（当前支持 hs300）")
    key, day = f"universe:{pool}", date.today().isoformat()
    cached = cache.meta_get_json(key)
    if cached and cached.get("day") == day:
        items = cached.get("items", [])
        return ok({"pool": pool, "items": items[:limit], **_meta_source("akshare"),
                   "fallback": False})
    try:
        raw = adapter.hs300_constituents() if _wants_real() else None
    except Exception as exc:
        logger.warning("hs300_constituents failed: %s", exc)
        raw = None
    if raw:
        items = [{"symbol": (c["code"] + (".SZ" if c["code"].startswith(("0", "3")) else ".SH")),
                  "name": c["name"]} for c in raw]
        cache.meta_set_json(key, {"day": day, "items": items})
        return ok({"pool": pool, "items": items[:limit], **_meta_source("akshare"),
                   "fallback": False})
    # fallback: built-in demo pool (stocks only), clearly flagged
    demo = [{"symbol": i["symbol"], "name": i["name"]}
            for i in all_instruments() if i["asset_type"] == "stock"]
    return ok({"pool": pool, "items": demo[:limit], **_meta_source("synthetic"),
               "fallback": True, "fallback_reason": "csindex 拉取失败，回落内置演示池"})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=config.HOST, port=config.PORT_MARKET)
