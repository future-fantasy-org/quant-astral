"""HS256 JWT (no external deps) + identity extraction for services behind the gateway."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Optional

from fastapi import Request

from .config import INTERNAL_TOKEN, JWT_SECRET
from .envelope import ApiError, CODE_FORBIDDEN, CODE_UNAUTHENTICATED


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def issue_jwt(user_id: str, username: str, ttl_days: int = 30,
              role: str = "user", token_version: int = 1) -> str:
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = _b64(json.dumps({
        "sub": user_id, "username": username,
        "role": role, "tv": int(token_version),
        "iat": int(time.time()), "exp": int(time.time()) + ttl_days * 86400,
    }).encode())
    signing = f"{header}.{payload}".encode()
    sig = _b64(hmac.new(JWT_SECRET.encode(), signing, hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"


def verify_jwt(token: str) -> Optional[dict]:
    try:
        header, payload, sig = token.split(".")
        signing = f"{header}.{payload}".encode()
        expect = _b64(hmac.new(JWT_SECRET.encode(), signing, hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expect):
            return None
        claims = json.loads(_unb64(payload))
        if claims.get("exp", 0) < time.time():
            return None
        return claims
    except Exception:
        return None


def current_user(request: Request) -> dict:
    """Identity for external requests: JWT bearer, or trusted gateway headers with internal token."""
    internal = request.headers.get("x-internal-token", "")
    uid = request.headers.get("x-user-id")
    uname = request.headers.get("x-username")
    urole = request.headers.get("x-user-role")
    if internal == INTERNAL_TOKEN and uid:
        return {"id": uid, "username": uname or "", "role": urole or "user"}
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        claims = verify_jwt(auth[7:].strip())
        if claims:
            return {
                "id": claims["sub"],
                "username": claims.get("username", ""),
                "role": claims.get("role", "user"),
                "tv": claims.get("tv", 1),
            }
    raise ApiError(CODE_UNAUTHENTICATED, "未认证：缺少有效 Bearer token")


def require_admin(user: dict) -> dict:
    if user.get("role") != "admin":
        raise ApiError(CODE_FORBIDDEN, "需要管理员权限")
    return user


def require_internal(request: Request) -> None:
    if request.headers.get("x-internal-token", "") != INTERNAL_TOKEN:
        raise ApiError(CODE_UNAUTHENTICATED, "内部接口鉴权失败")
