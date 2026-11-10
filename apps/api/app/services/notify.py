"""通知服务：任务终态产生通知；已读只影响提示，批量已读幂等。"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import NotificationModel


def notify(session: Session, user_id: int, type: str, title: str, content: str) -> NotificationModel:
    row = NotificationModel(
        user_id=user_id, type=type, title=title, content=content, status="unread"
    )
    session.add(row)
    # 不在此处 commit：与调用方业务变更同事务；调用方自行 commit。
    return row


def notify_task_terminal(session: Session, user_id: int, kind: str, title: str, detail: str) -> None:
    """任务终态通知：完成/取消/失败。"""
    notify(session, user_id, type="task", title=title, content=detail)


def summary(session: Session, user_id: int) -> dict:
    unread = (
        session.scalar(
            select(func.count(NotificationModel.id)).where(
                NotificationModel.user_id == user_id,
                NotificationModel.status == "unread",
            )
        )
        or 0
    )
    return {"unreadCount": int(unread)}


def list_messages(
    session: Session, user_id: int, page_no: int = 1, page_size: int = 20
) -> dict:
    page_no = max(1, page_no)
    page_size = max(1, min(100, page_size))
    total = (
        session.scalar(
            select(func.count(NotificationModel.id)).where(
                NotificationModel.user_id == user_id
            )
        )
        or 0
    )
    rows = session.scalars(
        select(NotificationModel)
        .where(NotificationModel.user_id == user_id)
        .order_by(NotificationModel.id.desc())
        .offset((page_no - 1) * page_size)
        .limit(page_size)
    ).all()
    messages = [
        {
            "id": r.id,
            "title": r.title,
            "content": r.content,
            "type": r.type,
            "status": r.status,
            "createdAt": r.created_at.isoformat(),
        }
        for r in rows
    ]
    has_more = page_no * page_size < total
    return {
        "messages": messages,
        "total": int(total),
        "pageNo": page_no,
        "pageSize": page_size,
        "hasMore": has_more,
    }


def read_all(session: Session, user_id: int) -> int:
    """一键已读：幂等，重复调用返回 0。"""
    rows = session.scalars(
        select(NotificationModel).where(
            NotificationModel.user_id == user_id,
            NotificationModel.status == "unread",
        )
    ).all()
    for r in rows:
        r.status = "read"
    session.commit()
    return len(rows)
