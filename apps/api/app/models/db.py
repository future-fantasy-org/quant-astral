"""Minimal SQLite access layer (sync, thread-safe via per-request connections)."""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Optional

from ..core.config import DB_PATH

_local = threading.local()
_init_lock = threading.Lock()
_initialized = False


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=30, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def get_conn() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = _connect()
        _local.conn = conn
    return conn


def init_db() -> None:
    global _initialized
    with _init_lock:
        if _initialized:
            return
        schema = (Path(__file__).parent / "schema.sql").read_text(encoding="utf-8")
        conn = get_conn()
        conn.executescript(schema)
        conn.commit()
        from .seed import run_seed  # local import to avoid cycles

        run_seed(conn)
        _initialized = True


class _DB:
    def one(self, sql: str, args: tuple = ()) -> Optional[sqlite3.Row]:
        cur = get_conn().execute(sql, args)
        row = cur.fetchone()
        cur.close()
        return row

    def all(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        cur = get_conn().execute(sql, args)
        rows = cur.fetchall()
        cur.close()
        return rows

    def val(self, sql: str, args: tuple = ()) -> Any:
        row = self.one(sql, args)
        return None if row is None else row[0]

    @contextmanager
    def tx(self):
        conn = get_conn()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise


db = _DB()
