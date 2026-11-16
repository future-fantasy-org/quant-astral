"""Research service database (owns quant-astral.sqlite3) + seed."""
from __future__ import annotations

import hashlib
import hmac
import secrets
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path

from qalib.config import RESEARCH_DB
from qalib.db import Database

db = Database(RESEARCH_DB)


def init_db() -> None:
    schema = (Path(__file__).parent / "schema.sql").read_text(encoding="utf-8")
    db.init(schema)
    _seed(db.conn())


def _seed(conn: sqlite3.Connection) -> None:
    demo = conn.execute("SELECT id FROM users WHERE username='demo'").fetchone()
    if not demo:
        uid = str(uuid.uuid4())
        conn.execute("INSERT INTO users(id, username, password, created_at) VALUES(?,?,?,?)",
                     (uid, "demo", hash_password("demo123"), now()))
        conn.execute("INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (uid, now()))
    conn.commit()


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
