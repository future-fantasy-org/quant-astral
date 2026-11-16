"""Auth routes: register / login (JWT)."""
from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, Field

from qalib.envelope import CODE_BAD_PARAM, CODE_UNAUTHENTICATED, ApiError, ok
from qalib.jwt_auth import issue_jwt
from .deps import UserDep

from .db import db, hash_password, new_id, now, verify_password

router = APIRouter()


class AuthIn(BaseModel):
    username: str = Field(min_length=2, max_length=40)
    password: str = Field(min_length=6, max_length=128)


def _payload(row) -> dict:
    return {"id": row["id"], "username": row["username"], "created_at": row["created_at"]}


@router.post("/auth/register", status_code=201)
def register(body: AuthIn):
    if db.one("SELECT id FROM users WHERE username=?", (body.username,)):
        raise ApiError(CODE_BAD_PARAM, f"用户名已存在: {body.username}")
    uid = new_id("u")
    with db.tx() as conn:
        conn.execute("INSERT INTO users(id, username, password, created_at) VALUES(?,?,?,?)",
                     (uid, body.username, hash_password(body.password), now()))
        conn.execute("INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (uid, now()))
    row = db.one("SELECT * FROM users WHERE id=?", (uid,))
    return ok({"token": issue_jwt(uid, body.username), "user": _payload(row)}, status_code=201)


@router.post("/auth/login")
def login(body: AuthIn):
    row = db.one("SELECT * FROM users WHERE username=?", (body.username,))
    if not row or not verify_password(body.password, row["password"]):
        raise ApiError(CODE_UNAUTHENTICATED, "用户名或密码错误")
    return ok({"token": issue_jwt(row["id"], row["username"]), "user": _payload(row)})


@router.post("/auth/exchange")
def exchange(user: dict = UserDep):
    """Migrate a legacy qa_ token / any valid identity to a fresh JWT."""
    return ok({"token": issue_jwt(user["id"], user["username"]), "user": user})


@router.get("/auth/me")
def me(user: dict = UserDep):
    return ok({"user": user})
