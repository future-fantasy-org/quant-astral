# Bearer token 认证 + 注册/登录 + demo 种子用户
import hashlib
import secrets

from fastapi import Depends, Request

from ..models.db import db, new_id, now_iso
from .errors import ApiError


def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(8)
    digest = hashlib.sha256((salt + password).encode()).hexdigest()
    return f"{salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    try:
        salt, digest = stored.split("$", 1)
    except ValueError:
        return False
    return hashlib.sha256((salt + password).encode()).hexdigest() == digest


def create_user(username: str, password: str) -> dict:
    if not username or not password:
        raise ApiError(40001, "用户名与密码不能为空")
    if db.one("SELECT id FROM users WHERE username=?", (username,)):
        raise ApiError(40901, "用户名已存在")
    uid = new_id()
    db.execute("INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)",
               (uid, username, hash_password(password), now_iso()))
    db.execute("INSERT INTO wallets(user_id,computing_power,updated_at) VALUES(?,10000,?)",
               (uid, now_iso()))
    return {"id": uid, "username": username}


def issue_token(user_id: str) -> str:
    token = secrets.token_hex(24)
    db.execute("INSERT INTO tokens(token,user_id,created_at) VALUES(?,?,?)",
               (token, user_id, now_iso()))
    return token


def login(username: str, password: str) -> dict:
    user = db.one("SELECT * FROM users WHERE username=?", (username,))
    if not user or not verify_password(password, user["password_hash"]):
        raise ApiError(40101, "用户名或密码错误")
    token = issue_token(user["id"])
    return {"token": token, "user": {"id": user["id"], "username": user["username"]}}


def seed_demo_user():
    """启动时种入 demo/demo123（幂等）。"""
    if not db.one("SELECT id FROM users WHERE username='demo'"):
        create_user("demo", "demo123")


def get_current_user(request: Request) -> dict:
    auth = request.headers.get("authorization", "")
    if not auth.lower().startswith("bearer "):
        raise ApiError(40101, "缺少 Bearer token")
    token = auth[7:].strip()
    row = db.one("SELECT u.id, u.username FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.token=?", (token,))
    if not row:
        raise ApiError(40101, "token 无效或已过期")
    return dict(row)


def require_user(user: dict = Depends(get_current_user)) -> dict:
    return user


def assert_owner(item: dict | None, user_id: str, what: str = "资源") -> dict:
    """资源存在但属主不匹配 → 40301；不存在 → 40401。"""
    if item is None:
        raise ApiError(40401, f"{what}不存在")
    if item.get("user_id") != user_id:
        raise ApiError(40301, f"无权限访问该{what}")
    return item
