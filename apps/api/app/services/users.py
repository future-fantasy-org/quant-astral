"""用户服务：注册、登录、密码散列（argon2/bcrypt 不可用时回退 PBKDF2）。"""
from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.envelope import ApiError
from app.models.user import UserModel, UserTokenModel

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PBKDF2_ITERATIONS = 200_000  # ≥ 12 万迭代
TOKEN_TTL_DAYS = 7


def _hash_password(password: str) -> str:
    try:  # pragma: no cover - 依赖环境是否安装
        import argon2  # type: ignore

        return "argon2$" + argon2.PasswordHasher().hash(password)
    except Exception:
        pass
    try:  # pragma: no cover
        import bcrypt  # type: ignore

        return "bcrypt$" + bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()
    except Exception:
        pass
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode(), salt.encode(), PBKDF2_ITERATIONS
    ).hex()
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${digest}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        scheme, _, rest = stored.partition("$")
        if scheme == "argon2":  # pragma: no cover
            import argon2  # type: ignore

            return argon2.PasswordHasher().verify(rest, password)
        if scheme == "bcrypt":  # pragma: no cover
            import bcrypt  # type: ignore

            return bcrypt.checkpw(password.encode(), rest.encode())
        if scheme == "pbkdf2_sha256":
            iterations, salt, expected = rest.split("$", 2)
            digest = hashlib.pbkdf2_hmac(
                "sha256", password.encode(), salt.encode(), int(iterations)
            ).hex()
            return secrets.compare_digest(digest, expected)
    except Exception:
        return False
    return False


def _validate(username: str, email: str, password: str) -> None:
    if not (4 <= len(username) <= 32):
        raise ApiError("invalid_param", "用户名长度需为 4-32 个字符")
    if not _EMAIL_RE.match(email):
        raise ApiError("invalid_param", "邮箱格式不正确")
    if len(password) < 8:
        raise ApiError("invalid_param", "密码长度至少 8 位")


def user_dict(user: UserModel) -> dict:
    """对外用户信息：绝不含 password_hash。"""
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


def register(session: Session, username: str, email: str, password: str) -> UserModel:
    _validate(username, email, password)
    exists = session.scalar(
        select(UserModel).where((UserModel.email == email) | (UserModel.username == username))
    )
    if exists is not None:
        raise ApiError("conflict", "用户名或邮箱已存在")
    user = UserModel(
        username=username,
        email=email,
        password_hash=_hash_password(password),
    )
    session.add(user)
    session.commit()
    return user


def login(session: Session, account: str, password: str) -> UserModel:
    """account 支持邮箱或用户名；失败一律 unauthenticated，不区分细节。"""
    user = session.scalar(
        select(UserModel).where(
            (UserModel.email == account) | (UserModel.username == account)
        )
    )
    if user is None or not _verify_password(password, user.password_hash):
        raise ApiError("unauthenticated", "账号或密码错误")
    return user


def issue_user_token(session: Session, user_id: int, token: str) -> datetime:
    expires_at = datetime.now(timezone.utc) + timedelta(days=TOKEN_TTL_DAYS)
    session.merge(UserTokenModel(token=token, user_id=user_id, expires_at=expires_at))
    session.commit()
    return expires_at


def delete_user_token(session: Session, token: str) -> None:
    row = session.get(UserTokenModel, token)
    if row is not None:
        session.delete(row)
        session.commit()
