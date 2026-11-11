# SQLite 访问层：连接管理 + schema.sql 自动建表
import datetime
import os
import sqlite3
import threading
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent  # apps/api/app
API_DIR = BASE_DIR.parent  # apps/api

SCHEMA_PATH = BASE_DIR / "models" / "schema.sql"


def _db_path() -> str:
    return os.environ.get("QA_DB_PATH") or str(API_DIR / "quant-astral.sqlite3")


class Database:
    """每个线程独立连接；测试与生产共用（QA_DB_PATH 可指向临时文件）。"""

    def __init__(self, path: str | None = None):
        self.path = path or _db_path()
        self._local = threading.local()

    def conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(self.path, timeout=30)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA foreign_keys=ON")
            self._local.conn = conn
        return conn

    def init_schema(self):
        conn = self.conn()
        conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
        conn.commit()

    def query(self, sql: str, args: tuple = ()) -> list[dict]:
        cur = self.conn().execute(sql, args)
        return [dict(r) for r in cur.fetchall()]

    def one(self, sql: str, args: tuple = ()) -> dict | None:
        rows = self.query(sql, args)
        return rows[0] if rows else None

    def execute(self, sql: str, args: tuple = ()) -> int:
        conn = self.conn()
        cur = conn.execute(sql, args)
        conn.commit()
        return cur.lastrowid

    def execute_many(self, sql: str, seq: list[tuple]):
        conn = self.conn()
        conn.executemany(sql, seq)
        conn.commit()

    def transaction(self):
        return self.conn()


# 全局单例（导入时确定路径，测试通过 QA_DB_PATH 覆盖）
db = Database()


def now_iso() -> str:
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def new_id() -> str:
    return uuid4_hex()


def uuid4_hex() -> str:
    import uuid
    return uuid.uuid4().hex
