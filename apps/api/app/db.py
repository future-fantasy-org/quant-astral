"""数据库装配：SQLite 持久化，默认文件 apps/api/quant-astral.sqlite3。

测试通过环境变量 QUANT_ASTRAL_DB 指向临时文件隔离。
"""
from __future__ import annotations

import os
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

_DEFAULT_DB = Path(__file__).resolve().parents[1] / "quant-astral.sqlite3"


def _database_url() -> str:
    path = os.environ.get("QUANT_ASTRAL_DB") or str(_DEFAULT_DB)
    return f"sqlite:///{path}"


_engine = None
_SessionLocal: sessionmaker | None = None


def get_engine():
    global _engine, _SessionLocal
    if _engine is None:
        _engine = create_engine(_database_url(), connect_args={"check_same_thread": False})
        _SessionLocal = sessionmaker(bind=_engine, autoflush=False, expire_on_commit=False)
        from app.models import Base

        Base.metadata.create_all(_engine)
    return _engine


def reset_db() -> None:
    """测试隔离：丢弃现有引擎与连接池，下一次 get_engine 重建。"""
    global _engine, _SessionLocal
    _engine = None
    _SessionLocal = None


def get_session() -> Session:
    get_engine()  # 确保引擎与 sessionmaker 已初始化
    assert _SessionLocal is not None
    return _SessionLocal()
