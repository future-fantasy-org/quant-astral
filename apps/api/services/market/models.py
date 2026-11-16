"""market service: schema + seed data."""
from __future__ import annotations

SCHEMA = """
CREATE TABLE IF NOT EXISTS daily_cache (
    symbol TEXT NOT NULL,
    ts TEXT NOT NULL,
    o REAL, h REAL, l REAL, c REAL,
    v INTEGER, a REAL,
    source TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (symbol, ts)
);
CREATE INDEX IF NOT EXISTS idx_daily_cache_symbol ON daily_cache(symbol, ts);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""

# Built-in instrument list is shared with synthetic.py (INSTRUMENTS). Seed is
# lazy: meta/daily_cache start empty; the calendar and instrument list are
# pulled from akshare on first use with synthetic fallback.

BENCHMARK_SYMBOL = "SH000001"  # 上证指数

FUTURES_DOMINANT = {
    "RB": "RB0", "CU": "CU0", "IF": "IF0", "AU": "AU0",
}

DATA_VERSIONS = {
    "akshare": "AKSHARE-v1",
    "synthetic": "SYNTHETIC-v2",
}
