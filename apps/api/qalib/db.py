"""Dual-engine database helper shared by services (SQLite for local/unit tests, PostgreSQL for prod)."""
from __future__ import annotations

import re
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable, Optional, Union


class PgRow:
    """Minimal sqlite3.Row-compatible mapping/sequence wrapper for psycopg rows."""

    __slots__ = ("_cols", "_vals", "_map")

    def __init__(self, cols: tuple[str, ...], vals: tuple[Any, ...]):
        self._cols = cols
        self._vals = vals
        self._map = {c: i for i, c in enumerate(cols)}

    def keys(self) -> tuple[str, ...]:
        return self._cols

    def get(self, key: str, default: Any = None) -> Any:
        idx = self._map.get(key)
        return default if idx is None else self._vals[idx]

    def __getitem__(self, key: Union[str, int, slice]) -> Any:
        if isinstance(key, (int, slice)):
            return self._vals[key]
        idx = self._map.get(key)
        if idx is None:
            raise KeyError(key)
        return self._vals[idx]

    def __contains__(self, key: object) -> bool:
        return isinstance(key, str) and key in self._map

    def __len__(self) -> int:
        return len(self._vals)

    def __iter__(self):
        return iter(self._vals)

    def __repr__(self) -> str:
        return f"PgRow({dict(zip(self._cols, self._vals))!r})"


_RE_INSERT_IGNORE = re.compile(r"^\s*INSERT\s+OR\s+IGNORE\s+INTO\b", re.IGNORECASE)
_RE_ON_CONFLICT = re.compile(r"\bON\s+CONFLICT\b", re.IGNORECASE)
_RE_AUTOINCREMENT = re.compile(r"\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b", re.IGNORECASE)
_RE_INTEGER = re.compile(r"\bINTEGER\b", re.IGNORECASE)
_RE_REAL = re.compile(r"\bREAL\b", re.IGNORECASE)


_RE_ROWID = re.compile(r"\browid\b", re.IGNORECASE)


def _replace_qmarks_and_rowid(sql: str) -> str:
    """Convert SQLite '?' -> '%s' and standalone 'rowid' -> 'ctid' outside quotes."""
    out: list[str] = []
    i = 0
    n = len(sql)
    in_single = False
    in_double = False
    buf: list[str] = []

    def flush_buf():
        if buf:
            out.append(_RE_ROWID.sub("ctid", "".join(buf)))
            buf.clear()

    while i < n:
        ch = sql[i]
        if in_single:
            out.append(ch)
            if ch == "'":
                if i + 1 < n and sql[i + 1] == "'":
                    out.append("'")
                    i += 1
                else:
                    in_single = False
        elif in_double:
            out.append(ch)
            if ch == '"':
                if i + 1 < n and sql[i + 1] == '"':
                    out.append('"')
                    i += 1
                else:
                    in_double = False
        else:
            if ch == "'":
                flush_buf()
                in_single = True
                out.append(ch)
            elif ch == '"':
                flush_buf()
                in_double = True
                out.append(ch)
            elif ch == "?":
                flush_buf()
                out.append("%s")
            else:
                buf.append(ch)
        i += 1
    flush_buf()
    return "".join(out)


def _to_pg_sql(sql: str) -> str:
    s = sql.strip()
    is_ignore = bool(_RE_INSERT_IGNORE.match(s))
    if is_ignore:
        s = _RE_INSERT_IGNORE.sub("INSERT INTO", s, count=1)
    s = _replace_qmarks_and_rowid(s)
    if is_ignore and not _RE_ON_CONFLICT.search(s):
        s = s.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"
    return s


def _strip_comments_and_split(schema_sql: str) -> list[str]:
    """Strip '--' comments outside quotes and split DDL by top-level ';'."""
    cleaned: list[str] = []
    stmts: list[str] = []
    i = 0
    n = len(schema_sql)
    in_single = False
    in_double = False
    while i < n:
        ch = schema_sql[i]
        if in_single:
            cleaned.append(ch)
            if ch == "'":
                if i + 1 < n and schema_sql[i + 1] == "'":
                    cleaned.append("'")
                    i += 1
                else:
                    in_single = False
        elif in_double:
            cleaned.append(ch)
            if ch == '"':
                if i + 1 < n and schema_sql[i + 1] == '"':
                    cleaned.append('"')
                    i += 1
                else:
                    in_double = False
        else:
            if ch == "-" and i + 1 < n and schema_sql[i + 1] == "-":
                nl = schema_sql.find("\n", i + 2)
                if nl == -1:
                    break
                cleaned.append("\n")
                i = nl
            elif ch == "'":
                in_single = True
                cleaned.append(ch)
            elif ch == '"':
                in_double = True
                cleaned.append(ch)
            elif ch == ";":
                stmt = "".join(cleaned).strip()
                if stmt:
                    stmts.append(stmt)
                cleaned.clear()
            else:
                cleaned.append(ch)
        i += 1
    tail = "".join(cleaned).strip()
    if tail:
        stmts.append(tail)
    return stmts


def _to_pg_ddl(schema_sql: str) -> list[str]:
    out: list[str] = []
    for stmt in _strip_comments_and_split(schema_sql):
        s = _RE_AUTOINCREMENT.sub("BIGSERIAL PRIMARY KEY", stmt)
        s = _RE_INTEGER.sub("BIGINT", s)
        s = _RE_REAL.sub("DOUBLE PRECISION", s)
        out.append(s)
    return out


def _norm_args(args: Union[tuple, list]) -> tuple:
    if not args:
        return ()
    return tuple(int(x) if isinstance(x, bool) else x for x in args)


class _PgCursorAdapter:
    def __init__(self, cur):
        self._cur = cur
        self.rowcount = cur.rowcount

    def _cols(self) -> tuple[str, ...]:
        desc = self._cur.description
        return tuple(d.name for d in desc) if desc else ()

    def fetchone(self) -> Optional[PgRow]:
        row = self._cur.fetchone()
        if row is None:
            return None
        return PgRow(self._cols(), tuple(row))

    def fetchall(self) -> list[PgRow]:
        rows = self._cur.fetchall()
        if not rows:
            return []
        cols = self._cols()
        return [PgRow(cols, tuple(r)) for r in rows]

    def close(self) -> None:
        self._cur.close()


class _PgConnAdapter:
    def __init__(self, pg_conn):
        self._c = pg_conn

    def execute(self, sql: str, args: Union[tuple, list] = ()) -> _PgCursorAdapter:
        cur = self._c.execute(_to_pg_sql(sql), _norm_args(args))
        return _PgCursorAdapter(cur)

    def executemany(self, sql: str, seq_of_args: Iterable[Union[tuple, list]]) -> None:
        pg_sql = _to_pg_sql(sql)
        norm_seq = [_norm_args(a) for a in seq_of_args]
        with self._c.cursor() as cur:
            cur.executemany(pg_sql, norm_seq)

    def commit(self) -> None:
        self._c.commit()

    def rollback(self) -> None:
        self._c.rollback()


class _PgPoolConnProxy:
    """Short-lived pooled wrapper returned by db.conn() in postgres mode."""

    def __init__(self, pool):
        self._pool = pool

    def execute(self, sql: str, args: Union[tuple, list] = ()) -> _PgCursorAdapter:
        with self._pool.connection() as c:
            cur = c.execute(_to_pg_sql(sql), _norm_args(args))
            res = _PgCursorAdapter(cur)
            if cur.description is not None:
                cols = res._cols()
                rows = [PgRow(cols, tuple(r)) for r in cur.fetchall()]
                c.commit()
                return _MaterializedCursor(rows, cur.rowcount)
            c.commit()
            return _MaterializedCursor([], cur.rowcount)

    def commit(self) -> None:
        pass


class _MaterializedCursor:
    def __init__(self, rows: list[PgRow], rowcount: int):
        self._rows = rows
        self._idx = 0
        self.rowcount = rowcount

    def fetchone(self) -> Optional[PgRow]:
        if self._idx >= len(self._rows):
            return None
        row = self._rows[self._idx]
        self._idx += 1
        return row

    def fetchall(self) -> list[PgRow]:
        rest = self._rows[self._idx :]
        self._idx = len(self._rows)
        return rest

    def close(self) -> None:
        pass


class Database:
    def __init__(self, path: Union[Path, str]):
        raw = str(path)
        if raw.startswith("postgresql://") or raw.startswith("postgres://"):
            self.backend = "postgres"
            self.dsn = raw
            self.path = raw
        else:
            self.backend = "sqlite"
            self.dsn = ""
            self.path = raw
        self._local = threading.local()
        self._lock = threading.RLock()
        self._initialized = False
        self._pg_pool = None

    def _pool(self):
        if self._pg_pool is None:
            with self._lock:
                if self._pg_pool is None:
                    from psycopg_pool import ConnectionPool
                    self._pg_pool = ConnectionPool(
                        self.dsn,
                        min_size=1,
                        max_size=6,
                        timeout=30.0,
                        kwargs={"autocommit": False},
                    )
        return self._pg_pool

    def conn(self) -> Any:
        if self.backend == "postgres":
            active = getattr(self._local, "pg_tx", None)
            if active is not None:
                return active
            return _PgPoolConnProxy(self._pool())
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
            if self.backend == "postgres":
                stmts = _to_pg_ddl(schema_sql)
                with self._pool().connection() as c:
                    try:
                        c.execute("SELECT pg_advisory_xact_lock(71829301)")
                        for stmt in stmts:
                            c.execute(stmt)
                        c.commit()
                    except Exception:
                        c.rollback()
                        raise
            else:
                self.conn().executescript(schema_sql)
                self.conn().commit()
            self._initialized = True

    def one(self, sql: str, args: tuple = ()) -> Optional[Any]:
        if self.backend == "postgres":
            active = getattr(self._local, "pg_tx", None)
            if active is not None:
                cur = active.execute(sql, args)
                row = cur.fetchone()
                cur.close()
                return row
            with self._pool().connection() as c:
                cur = c.execute(_to_pg_sql(sql), _norm_args(args))
                desc = cur.description
                row = cur.fetchone()
                cols = tuple(d.name for d in desc) if desc else ()
                cur.close()
                c.commit()
                return PgRow(cols, tuple(row)) if row is not None else None
        cur = self.conn().execute(sql, args)
        row = cur.fetchone()
        cur.close()
        return row

    def all(self, sql: str, args: tuple = ()) -> list[Any]:
        if self.backend == "postgres":
            active = getattr(self._local, "pg_tx", None)
            if active is not None:
                cur = active.execute(sql, args)
                rows = cur.fetchall()
                cur.close()
                return rows
            with self._pool().connection() as c:
                cur = c.execute(_to_pg_sql(sql), _norm_args(args))
                desc = cur.description
                rows = cur.fetchall()
                cols = tuple(d.name for d in desc) if desc else ()
                cur.close()
                c.commit()
                return [PgRow(cols, tuple(r)) for r in rows]
        cur = self.conn().execute(sql, args)
        rows = cur.fetchall()
        cur.close()
        return rows

    def val(self, sql: str, args: tuple = ()) -> Any:
        row = self.one(sql, args)
        return None if row is None else row[0]

    @contextmanager
    def tx(self):
        if self.backend == "postgres":
            existing = getattr(self._local, "pg_tx", None)
            if existing is not None:
                yield existing
                return
            with self._pool().connection() as c:
                adapter = _PgConnAdapter(c)
                self._local.pg_tx = adapter
                try:
                    yield adapter
                    c.commit()
                except Exception:
                    c.rollback()
                    raise
                finally:
                    self._local.pg_tx = None
            return
        c = self.conn()
        try:
            yield c
            c.commit()
        except Exception:
            c.rollback()
            raise
