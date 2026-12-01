"""Research service database (owns quant-astral.sqlite3) + seed."""
from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from qalib.config import RESEARCH_DB
from qalib.db import Database

db = Database(RESEARCH_DB)


def init_db() -> None:
    schema = (Path(__file__).parent / "schema.sql").read_text(encoding="utf-8")
    db.init(schema)
    if db.backend == "sqlite":
        _drop_legacy_user_fks(db.conn(), schema)
    with db.tx() as conn:
        _seed(conn)


def _drop_legacy_user_fks(conn: sqlite3.Connection, schema_sql: str) -> None:
    """Drop legacy REFERENCES users(id) FKs on tokens/strategies/factors so IAM owns users."""
    import re
    tables = ("tokens", "strategies", "factors")
    need = [t for t in tables
            if any(r["table"] == "users" for r in conn.execute(f"PRAGMA foreign_key_list({t})").fetchall())]
    if not need:
        return
    conn.execute("PRAGMA foreign_keys=OFF")
    try:
        with conn:
            for tbl in need:
                m = re.search(rf"CREATE TABLE IF NOT EXISTS {tbl}\s*\((.*?)\);", schema_sql, re.S)
                if not m:
                    continue
                cols = [r["name"] for r in conn.execute(f"PRAGMA table_info({tbl})").fetchall()]
                col_list = ", ".join(cols)
                conn.execute(f"CREATE TABLE _mig_{tbl} ({m.group(1)})")
                conn.execute(f"INSERT INTO _mig_{tbl} ({col_list}) SELECT {col_list} FROM {tbl}")
                conn.execute(f"DROP TABLE {tbl}")
                conn.execute(f"ALTER TABLE _mig_{tbl} RENAME TO {tbl}")
    finally:
        conn.execute("PRAGMA foreign_keys=ON")


def _seed(conn: Any) -> None:
    demo = conn.execute("SELECT id FROM users WHERE username='demo'").fetchone()
    if not demo:
        uid = str(uuid.uuid4())
        demo_pw = os.getenv("QA_DEMO_INIT_PASSWORD", "demo123")
        conn.execute("INSERT INTO users(id, username, password, created_at) VALUES(?,?,?,?)",
                     (uid, "demo", hash_password(demo_pw), now()))
        conn.execute("INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (uid, now()))


# ---- password hashing (migrated from app/core/auth) ----

def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(8)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 50_000).hex()
    return f"{salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    try:
        salt, digest = stored.split("$", 1)
    except ValueError:
        return False
    check = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 50_000).hex()
    return hmac.compare_digest(check, digest)


# ---- small shared helpers (migrated from app/services/runs_service) ----

def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str = "") -> str:
    return f"{prefix}{uuid.uuid4().hex[:20]}"


def j(obj, **_kwargs) -> str:
    return json_dumps(obj)


def json_dumps(obj) -> str:
    import json
    return json.dumps(obj, ensure_ascii=False)


def uj(s, default=None):
    if not s:
        return default
    try:
        import json
        return json.loads(s)
    except Exception:
        return default
