"""用户与令牌 ORM 模型：注册账户 + 持久化 Bearer Token（7 天过期）。"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.global_models import Base, utcnow


class UserModel(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(32), unique=True)
    email: Mapped[str] = mapped_column(String(255), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class UserTokenModel(Base):
    __tablename__ = "user_tokens"

    token: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)  # None = 永不过期（dev token）
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
