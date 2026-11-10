"""用户与鉴权：开发期单用户 Token 骨架，归属校验依赖。"""
from __future__ import annotations

import secrets

from fastapi import Depends, Request

from app.core.envelope import ApiError

# 开发期 Token 表；接入完整账户体系后替换为会话/签发服务。
_tokens: dict[str, int] = {}
DEFAULT_USER_ID = 1


def ensure_default_user() -> str:
    if "dev" not in _tokens:
        _tokens["dev"] = DEFAULT_USER_ID
    return "dev"


def issue_token(user_id: int) -> str:
    token = secrets.token_hex(16)
    _tokens[token] = user_id
    return token


def current_user_id(request: Request) -> int:
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth.removeprefix("Bearer ").strip()
    else:
        # EventSource 无法携带请求头，允许 access_token 查询参数（开发期）。
        token = (request.query_params.get("access_token") or "").strip()
    if not token:
        raise ApiError("unauthenticated", "缺少认证信息")
    user_id = _tokens.get(token)
    if user_id is None:
        raise ApiError("unauthenticated", "无效令牌")
    return user_id


def require_user(user_id: int = Depends(current_user_id)) -> int:
    return user_id


def check_ownership(resource_user_id: int, current: int) -> None:
    """跨租户访问在服务端拒绝，不依赖前端隐藏。"""
    if resource_user_id != current:
        # 归属不一致按不存在处理，避免资源枚举。
        raise ApiError("not_found", "资源不存在")
