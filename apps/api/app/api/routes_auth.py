"""注册/登录/会话路由：统一信封，password 绝不入日志与响应。"""
from __future__ import annotations

import secrets

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.auth import _extract_token, current_user_id
from app.core.envelope import ApiError, ok
from app.db import get_session
from app.models.user import UserModel
from app.services import users as users_service

router = APIRouter(prefix="/auth")


class RegisterRequest(BaseModel):
    username: str = Field(min_length=4, max_length=32)
    email: str
    password: str = Field(min_length=8)


class LoginRequest(BaseModel):
    account: str  # 邮箱或用户名
    password: str


@router.post("/register")
def register(body: RegisterRequest, session: Session = Depends(get_session)):
    user = users_service.register(session, body.username, body.email.strip(), body.password)
    return ok({"user": users_service.user_dict(user)})


@router.post("/login")
def login(body: LoginRequest, session: Session = Depends(get_session)):
    user = users_service.login(session, body.account.strip(), body.password)
    token = secrets.token_hex(16)
    users_service.issue_user_token(session, user.id, token)
    return ok(
        {
            "access_token": token,
            "token_type": "bearer",
            "user": users_service.user_dict(user),
        }
    )


@router.get("/me")
def me(
    user_id: int = Depends(current_user_id),
    session: Session = Depends(get_session),
):
    user = session.get(UserModel, user_id)
    if user is None:
        raise ApiError("unauthenticated", "无效令牌")
    return ok({"user": users_service.user_dict(user)})


@router.post("/logout")
def logout(
    request: Request,
    user_id: int = Depends(current_user_id),
    session: Session = Depends(get_session),
):
    users_service.delete_user_token(session, _extract_token(request))
    return ok({"ok": True})
