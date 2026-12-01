"""market service: akshare adapter (1.20.x API names).

P0 protections (lead task, 2026-11-16):
- EM circuit breaker: process-wide singleton. After N consecutive rate-limit
  errors from 东方财富 push2 endpoints, ALL em-sourced calls are skipped for
  QA_EM_BAN_SECONDS (default 1800) so we stop prolonging the IP ban; after the
  window a single probe request must succeed before full recovery.
- Global throttle: every akshare network call goes through one lock with a
  minimum interval (QA_AKSHARE_MIN_INTERVAL, default 0.4s); rate-limit errors
  add an extra cooldown before the next network call.

P1: sina fallbacks (stock_zh_a_daily / stock_zh_index_daily / fund_etf_hist_sina)
keep real data available during an EM ban — still labeled data_source "akshare".

Every call swallows all exceptions — any failure returns None so the caller
falls back to synthetic data. Nothing here may raise.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from typing import Any, Callable, Optional

from qalib.config import AKSHARE_TIMEOUT

logger = logging.getLogger("market.akshare")

EM_BAN_SECONDS = float(os.getenv("QA_EM_BAN_SECONDS", "1800"))
MIN_INTERVAL = float(os.getenv("QA_AKSHARE_MIN_INTERVAL", "0.4"))
RATE_LIMIT_COOLDOWN = float(os.getenv("QA_AKSHARE_RL_COOLDOWN", "5"))
BREAKER_THRESHOLD = int(os.getenv("QA_EM_BREAKER_THRESHOLD", "5"))

# 1.20.x renames: old name -> candidate new names (first existing wins)
_RENAME_FALLBACKS: dict[str, tuple[str, ...]] = {
    "stock_zh_a_hist_em": ("stock_zh_a_hist_em", "stock_zh_a_hist"),
    "index_zh_daily_em": ("index_zh_daily_em", "index_zh_a_hist"),
    "futures_main_sina": ("futures_main_sina",),
    "futures_zh_daily_sina": ("futures_zh_daily_sina",),
    "fund_etf_hist_em": ("fund_etf_hist_em", "fund_etf_hist_sina"),
    "stock_info_a_code_name": ("stock_info_a_code_name",),
    "tool_trade_date_hist_sina": ("tool_trade_date_hist_sina", "tool_trade_date_hist"),
    "stock_zh_a_hist_sina": ("stock_zh_a_hist_sina", "stock_zh_a_daily"),
    "stock_zh_a_hist_tx": ("stock_zh_a_hist_tx",),
    "index_zh_daily_sina": ("index_zh_daily_sina", "stock_zh_index_daily", "index_zh_daily_em"),
    "index_zh_daily_tx": ("index_zh_daily_tx",),
    "stock_zh_a_hist_min_em": ("stock_zh_a_hist_min_em", "stock_zh_a_minute_em"),
    "stock_zh_a_hist_min_sina": ("stock_zh_a_hist_min_sina", "stock_zh_a_minute"),
    "fund_etf_category_sina": ("fund_etf_category_sina",),
    "futures_display_main_sina": ("futures_display_main_sina",),
    "futures_zh_min_sina": ("futures_zh_min_sina", "futures_zh_minute_sina"),
    "index_stock_cons_csindex": ("index_stock_cons_csindex",),
}

# bar field -> candidate dataframe column names (Chinese em / english sina)
_COL_NAMES = {
    "ts": ("日期", "date", "trade_date", "day", "datetime"),
    "o": ("开盘", "开盘价", "open"),
    "h": ("最高", "最高价", "high"),
    "l": ("最低", "最低价", "low"),
    "c": ("收盘", "收盘价", "close"),
    "v": ("成交量", "volume", "vol"),
    "a": ("成交额", "amount", "turnover"),
}

_POOL = ThreadPoolExecutor(max_workers=4)


# ---------------- P0: EM circuit breaker ----------------

def _is_em(name: str) -> bool:
    return name.endswith("_em") or "_em_" in name


def _is_rate_limit(exc: BaseException) -> bool:
    msg = str(exc)
    return ("push2" in msg or "限流" in msg or "东方财富" in msg
            or "东财" in msg or "too many" in msg.lower())


class EmBreaker:
    """Process-wide breaker for 东方财富 push2 endpoints."""

    def __init__(self, threshold: int = BREAKER_THRESHOLD, ban_seconds: float = EM_BAN_SECONDS):
        self._lock = threading.Lock()
        self._consecutive = 0
        self._banned_until = 0.0
        self._probing = False
        self.threshold = threshold
        self.ban_seconds = ban_seconds

    def is_banned(self) -> bool:
        with self._lock:
            if time.time() < self._banned_until:
                return True
            if self._banned_until and not self._probing:
                # window expired: allow exactly one probe request
                self._probing = True
                logger.info("EM breaker window expired — probing one request")
            return False

    def record(self, *, ok: bool, rate_limited: bool) -> None:
        with self._lock:
            self._probing = False
            if ok:
                if self._banned_until:
                    logger.info("EM breaker recovered")
                self._consecutive = 0
                self._banned_until = 0.0
                return
            if rate_limited:
                self._consecutive += 1
                if self._consecutive >= self.threshold or self._banned_until:
                    self._banned_until = time.time() + self.ban_seconds
                    logger.warning(
                        "EM breaker OPEN: %d consecutive rate-limit errors, "
                        "banning em sources for %.0fs", self._consecutive, self.ban_seconds)
            else:
                # non-rate-limit failure does not extend the ban
                self._consecutive = 0

    def state(self) -> dict:
        with self._lock:
            return {"banned": time.time() < self._banned_until,
                    "banned_for_s": max(0.0, self._banned_until - time.time()),
                    "consecutive_rate_limits": self._consecutive}


breaker = EmBreaker()


# ---------------- P0: global throttle ----------------

class _Throttle:
    def __init__(self, min_interval: float = MIN_INTERVAL):
        self._lock = threading.Lock()
        self._next_ok = 0.0
        self.min_interval = min_interval

    def wait(self) -> None:
        with self._lock:
            now = time.time()
            wait = self._next_ok - now
            self._next_ok = max(now, self._next_ok) + self.min_interval
        if wait > 0:
            time.sleep(wait)

    def penalize(self, seconds: float) -> None:
        with self._lock:
            self._next_ok = max(self._next_ok, time.time() + seconds)


throttle = _Throttle()


def _resolve(ak: Any, name: str) -> Optional[Callable]:
    for cand in _RENAME_FALLBACKS.get(name, (name,)):
        fn = getattr(ak, cand, None)
        if fn is not None:
            return fn
    return None


def _run_with_timeout(fn: Callable, kwargs: dict, timeout: float) -> Any:
    """Indirection seam (also monkeypatched in tests). Runs fn in the pool."""
    fut = _POOL.submit(fn, **kwargs)
    return fut.result(timeout=timeout)


def _call(name: str, timeout: Optional[float] = None, **kwargs) -> Any:
    """Run an akshare function with breaker + throttle + timeout. df or None."""
    try:
        import akshare as ak
    except Exception as exc:  # pragma: no cover - akshare is installed in repo venv
        logger.warning("akshare import failed: %s", exc)
        return None
    fn = _resolve(ak, name)
    if fn is None:
        logger.warning("akshare has no function %s", name)
        return None
    if _is_em(name) and breaker.is_banned():
        logger.info("EM breaker open — skipping %s", name)
        return None
    throttle.wait()
    try:
        result = _run_with_timeout(fn, kwargs, timeout or AKSHARE_TIMEOUT)
    except Exception as exc:
        rl = _is_rate_limit(exc)
        breaker.record(ok=False, rate_limited=rl)
        if rl:
            throttle.penalize(RATE_LIMIT_COOLDOWN)
            logger.warning("akshare %s rate-limited: %s", name, str(exc)[:120])
        else:
            logger.warning("akshare %s(%s) failed: %s", name, kwargs, exc)
        return None
    breaker.record(ok=True, rate_limited=False)
    return result


# ---------------- dataframe mapping ----------------

def _map_bars(df: Any, *, volume_x100: bool = False, estimate_amount: bool = False
              ) -> Optional[list[dict]]:
    """Map a daily/minute dataframe to [{ts,o,h,l,c,v,a}]."""
    if df is None or getattr(df, "empty", True):
        return None
    cols = list(df.columns)
    idx = {}
    for field, names in _COL_NAMES.items():
        for n in names:
            if n in cols:
                idx[field] = n
                break
    if "ts" not in idx or "c" not in idx:
        return None
    bars = []
    for _, row in df.iterrows():
        try:
            ts = str(row[idx["ts"]])[:19].strip()
            o = float(row[idx["o"]]) if "o" in idx else float(row[idx["c"]])
            h = float(row[idx["h"]]) if "h" in idx else o
            l = float(row[idx["l"]]) if "l" in idx else o
            c = float(row[idx["c"]])
            v = float(row[idx["v"]]) if "v" in idx else 0.0
            if "a" in idx:
                a = float(row[idx["a"]])
            elif estimate_amount:
                a = v * c  # sina daily has no amount — estimate, keep flag upstream
            else:
                a = v * c
            ts = ts.replace("/", "-")
            if len(ts) == 8 and ts.isdigit():  # YYYYMMDD daily
                ts = f"{ts[:4]}-{ts[4:6]}-{ts[6:8]}"
            ts = ts.replace(" ", "T")  # minute bars: 'YYYY-MM-DD HH:MM:SS'
            if volume_x100:
                v = v * 100  # 手 -> 股
            bars.append({"ts": ts, "o": o, "h": h, "l": l, "c": c,
                         "v": int(v), "a": round(a, 2)})
        except (TypeError, ValueError, KeyError):
            continue
    bars.sort(key=lambda b: b["ts"])
    return bars or None


def _clip(bars: list[dict], start: Optional[date], end: Optional[date]) -> list[dict]:
    if start:
        bars = [b for b in bars if b["ts"] >= start.isoformat()]
    if end:
        bars = [b for b in bars if b["ts"] <= end.isoformat() + "T23:59:59"]
    return bars


def _ymd(d: date) -> str:
    return d.strftime("%Y%m%d")


def _sina_symbol(symbol: str) -> str:
    """'600519.SH' -> 'sh600519'; '000001.SZ' -> 'sz000001'."""
    code = symbol.split(".")[0] if "." in symbol else symbol
    return ("sz" if symbol.endswith(".SZ") else "sh") + code


def _prefer_sina() -> bool:
    return os.getenv("QA_AKSHARE_PREFER_SINA", "0").strip().lower() in ("1", "true", "yes")


# ---------------- public adapter functions (daily) ----------------

def stock_daily(symbol: str, start: date, end: date) -> Optional[list[dict]]:
    """symbol like '600519.SH'. Supports Sina/Tencent/EM real akshare sources."""
    code6 = symbol.split(".")[0]
    sina_sym = _sina_symbol(symbol)

    def try_sina() -> Optional[list[dict]]:
        df = _call("stock_zh_a_hist_sina", symbol=sina_sym, start_date="20100101",
                   end_date=_ymd(end), adjust="qfq")
        bars = _map_bars(df, estimate_amount=True)
        return _clip(bars, start, end) if bars else None

    def try_tx() -> Optional[list[dict]]:
        df = _call("stock_zh_a_hist_tx", symbol=sina_sym, start_date=_ymd(start),
                   end_date=_ymd(end), adjust="qfq")
        bars = _map_bars(df, estimate_amount=True)
        return _clip(bars, start, end) if bars else None

    def try_em() -> Optional[list[dict]]:
        df = _call("stock_zh_a_hist_em", symbol=code6, period="daily",
                   start_date=_ymd(start), end_date=_ymd(end), adjust="qfq")
        return _map_bars(df, volume_x100=True)

    order = (try_sina, try_tx, try_em) if _prefer_sina() else (try_em, try_sina, try_tx)
    for fn in order:
        bars = fn()
        if bars:
            return bars
    return None


def etf_daily(symbol: str, start: date, end: date) -> Optional[list[dict]]:
    code6 = symbol.split(".")[0]
    sina_sym = _sina_symbol(symbol)

    def try_sina() -> Optional[list[dict]]:
        df = _call("fund_etf_hist_sina", symbol=sina_sym)
        bars = _map_bars(df, estimate_amount=True)
        return _clip(bars, start, end) if bars else None

    def try_em() -> Optional[list[dict]]:
        df = _call("fund_etf_hist_em", symbol=code6, period="daily",
                   start_date=_ymd(start), end_date=_ymd(end), adjust="qfq")
        return _map_bars(df, volume_x100=True)

    order = (try_sina, try_em) if _prefer_sina() else (try_em, try_sina)
    for fn in order:
        bars = fn()
        if bars:
            return bars
    return None


def index_daily(symbol: str = "sh000001", start: Optional[date] = None,
                end: Optional[date] = None) -> Optional[list[dict]]:
    def try_sina() -> Optional[list[dict]]:
        df = _call("index_zh_daily_sina", symbol=symbol)
        return _map_bars(df, estimate_amount=True)

    def try_tx() -> Optional[list[dict]]:
        df = _call("index_zh_daily_tx", symbol=symbol)
        return _map_bars(df, estimate_amount=True)

    def try_em() -> Optional[list[dict]]:
        df = _call("index_zh_daily_em", symbol=symbol)
        return _map_bars(df)

    order = (try_sina, try_tx, try_em) if _prefer_sina() else (try_em, try_sina, try_tx)
    for fn in order:
        bars = fn()
        if bars:
            clipped = _clip(bars, start, end)
            if clipped:
                return clipped
    return None


def futures_daily(dominant_code: str, start: Optional[date] = None,
                  end: Optional[date] = None) -> Optional[list[dict]]:
    """dominant_code like 'RB0'. Try futures_main_sina then futures_zh_daily_sina."""
    for fn in ("futures_main_sina", "futures_zh_daily_sina"):
        df = _call(fn, symbol=dominant_code)
        bars = _map_bars(df)
        if bars:
            bars = _clip(bars, start, end)
            if bars:
                return bars
    return None


# ---------------- P2: minute bars ----------------

def minute_bars(symbol: str, period: str = "1") -> Optional[list[dict]]:
    """Real minute bars for a stock/ETF. period in 1|5|15|30|60."""
    sina_sym = _sina_symbol(symbol)

    def try_sina() -> Optional[list[dict]]:
        df = _call("stock_zh_a_hist_min_sina", symbol=sina_sym, period=period)
        return _map_bars(df, estimate_amount=True)

    def try_em() -> Optional[list[dict]]:
        df = _call("stock_zh_a_hist_min_em", symbol=symbol, period=period)
        return _map_bars(df, estimate_amount=True)

    order = (try_sina, try_em) if _prefer_sina() else (try_em, try_sina)
    for fn in order:
        bars = fn()
        if bars:
            return bars
    return None


def futures_minute_bars(dominant_code: str, period: str = "1") -> Optional[list[dict]]:
    """Real minute bars for domestic futures dominant contracts via Sina (1|5|15|30|60)."""
    df = _call("futures_zh_min_sina", symbol=dominant_code, period=period)
    return _map_bars(df, estimate_amount=True)


# ---------------- lists / calendar / universe ----------------

def etf_list() -> Optional[list[dict]]:
    """Full A-share ETF list from Sina via akshare (~900+ ETFs)."""
    df = _call("fund_etf_category_sina", symbol="ETF基金")
    if df is None or getattr(df, "empty", True):
        return None
    cols = list(df.columns)
    scode = next((c for c in ("代码", "code", "symbol") if c in cols), None)
    sname = next((c for c in ("名称", "name") if c in cols), None)
    if not scode:
        return None
    out = []
    for _, row in df.iterrows():
        try:
            raw = str(row[scode]).strip().lower()
            if raw.startswith("sh"):
                code6, suffix, exch = raw[2:].zfill(6), ".SH", "SSE"
            elif raw.startswith("sz"):
                code6, suffix, exch = raw[2:].zfill(6), ".SZ", "SZSE"
            else:
                code6 = raw.zfill(6)
                suffix = ".SZ" if code6.startswith("15") else ".SH"
                exch = "SZSE" if suffix == ".SZ" else "SSE"
            out.append({
                "symbol": code6 + suffix,
                "name": str(row[sname]).strip() if sname else code6,
                "trading_code": code6,
                "exchange": exch,
                "market": "stock",
                "asset_type": "etf",
            })
        except Exception:
            continue
    return out or None


def futures_list() -> Optional[list[dict]]:
    """Full domestic futures dominant contracts from Sina via akshare (~80+ contracts)."""
    df = _call("futures_display_main_sina")
    if df is None or getattr(df, "empty", True):
        return None
    cols = list(df.columns)
    scode = next((c for c in ("symbol", "代码") if c in cols), None)
    sname = next((c for c in ("name", "名称") if c in cols), None)
    sexch = next((c for c in ("exchange", "交易所") if c in cols), None)
    if not scode:
        return None
    out = []
    for _, row in df.iterrows():
        try:
            dom = str(row[scode]).strip().upper()
            if not dom:
                continue
            base = dom[:-1] if dom.endswith("0") and len(dom) > 1 else dom
            exch = str(row[sexch]).strip().upper() if sexch else "SHFE"
            name = str(row[sname]).strip() if sname else base
            out.append({
                "symbol": base,
                "name": name,
                "trading_code": dom,
                "dominant_id": dom,
                "exchange": exch,
                "market": "futures",
                "asset_type": "futures",
            })
        except Exception:
            continue
    return out or None

def stock_list() -> Optional[list[dict]]:
    """Full A-share code+name list: [{code, name}] with bare 6-digit codes."""
    df = _call("stock_info_a_code_name")
    if df is None or getattr(df, "empty", True):
        return None
    cols = list(df.columns)
    scode = next((c for c in ("code", "symbol", "代码") if c in cols), None)
    sname = next((c for c in ("name", "名称") if c in cols), None)
    if not scode:
        return None
    out = []
    for _, row in df.iterrows():
        try:
            out.append({"code": str(row[scode]).zfill(6), "name": str(row[sname]) if sname else ""})
        except Exception:
            continue
    return out or None


def trade_dates() -> Optional[list[str]]:
    """Trading calendar as ['YYYY-MM-DD', ...] (dates only, past+future)."""
    df = _call("tool_trade_date_hist_sina", timeout=AKSHARE_TIMEOUT)
    if df is None or getattr(df, "empty", True):
        return None
    col = next((c for c in df.columns if "date" in str(c).lower() or "日期" in str(c)), None)
    if col is None:
        return None
    out = []
    for v in df[col]:
        try:
            out.append(str(v)[:10])
        except Exception:
            continue
    return sorted(set(out)) or None


def hs300_constituents() -> Optional[list[dict]]:
    """HS300 constituents from 中证指数官网 (not EM — unaffected by push2 bans)."""
    df = _call("index_stock_cons_csindex", symbol="000300")
    if df is None or getattr(df, "empty", True):
        return None
    cols = list(df.columns)
    scode = next((c for c in cols if "成分券代码" in str(c)), None) \
        or next((c for c in ("code", "symbol", "代码") if c in cols), None)
    sname = next((c for c in cols if "成分券名称" in str(c)), None) \
        or next((c for c in ("name", "名称") if c in cols), None)
    if not scode:
        return None
    out = []
    for _, row in df.iterrows():
        try:
            out.append({"code": str(row[scode]).zfill(6), "name": str(row[sname]) if sname else ""})
        except Exception:
            continue
    return out or None
