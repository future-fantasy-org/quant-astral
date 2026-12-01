"""IAM database (owns iam.sqlite3): roles, users, audit log, seed & safe legacy migration."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from qalib.config import IAM_DB, RESEARCH_DB
from qalib.db import Database

db = Database(IAM_DB)

MENU_CATALOG: list[dict[str, str]] = [
    {"key": "workbench", "label": "AI 量化工作台", "path": "/"},
    {"key": "strategies", "label": "策略库", "path": "/strategies"},
    {"key": "factors", "label": "因子库", "path": "/factors"},
    {"key": "history", "label": "运行历史", "path": "/history"},
    {"key": "tuning", "label": "调优任务", "path": "/tuning"},
    {"key": "simulation", "label": "仿真盘", "path": "/simulation"},
    {"key": "market", "label": "星图行情", "path": "/market"},
    {"key": "admin", "label": "系统管理", "path": "/admin"},
]
ALL_MENU_KEYS: list[str] = [m["key"] for m in MENU_CATALOG]
DEFAULT_USER_MENUS: list[str] = ["workbench", "strategies", "factors", "history", "tuning", "simulation", "market"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS roles (
  name TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  menus TEXT NOT NULL DEFAULT '[]',
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  extra_menus TEXT NOT NULL DEFAULT '[]',
  denied_menus TEXT NOT NULL DEFAULT '[]',
  allowed_models TEXT NOT NULL DEFAULT '[]',
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS iam_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_iam_audit_created ON iam_audit_log(created_at DESC);
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def hash_password(password: str, salt: Optional[str] = None) -> str:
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


def parse_list(raw: Any) -> list[str]:
    if isinstance(raw, list):
        return [str(x) for x in raw if x]
    if not raw:
        return []
    try:
        val = json.loads(raw)
        return [str(x) for x in val if x] if isinstance(val, list) else []
    except Exception:
        return []


def sanitize_menus(keys: list[str]) -> list[str]:
    valid = set(ALL_MENU_KEYS)
    seen: list[str] = []
    for k in keys:
        if k in valid and k not in seen:
            seen.append(k)
    return [k for k in ALL_MENU_KEYS if k in seen]


def resolve_menus(role_menus: list[str], extra_menus: list[str], denied_menus: list[str], role_name: str) -> list[str]:
    if role_name == "admin":
        return list(ALL_MENU_KEYS)
    effective = (set(role_menus) | set(extra_menus)) - set(denied_menus)
    return [k for k in ALL_MENU_KEYS if k in effective]


def serialize_user(user_row: Any, role_row: Any, wallet: Optional[dict] = None) -> dict:
    u = dict(user_row)
    role_menus = parse_list(role_row["menus"]) if role_row else list(DEFAULT_USER_MENUS)
    extra = parse_list(u.get("extra_menus"))
    denied = parse_list(u.get("denied_menus"))
    allowed_models = parse_list(u.get("allowed_models"))
    effective_menus = resolve_menus(role_menus, extra, denied, u["role"])
    out = {
        "id": u["id"],
        "username": u["username"],
        "display_name": u.get("display_name") or u["username"],
        "role": u["role"],
        "role_display_name": role_row["display_name"] if role_row else u["role"],
        "status": u.get("status", "active"),
        "menus": effective_menus,
        "role_menus": role_menus,
        "extra_menus": extra,
        "denied_menus": denied,
        "allowed_models": allowed_models,
        "token_version": int(u.get("token_version", 1)),
        "created_at": u["created_at"],
        "updated_at": u.get("updated_at") or u["created_at"],
    }
    if wallet is not None:
        out["computing_power"] = float(wallet.get("computing_power", 0))
    return out


def init_db() -> None:
    db.init(SCHEMA)
    with db.tx() as conn:
        _seed(conn)


def _migrate_legacy_research_users(conn: Any) -> None:
    """Copy existing users from legacy quant-astral.sqlite3 once (read-only), preserving IDs."""
    if db.backend != "sqlite":
        return
    if os.getenv("QA_IAM_SKIP_MIGRATE"):
        return
    if os.getenv("QA_IAM_DB", "iam.sqlite3") != "iam.sqlite3":
        return
    if not isinstance(RESEARCH_DB, Path) or not RESEARCH_DB.exists():
        return
    try:
        src = sqlite3.connect(f"file:{RESEARCH_DB}?mode=ro", uri=True)
        src.row_factory = sqlite3.Row
    except Exception:
        return
    try:
        has_users = src.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").fetchone()
        if not has_users:
            return
        rows = src.execute("SELECT id, username, password, created_at FROM users").fetchall()
        ts = now()
        for r in rows:
            existing = conn.execute("SELECT id FROM users WHERE username=? OR id=?", (r["username"], r["id"])).fetchone()
            if existing:
                continue
            conn.execute(
                "INSERT INTO users(id, username, display_name, password, role, status, extra_menus, denied_menus, allowed_models, token_version, created_at, updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (r["id"], r["username"], r["username"], r["password"], "user", "active", "[]", "[]", "[]", 1, r["created_at"], ts),
            )
    except Exception:
        pass
    finally:
        src.close()


def _seed(conn: Any) -> None:
    ts = now()
    if not conn.execute("SELECT name FROM roles WHERE name='admin'").fetchone():
        conn.execute(
            "INSERT INTO roles(name, display_name, description, menus, is_system, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
            ("admin", "管理员", "系统管理员，拥有用户管理、算力调整、模型配置及全部功能菜单权限", json.dumps(ALL_MENU_KEYS), 1, ts, ts),
        )
    if not conn.execute("SELECT name FROM roles WHERE name='user'").fetchone():
        conn.execute(
            "INSERT INTO roles(name, display_name, description, menus, is_system, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
            ("user", "普通用户", "标准量化研究用户，拥有除系统管理外的研究与模拟交易菜单权限", json.dumps(DEFAULT_USER_MENUS), 1, ts, ts),
        )
    _migrate_legacy_research_users(conn)
    if not conn.execute("SELECT id FROM users WHERE username='admin'").fetchone():
        admin_pw = os.getenv("QA_ADMIN_INIT_PASSWORD", "admin123")
        conn.execute(
            "INSERT INTO users(id, username, display_name, password, role, status, extra_menus, denied_menus, allowed_models, token_version, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (str(uuid.uuid4()), "admin", "系统管理员", hash_password(admin_pw), "admin", "active", "[]", "[]", "[]", 1, ts, ts),
        )
    if not conn.execute("SELECT id FROM users WHERE username='demo'").fetchone():
        demo_pw = os.getenv("QA_DEMO_INIT_PASSWORD", "demo123")
        conn.execute(
            "INSERT INTO users(id, username, display_name, password, role, status, extra_menus, denied_menus, allowed_models, token_version, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (str(uuid.uuid4()), "demo", "演示用户", hash_password(demo_pw), "user", "active", "[]", "[]", "[]", 1, ts, ts),
        )
