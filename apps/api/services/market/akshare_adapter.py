"""market service: akshare adapter (1.20.x API names).

Every call runs in a thread pool with a hard timeout (config.AKSHARE_TIMEOUT)
and swallows all exceptions — any failure returns None so the caller falls back
to synthetic data. Nothing here may raise.
"""
from __future__ import annotations

import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from typing import Any, Optional

from qalib.config import AKSHARE_TIMEOUT

logger = logging.getLogger("market.akshare")

# 1.20.x renames: old name -> candidate new names (first existing wins)
_RENAME_FALLBACKS: dict[str, tuple[str, ...]] = {
    "stock_zh_a_hist_em": ("stock_zh_a_hist_em", "stock_zh_a_hist"),
    "index_zh_daily_em": ("index_zh_daily_em", "index_zh_a_hist"),
    "futures_main_sina": ("futures_main_sina",),
    "futures_zh_daily_sina": ("futures_zh_daily_sina",),
    "fund_etf_hist_em": ("fund_etf_hist_em", "fund_etf_hist_sina"),
    "stock_info_a_code_name": ("stock_info_a_code_name",),
    "tool_trade_date_hist_sina": ("tool_trade_date_hist_sina", "tool_trade_date_hist"),
}

# bar field -> candidate dataframe column names (Chinese em / english sina)
_COL_NAMES = {
    "ts": ("日期", "date", "trade_date"),
    "o": ("开盘", "开盘价", "open"),
    "h": ("最高", "最高价", "high"),
    "l": ("最低", "最低价", "low"),
    "c": ("收盘", "收盘价", "close"),
    "v": ("成交量", "volume", "vol"),
    "a": ("成交额", "amount", "turnover"),
}

_POOL = ThreadPoolExecutor(max_workers=4)


def _resolve(ak: Any, name: str):
    for cand in _RENAME_FALLBACKS.get(name, (name,)):
        fn = getattr(ak, cand, None)
        if fn is not None:
            return fn
    return None


def _call(name: str, timeout: Optional[float] = None, **kwargs) -> Any:
    """Run an akshare function in the pool with a timeout. Returns df or None."""
    try:
        import akshare as ak
    except Exception as exc:  # pragma: no cover - akshare is installed in repo venv
        logger.warning("akshare import failed: %s", exc)
        return None
    fn = _resolve(ak, name)
    if fn is None:
        logger.warning("akshare has no function %s", name)
        return None
    try:
        fut = _POOL.submit(fn, **kwargs)
        return fut.result(timeout=timeout or AKSHARE_TIMEOUT)
    except Exception as exc:
        logger.warning("akshare %s(%s) failed: %s", name, kwargs, exc)
        return None


def _map_bars(df: Any, *, volume_x100: bool = False) -> Optional[list[dict]]:
    """Map an akshare dataframe to [{ts,o,h,l,c,v,a}], sorted by ts."""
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
            ts = str(row[idx["ts"]])[:10]
            o = float(row[idx["o"]]) if "o" in idx else float(row[idx["c"]])
            h = float(row[idx["h"]]) if "h" in idx else o
            l = float(row[idx["l"]]) if "l" in idx else o
            c = float(row[idx["c"]])
            v = float(row[idx["v"]]) if "v" in idx else 0.0
            a = float(row[idx["a"]]) if "a" in idx else v * c
            ts = ts.replace("/", "-").replace("-", "-", 1)
            # normalize possible YYYYMMDD
            if len(ts) == 8 and ts.isdigit():
                ts = f"{ts[:4]}-{ts[4:6]}-{ts[6:8]}"
            if volume_x100:
                v = v * 100  # 手 -> 股
            bars.append({"ts": ts, "o": o, "h": h, "l": l, "c": c,
                         "v": int(v), "a": round(a, 2)})
        except (TypeError, ValueError, KeyError):
            continue
    bars.sort(key=lambda b: b["ts"])
    return bars or None


def _ymd(d: date) -> str:
    return d.strftime("%Y%m%d")


# ---------------- public adapter functions ----------------

def stock_daily(code6: str, start: date, end: date) -> Optional[list[dict]]:
    df = _call("stock_zh_a_hist_em", symbol=code6, period="daily",
               start_date=_ymd(start), end_date=_ymd(end), adjust="qfq")
    return _map_bars(df, volume_x100=True)


def etf_daily(code6: str, start: date, end: date) -> Optional[list[dict]]:
    df = _call("fund_etf_hist_em", symbol=code6, period="daily",
               start_date=_ymd(start), end_date=_ymd(end), adjust="qfq")
    return _map_bars(df, volume_x100=True)


def index_daily(symbol: str = "sh000001", start: Optional[date] = None,
                end: Optional[date] = None) -> Optional[list[dict]]:
    df = _call("index_zh_daily_em", symbol=symbol)
    bars = _map_bars(df)
    if bars is None:
        return None
    if start:
        bars = [b for b in bars if b["ts"] >= start.isoformat()]
    if end:
        bars = [b for b in bars if b["ts"] <= end.isoformat()]
    return bars or None


def futures_daily(dominant_code: str, start: Optional[date] = None,
                  end: Optional[date] = None) -> Optional[list[dict]]:
    """dominant_code like 'RB0'. Try futures_main_sina then futures_zh_daily_sina."""
    for fn in ("futures_main_sina", "futures_zh_daily_sina"):
        df = _call(fn, symbol=dominant_code)
        bars = _map_bars(df)
        if bars:
            if start:
                bars = [b for b in bars if b["ts"] >= start.isoformat()]
            if end:
                bars = [b for b in bars if b["ts"] <= end.isoformat()]
            if bars:
                return bars
    return None


def stock_list() -> Optional[list[dict]]:
    """Full A-share code+name list: [{symbol, name}] with bare 6-digit codes."""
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
