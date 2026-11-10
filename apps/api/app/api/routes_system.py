"""通知/钱包独立前缀路由（设计 §7.10）：主站风格包装 {"data": ...}。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.auth import require_user
from app.db import get_session
from app.services import notify as notify_service
from app.services import wallet as wallet_service

system_router = APIRouter(prefix="/pandaApi/systemMessage")


@system_router.get("/summary")
def notification_summary(
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    return {"data": notify_service.summary(session, user_id)}


@system_router.get("/getMessages")
def notification_messages(
    pageNo: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    return {"data": notify_service.list_messages(session, user_id, pageNo, pageSize)}


@system_router.get("/read-all")
def notification_read_all(
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    read = notify_service.read_all(session, user_id)
    return {"data": {"readCount": read}}


wallet_router = APIRouter(prefix="/pandaApi/userWallet")


@wallet_router.get("/myWallet")
def my_wallet(
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    import time

    wallet = wallet_service.get_or_create(session, user_id)
    return {
        "code": "0",
        "message": "ok",
        "data": wallet_service.wallet_dict(wallet),
        "timestamp": int(time.time() * 1000),
    }
