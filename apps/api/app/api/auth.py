"""Auth endpoints: register / login."""
from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..core.auth import UserDep, hash_password, verify_password
from ..core.envelope import ApiError, CODE_BAD_PARAM, CODE_UNAUTHENTICATED, ok
from ..models.db import db
from ..services.runs_service import new_id, now

router = APIRouter()


def _issue_token(uid: str) -> str:
    """Local wrapper: core.auth.issue_token omits tokens.created_at (NOT NULL)."""
    import secrets
    token = "qa_" + secrets.token_hex(20)
    with db.tx() as conn:
        conn.execute("INSERT INTO tokens(token, user_id, created_at) VALUES(?,?,?)", (token, uid, now()))
    return token


class AuthIn(BaseModel):
    username: str = Field(min_length=2, max_length=40)
    password: str = Field(min_length=6, max_length=128)


def _user_payload(row) -> dict:
    return {"id": row["id"], "username": row["username"], "created_at": row["created_at"]}


@router.post("/auth/register")
def register(body: AuthIn):
    if db.one("SELECT id FROM users WHERE username=?", (body.username,)):
        raise ApiError(CODE_BAD_PARAM, f"用户名已存在: {body.username}")
    uid = new_id("u")
    with db.tx() as conn:
        conn.execute("INSERT INTO users(id, username, password, created_at) VALUES(?,?,?,?)",
                     (uid, body.username, hash_password(body.password), now()))
        conn.execute("INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (uid, now()))
    token = _issue_token(uid)
    row = db.one("SELECT * FROM users WHERE id=?", (uid,))
    return ok({"token": token, "user": _user_payload(row)}, status_code=201)


@router.post("/auth/login")
def login(body: AuthIn):
    row = db.one("SELECT * FROM users WHERE username=?", (body.username,))
    if not row or not verify_password(body.password, row["password"]):
        raise ApiError(CODE_UNAUTHENTICATED, "用户名或密码错误")
    token = _issue_token(row["id"])
    return ok({"token": token, "user": _user_payload(row)})


@router.get("/auth/me")
def me(user: dict = UserDep):
    return ok({"user": user})
