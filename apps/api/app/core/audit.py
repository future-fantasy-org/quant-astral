"""审计事件：影响资产与任务状态的操作统一落 AuditLogModel。

audit(session, resource, action, user_id, detail) 与散落的就地记录并存；
本模块只负责跨域可查询的审计账，不改变业务语义。
"""
from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.models import AuditLogModel


def audit(
    session: Session,
    resource: str,
    action: str,
    user_id: int,
    detail: dict[str, Any] | None = None,
) -> None:
    session.add(
        AuditLogModel(
            resource=resource, action=action, user_id=user_id, detail=detail or {}
        )
    )
    # 不在此处 commit：与调用方业务变更同事务落账。


def query_audit(session: Session, user_id: int, resource: str | None = None, limit: int = 100):
    from sqlalchemy import select

    conds = [AuditLogModel.user_id == user_id]
    if resource:
        conds.append(AuditLogModel.resource == resource)
    return session.scalars(
        select(AuditLogModel)
        .where(*conds)
        .order_by(AuditLogModel.id.desc())
        .limit(limit)
    ).all()
