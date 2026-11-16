"""SQLite helper shared by services (same semantics as v2 app/models/db)."""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Optional


class Database:
    def __init__(self, path: Path):
        self.path = str(path)
        self._local = threading.local()
        self._lock = threading.Lock()
        self._initialized = False

    def conn(self) -> sqlite3.Connection:
        c = getattr(self._local, "conn", None)
        if c is None:
            c = sqlite3.connect(self.path, timeout=30, check_same_thread=False)
            c.row_factory = sqlite3.Row
            c.execute("PRAGMA journal_mode=WAL")
            c.execute("PRAGMA foreign_keys=ON")
            self._local.conn = c
        return c

    def init(self, schema_sql: str) -> None:
        with self._lock:
            if self._initialized:
                return
            self.conn().executescript(schema_sql)
            self.conn().commit()
            self._initialized = True

    def one(self, sql: str, args: tuple = ()) -> Optional[sqlite3.Row]:
        cur = self.conn().execute(sql, args)
        row = cur.fetchone()
        cur.close()
        return row

    def all(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        cur = self.conn().execute(sql, args)
        rows = cur.fetchall()
        cur.close()
        return rows

    def val(self, sql: str, args: tuple = ()) -> Any:
        row = self.one(sql, args)
        return None if row is None else row[0]

    @contextmanager
    def tx(self):
        c = self.conn()
        try:
            yield c
            c.commit()
        except Exception:
            c.rollback()
            raise
