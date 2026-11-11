# 认证路由：注册/登录（注册即返回 token）
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from ..core import auth
from ..models.db import db

router = APIRouter(prefix="/auth", tags=["auth"])


class Credentials(BaseModel):
    username: str
    password: str


@router.post("/register")
def register(body: Credentials):
    user = auth.create_user(body.username, body.password)
    token = auth.issue_token(user["id"])
    return {"token": token, "user": user}


@router.post("/login")
def login(body: Credentials):
    return auth.login(body.username, body.password)


@router.get("/me")
def me(user: dict = Depends(auth.require_user)):
    return user
