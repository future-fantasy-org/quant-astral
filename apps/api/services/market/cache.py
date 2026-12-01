"""market service: SQLite cache for daily bars, trading calendar, instrument list.

Strategy (deliberately simple, per architecture-v3 §2/ADR-5):
- First request for a symbol each day pulls the full range 2018-01-01..today
  from akshare into daily_cache and records fetched_at.
- Later requests the same day are served from cache.
- If the last fetch is older than 30 minutes (intraday tail refresh), the tail
  is re-pulled by the caller (we just report the cache as stale so the adapter
  re-fetches the full range and upserts).
"""
from __future__ import annotations

import json
import threading
from datetime import date, datetime, timedelta
from typing import Optional

from qalib.config import MARKET_DB
from qalib.db import Database

from .models import SCHEMA

CACHE_START = date(2018, 1, 1)
TAIL_REFRESH_MINUTES = 5


def _now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


class MarketCache:
    def __init__(self, path: Optional[str] = None):
        self.db = Database(path or MARKET_DB)
        self.db.init(SCHEMA)
        self._lock = threading.Lock()

    # ---------- daily bars ----------

    def fetched_at(self, symbol: str) -> Optional[datetime]:
        v = self.meta_get(f"fetched:{symbol}")
        if not v:
            # fall back to the newest row's fetched_at
            v = self.db.val("SELECT MAX(fetched_at) FROM daily_cache WHERE symbol = ?", (symbol,))
        try:
            return datetime.fromisoformat(v) if v else None
        except ValueError:
            return None

    def is_fresh(self, symbol: str) -> bool:
        """Cached data can be served without re-pulling akshare.

        - Stale across calendar days.
        - On the same day, if now >= 15:15 and last fetch was before 15:15, force
          one post-close refresh so today's closing bar is pulled.
        - Otherwise fresh for TAIL_REFRESH_MINUTES (5m) during trading, or until
          end of day once fetched after 15:15.
        """
        fa = self.fetched_at(symbol)
        if fa is None:
            return False
        now = datetime.now()
        if fa.date() < now.date():
            return False
        close_cutoff = now.replace(hour=15, minute=15, second=0, microsecond=0)
        if now >= close_cutoff:
            if fa < close_cutoff:
                return False
            return True
        return (now - fa) < timedelta(minutes=TAIL_REFRESH_MINUTES)

    def get_daily(self, symbol: str, start: Optional[date] = None, end: Optional[date] = None,
                  force: bool = False) -> Optional[tuple[list[dict], str]]:
        """Return (bars, source) from cache, or None when a re-pull is needed."""
        if not force and not self.is_fresh(symbol):
            return None
        rows = self.db.all(
            "SELECT ts, o, h, l, c, v, a, source FROM daily_cache "
            "WHERE symbol = ? AND ts >= ? AND ts <= ? ORDER BY ts",
            (symbol, (start or CACHE_START).isoformat(), (end or date.today()).isoformat()),
        )
        if not rows:
            return None
        return (
            [{"ts": r["ts"], "o": r["o"], "h": r["h"], "l": r["l"], "c": r["c"],
              "v": r["v"], "a": r["a"]} for r in rows],
            rows[0]["source"] or "akshare",
        )

    def save_daily(self, symbol: str, bars: list[dict], source: str = "akshare") -> None:
        if not bars:
            return
        now = _now_iso()
        with self._lock:
            with self.db.tx() as c:
                c.executemany(
                    "INSERT INTO daily_cache (symbol, ts, o, h, l, c, v, a, source, fetched_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT(symbol, ts) DO UPDATE SET "
                    "o=excluded.o, h=excluded.h, l=excluded.l, c=excluded.c, v=excluded.v, "
                    "a=excluded.a, source=excluded.source, fetched_at=excluded.fetched_at",
                    [(symbol, b["ts"], b["o"], b["h"], b["l"], b["c"], b["v"], b["a"], source, now)
                     for b in bars],
                )
        self.meta_set(f"fetched:{symbol}", now)

    def last_daily(self, symbol: str) -> Optional[tuple[dict, str]]:
        r = self.db.one(
            "SELECT ts, o, h, l, c, v, a, source FROM daily_cache "
            "WHERE symbol = ? ORDER BY ts DESC LIMIT 1", (symbol,))
        if not r:
            return None
        return ({"ts": r["ts"], "o": r["o"], "h": r["h"], "l": r["l"], "c": r["c"],
                 "v": r["v"], "a": r["a"]}, r["source"] or "akshare")

    # ---------- meta (calendar, instrument list, pull markers) ----------

    def meta_get(self, key: str) -> Optional[str]:
        return self.db.val("SELECT value FROM meta WHERE key = ?", (key,))

    def meta_set(self, key: str, value: str) -> None:
        with self._lock:
            with self.db.tx() as c:
                c.execute(
                    "INSERT INTO meta (key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))

    def meta_get_json(self, key: str):
        v = self.meta_get(key)
        if v is None:
            return None
        try:
            return json.loads(v)
        except (TypeError, ValueError):
            return None

    def meta_set_json(self, key: str, value) -> None:
        self.meta_set(key, json.dumps(value, ensure_ascii=False))
