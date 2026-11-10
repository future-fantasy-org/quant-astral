"""用户与鉴权：持久化 UserTokenModel 令牌 + dev token 兼容。"""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone

from fastapi import Depends, Request

from app.core.envelope import ApiError
from app.db import get_session
from app.models.user import UserModel, UserTokenModel

DEFAULT_USER_ID = 1
DEV_TOKEN = "dev"


def ensure_default_user() -> str:
    """开发期兼容：保证默认用户与 dev token 存在，既有测试不受影响。"""
    session = get_session()
    try:
        if session.get(UserModel, DEFAULT_USER_ID) is None:
            session.add(
                UserModel(
                    id=DEFAULT_USER_ID,
                    username="dev",
                    email="dev@quant-astral.local",
                    password_hash="",
                )
            )
            session.commit()
        if session.get(UserTokenModel, DEV_TOKEN) is None:
            session.add(UserTokenModel(token=DEV_TOKEN, user_id=DEFAULT_USER_ID, expires_at=None))
            session.commit()
    finally:
        session.close()
    return DEV_TOKEN


def issue_token(user_id: int) -> str:
    """签发持久化 Bearer Token（7 天过期）。"""
    token = secrets.token_hex(16)
    session = get_session()
    try:
        expires_at = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=7)
        session.add(UserTokenModel(token=token, user_id=user_id, expires_at=expires_at))
        session.commit()
    finally:
        session.close()
    return token


def _extract_token(request: Request) -> str:
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth.removeprefix("Bearer ").strip()
    # EventSource 无法携带请求头，允许 access_token 查询参数（开发期）。
    return (request.query_params.get("access_token") or "").strip()


def current_user_id(request: Request) -> int:
    token = _extract_token(request)
    if not token:
        raise ApiError("unauthenticated", "缺少认证信息")
    if token == DEV_TOKEN:
        ensure_default_user()
        return DEFAULT_USER_ID
    session = get_session()
    try:
        row = session.get(UserTokenModel, token)
        if row is None:
            raise ApiError("unauthenticated", "无效令牌")
        if row.expires_at is not None and row.expires_at <= datetime.now(timezone.utc).replace(tzinfo=None):
            session.delete(row)
            session.commit()
            raise ApiError("unauthenticated", "令牌已过期")
        return row.user_id
    finally:
        session.close()


def lookup_user(request: Request) -> UserModel | None:
    token = _extract_token(request)
    if not token:
        return None
    session = get_session()
    try:
        if token == DEV_TOKEN:
            ensure_default_user()
            return session.get(UserModel, DEFAULT_USER_ID)
        row = session.get(UserTokenModel, token)
        if row is None:
            return None
        return session.get(UserModel, row.user_id)
    finally:
        session.close()


def require_user(user_id: int = Depends(current_user_id)) -> int:
    return user_id


def check_ownership(resource_user_id: int, current: int) -> None:
    """跨租户访问在服务端拒绝，不依赖前端隐藏。"""
    if resource_user_id != current:
        # 归属不一致按不存在处理，避免资源枚举。
        raise ApiError("not_found", "资源不存在")
