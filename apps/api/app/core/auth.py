"""Bearer token auth backed by the users table (tokens persisted)."""
from __future__ import annotations

import hashlib
import hmac
import secrets
from typing import Optional

from fastapi import Depends, Request

from ..models.db import db
from .envelope import ApiError, CODE_UNAUTHENTICATED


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


def issue_token(user_id: str) -> str:
    token = "qa_" + secrets.token_hex(20)
    from datetime import datetime, timezone
    with db.tx() as conn:
        conn.execute("INSERT INTO tokens(token, user_id, created_at) VALUES(?,?,?)",
                     (token, user_id, datetime.now(timezone.utc).isoformat()))
    return token


def revoke_token(token: str) -> None:
    with db.tx() as conn:
        conn.execute("DELETE FROM tokens WHERE token=?", (token,))


def current_user(request: Request) -> dict:
    auth = request.headers.get("authorization") or ""
    if not auth.lower().startswith("bearer "):
        raise ApiError(CODE_UNAUTHENTICATED, "未认证：缺少 Bearer token")
    token = auth[7:].strip()
    row = db.one(
        "SELECT u.id, u.username, u.created_at FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.token=?",
        (token,),
    )
    if not row:
        raise ApiError(CODE_UNAUTHENTICATED, "未认证：token 无效或已过期")
    return {"id": row["id"], "username": row["username"], "created_at": row["created_at"]}


def optional_user(request: Request) -> Optional[dict]:
    try:
        return current_user(request)
    except ApiError:
        return None


UserDep = Depends(current_user)
