"""对话域路由：会话、消息快照、Agent 运行、SSE、审批、反馈、重发、转写、产物。"""
from __future__ import annotations

import hashlib
from typing import Any

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import check_ownership, require_user
from app.core.envelope import ApiError, Page, ok, page_params
from app.core.sse import event_stream, parse_last_event_id
from app.db import get_session
from app.models import (
    AgentRunModel,
    ApprovalModel,
    AssetModel,
    ConversationArtifactModel,
    ConversationModel,
    MessageModel,
    utcnow,
)
from app.services import orchestrator
from app.services import runs as runs_service

router = APIRouter()


def _conversation_dict(c: ConversationModel) -> dict[str, Any]:
    return {
        "id": c.id,
        "title": c.title,
        "pinned": bool(c.pinned),
        "archived": bool(c.archived),
        "context": c.context or {},
        "created_at": c.created_at.isoformat(),
        "updated_at": c.updated_at.isoformat(),
    }


def _message_dict(m: MessageModel, run: AgentRunModel | None = None) -> dict[str, Any]:
    return {
        "id": m.id,
        "role": m.role,
        "content": m.content,
        "parts": m.parts or [],
        "run_id": m.run_id,
        "status": run.status if (m.run_id and run) else m.status,
        "feedback": m.feedback,
        "superseded_by": m.superseded_by,
        "created_at": m.created_at.isoformat(),
    }


def _load_conversation(session: Session, conversation_id: int, user_id: int) -> ConversationModel:
    c = session.get(ConversationModel, conversation_id)
    if c is None:
        raise ApiError("not_found", "会话不存在")
    check_ownership(c.user_id, user_id)
    return c


def _load_agent_run(session: Session, run_id: str, user_id: int) -> AgentRunModel:
    run = session.get(AgentRunModel, run_id)
    if run is None:
        raise ApiError("not_found", "运行不存在")
    check_ownership(run.user_id, user_id)
    return run


def _load_message(session: Session, message_id: int, user_id: int) -> MessageModel:
    m = session.get(MessageModel, message_id)
    if m is None:
        raise ApiError("not_found", "消息不存在")
    check_ownership(m.user_id, user_id)
    return m


def _active_run(session: Session, conversation_id: int, user_id: int) -> AgentRunModel | None:
    return (
        session.query(AgentRunModel)
        .filter(
            AgentRunModel.conversation_id == conversation_id,
            AgentRunModel.user_id == user_id,
            AgentRunModel.status.in_(orchestrator.ACTIVE_RUN_STATUSES),
        )
        .order_by(AgentRunModel.created_at.desc(), AgentRunModel.id.desc())
        .first()
    )


# ---------------------------------------------------------------------------
# 会话
# ---------------------------------------------------------------------------


@router.post("/chat/conversations")
def create_conversation(
    body: dict[str, Any] | None = None,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    title = ((body or {}).get("title") or "").strip() or "新会话"
    c = ConversationModel(user_id=user_id, title=title)
    session.add(c)
    session.commit()
    return JSONResponse(content=ok(_conversation_dict(c)), status_code=201)


@router.get("/chat/conversations")
def list_conversations(
    offset: int = 0,
    limit: int = 20,
    archived: bool = False,
    pinned: bool | None = None,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    offset, limit = page_params(offset, limit)
    q = session.query(ConversationModel).filter(
        ConversationModel.user_id == user_id,
        ConversationModel.archived.is_(archived),
    )
    if pinned is not None:
        q = q.filter(ConversationModel.pinned.is_(pinned))
    total = q.count()
    rows = (
        q.order_by(ConversationModel.pinned.desc(), ConversationModel.updated_at.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    return ok(Page(items=[_conversation_dict(c) for c in rows], total=total, offset=offset, limit=limit).as_dict())


@router.patch("/chat/conversations/{conversation_id}")
def update_conversation(
    conversation_id: int,
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    c = _load_conversation(session, conversation_id, user_id)
    if "title" in body:
        title = (body.get("title") or "").strip()
        if not title:
            raise ApiError("invalid_param", "title 不能为空")
        c.title = title
    if "pinned" in body:
        c.pinned = bool(body["pinned"])
    if "archived" in body:
        c.archived = bool(body["archived"])
    session.commit()
    return ok(_conversation_dict(c))


@router.delete("/chat/conversations/{conversation_id}")
def delete_conversation(
    conversation_id: int,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    c = _load_conversation(session, conversation_id, user_id)
    session.query(MessageModel).filter(MessageModel.conversation_id == c.id).delete()
    session.query(AgentRunModel).filter(AgentRunModel.conversation_id == c.id).delete()
    session.query(ConversationArtifactModel).filter(
        ConversationArtifactModel.conversation_id == c.id
    ).delete()
    session.delete(c)
    session.commit()
    return ok({"deleted": True})


@router.get("/chat/conversations/{conversation_id}/messages")
def list_messages(
    conversation_id: int,
    offset: int = 0,
    limit: int = 50,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    offset, limit = page_params(offset, limit)
    c = _load_conversation(session, conversation_id, user_id)
    base = session.query(MessageModel).filter(
        MessageModel.conversation_id == c.id,
        MessageModel.superseded_by.is_(None),  # 按分支隐藏被替换消息
    )
    total = base.count()
    rows = base.order_by(MessageModel.id.desc()).offset(offset).limit(limit).all()
    run_ids = {m.run_id for m in rows if m.run_id}
    runs = {
        r.id: r
        for r in session.query(AgentRunModel).filter(AgentRunModel.id.in_(run_ids)).all()
    } if run_ids else {}
    return ok(
        {
            "conversation_id": c.id,
            "messages": [_message_dict(m, runs.get(m.run_id)) for m in rows],
            "active_run": _run_dict(_active_run(session, c.id, user_id)),
            "has_more": offset + len(rows) < total,
        }
    )


# ---------------------------------------------------------------------------
# Agent 运行
# ---------------------------------------------------------------------------


def _run_dict(run: AgentRunModel | None) -> dict[str, Any] | None:
    if run is None:
        return None
    return {
        "id": run.id,
        "conversation_id": run.conversation_id,
        "kind": run.kind,
        "status": run.status,
        "approval_mode": run.approval_mode,
        "error": run.error,
        "events_url": f"/chat/runs/{run.id}/events",
        "created_at": run.created_at.isoformat(),
    }


@router.post("/chat/runs")
def submit_agent_run(
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    input_text = (body.get("input") or "").strip()
    if not input_text:
        raise ApiError("invalid_param", "input 必填")
    approval_mode = body.get("approval_mode") or "manual"
    if approval_mode not in ("manual", "auto"):
        raise ApiError("invalid_param", "approval_mode 必须为 manual/auto")
    conversation_id = body.get("conversation_id")
    if conversation_id is not None:
        conversation = _load_conversation(session, int(conversation_id), user_id)
    else:
        conversation = ConversationModel(user_id=user_id, title=input_text[:20])
        session.add(conversation)
        session.commit()
    ctx: dict[str, Any] = {}
    if body.get("active_strategy_id"):
        ctx["active_strategy_id"] = int(body["active_strategy_id"])
    if body.get("skill_id"):
        ctx["skill_id"] = body["skill_id"]
    # 受理点算力扣减：对话 run 5；余额不足 → quota_exceeded
    from app.services import wallet as wallet_service

    wallet_service.charge(session, user_id, "chat")
    run, user_msg, assistant_msg = orchestrator.accept_run(
        session,
        conversation=conversation,
        user_id=user_id,
        input_text=input_text,
        model=body.get("model"),
        reasoning_effort=body.get("reasoning_effort"),
        approval_mode=approval_mode,
        context=ctx,
    )
    orchestrator.start_agent_run(run.id)
    return JSONResponse(
        content=ok(
            {
                "conversation_id": conversation.id,
                "input_message_id": user_msg.id,
                "output_message_id": assistant_msg.id,
                "run_id": run.id,
                "status": run.status,
                "events_url": f"/chat/runs/{run.id}/events",
            }
        ),
        status_code=202,
    )


@router.post("/chat/runs/{run_id}/retry")
def retry_agent_run(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    """重试失败/取消的终态运行：以原 run 输入/模型/审批模式/上下文原子创建新运行。"""
    run = _load_agent_run(session, run_id, user_id)
    if run.status not in orchestrator.TERMINAL_STATUSES:
        raise ApiError("conflict", "仅 failed/cancelled 终态运行可重试")
    conversation = session.get(ConversationModel, run.conversation_id)
    if conversation is None:
        raise ApiError("not_found", "原运行所属会话不存在")
    # 受理点算力扣减：重试同样按对话 run 计费；余额不足 → quota_exceeded
    from app.services import wallet as wallet_service

    wallet_service.charge(session, user_id, "chat")
    ctx = dict(run.context or {})
    ctx["retried_from_run_id"] = run.id
    new_run, user_msg, assistant_msg = orchestrator.accept_run(
        session,
        conversation=conversation,
        user_id=user_id,
        input_text=run.input,
        model=run.model,
        reasoning_effort=run.reasoning_effort,
        approval_mode=run.approval_mode,
        context=ctx,
    )
    new_run.retried_from_run_id = run.id
    session.commit()
    orchestrator.start_agent_run(new_run.id)
    return JSONResponse(
        content=ok(
            {
                "conversation_id": conversation.id,
                "run_id": new_run.id,
                "retried_from_run_id": run.id,
                "status": new_run.status,
                "events_url": f"/chat/runs/{new_run.id}/events",
            }
        ),
        status_code=202,
    )


@router.post("/chat/runs/{run_id}/cancel")
def cancel_agent_run(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_agent_run(session, run_id, user_id)
    orchestrator.request_agent_cancel(session, run)
    return JSONResponse(content=ok(_run_dict(run)), status_code=202)


@router.get("/chat/runs/{run_id}/events")
async def stream_agent_run(
    request: Request,
    run_id: str,
    after_seq: int | None = None,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
):
    run = _load_agent_run(session, run_id, user_id)
    start = after_seq if after_seq is not None else parse_last_event_id(last_event_id)
    events = list(run.events or [])
    start = start if start is not None else -1

    async def gen():
        async for chunk in event_stream(events, start):
            yield chunk
        # 已到当前末尾：若仍在执行，客户端 EventSource 断线后自动重连续传
        if run.status not in orchestrator.TERMINAL_STATUSES:
            yield ": pending\n\n"

    return _streaming(gen())


def _streaming(agen) -> Response:
    from fastapi.responses import StreamingResponse

    return StreamingResponse(agen, media_type="text/event-stream")


# ---------------------------------------------------------------------------
# 审批
# ---------------------------------------------------------------------------


def _load_approval(session: Session, run: AgentRunModel, approval_id: int) -> ApprovalModel:
    a = session.get(ApprovalModel, approval_id)
    if a is None or a.run_id != run.id:
        raise ApiError("not_found", "审批不存在")
    check_ownership(a.user_id, run.user_id)
    return a


@router.get("/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/draft")
def get_approval_draft(
    run_id: str,
    approval_id: int,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_agent_run(session, run_id, user_id)
    a = _load_approval(session, run, approval_id)
    payload = a.payload or {}
    return ok(
        {
            "approval_id": a.id,
            "run_id": run.id,
            "kind": a.kind,
            "status": a.status,
            "name": payload.get("name"),
            "market": payload.get("market"),
            "description": payload.get("description"),
            "code": payload.get("code"),
            "code_hash": payload.get("code_hash"),
            "validation": a.validation or {},
            "expires_at": a.expires_at.isoformat(),
            "expired": orchestrator.approval_expired(a),
        }
    )


@router.post("/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve")
def resolve_approval_endpoint(
    run_id: str,
    approval_id: int,
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    decision = body.get("decision")
    if decision not in ("approved", "rejected"):
        raise ApiError("invalid_param", "decision 必须为 approved/rejected")
    run = _load_agent_run(session, run_id, user_id)
    a = _load_approval(session, run, approval_id)
    try:
        result, a = orchestrator.resolve_approval(session, run, a, decision)
    except TimeoutError:
        raise ApiError("conflict", "审批已过期，请重新发起")
    except ValueError:
        raise ApiError("conflict", "运行已不在等待审批状态")
    from app.core import audit as audit_service

    audit_service.audit(session, "approval", "resolve", user_id,
                        {"run_id": run_id, "approval_id": approval_id,
                         "kind": a.kind, "decision": decision, "result": result})
    session.commit()
    return ok(
        {
            "approval_id": a.id,
            "status": a.status,
            "decision": a.decision,
            "decided_at": a.decided_at.isoformat() if a.decided_at else None,
            "run_status": run.status,
            "idempotent": result == "already_decided",
        }
    )


# ---------------------------------------------------------------------------
# 消息反馈与重发
# ---------------------------------------------------------------------------


@router.put("/chat/messages/{message_id}/feedback")
def message_feedback(
    message_id: int,
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    feedback = body.get("feedback")
    if feedback not in ("like", "dislike", None):
        raise ApiError("invalid_param", "feedback 必须为 like/dislike/null")
    m = _load_message(session, message_id, user_id)
    m.feedback = feedback  # 互斥覆盖；null 撤销；重复设置幂等
    session.commit()
    return ok({"id": m.id, "feedback": m.feedback})


@router.post("/chat/messages/{message_id}/resend")
def resend_message(
    message_id: int,
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    m = _load_message(session, message_id, user_id)
    if m.role != "user":
        raise ApiError("invalid_param", "仅 user 消息可重发")
    conversation = _load_conversation(session, m.conversation_id, user_id)
    if _active_run(session, conversation.id, user_id) is not None:
        raise ApiError("conflict", "存在进行中的运行，请稍后重发")
    input_text = (body.get("input") or m.content or "").strip()
    if not input_text:
        raise ApiError("invalid_param", "input 必填")
    approval_mode = body.get("approval_mode") or "manual"
    if approval_mode not in ("manual", "auto"):
        raise ApiError("invalid_param", "approval_mode 必须为 manual/auto")
    # 原子地：旧分支消息全部标记 superseded，再创建新消息对与新运行
    now = utcnow()
    superseding = (
        session.query(MessageModel)
        .filter(
            MessageModel.conversation_id == conversation.id,
            MessageModel.superseded_by.is_(None),
            MessageModel.id >= m.id,
        )
        .all()
    )
    run, user_msg, assistant_msg = orchestrator.accept_run(
        session,
        conversation=conversation,
        user_id=user_id,
        input_text=input_text,
        model=body.get("model"),
        reasoning_effort=body.get("reasoning_effort"),
        approval_mode=approval_mode,
        context={"resend_of": m.id},
    )
    for old in superseding:
        old.superseded_by = user_msg.id
    session.commit()
    orchestrator.start_agent_run(run.id)
    return JSONResponse(
        content=ok(
            {
                "conversation_id": conversation.id,
                "input_message_id": user_msg.id,
                "output_message_id": assistant_msg.id,
                "run_id": run.id,
                "status": run.status,
                "events_url": f"/chat/runs/{run.id}/events",
                "superseded_count": len(superseding),
            }
        ),
        status_code=202,
    )


# ---------------------------------------------------------------------------
# 外部策略转写
# ---------------------------------------------------------------------------


@router.post("/chat/transcribe")
def transcribe(
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    source_code = (body.get("source_code") or "").strip()
    if not source_code:
        raise ApiError("invalid_param", "source_code 必填")
    source_platform = body.get("source_platform") or "auto"
    title = f"转写：{body.get('source_platform') or '自动识别'}"
    conversation = ConversationModel(
        user_id=user_id,
        title=title,
        context={
            "kind": "transcribe",
            "source_platform": source_platform,
            "source_code_hash": hashlib.sha256(source_code.encode("utf-8")).hexdigest()[:16],
            "source_code_excerpt": source_code[:500],
        },
    )
    session.add(conversation)
    session.commit()
    run, user_msg, assistant_msg = orchestrator.accept_run(
        session,
        conversation=conversation,
        user_id=user_id,
        input_text=f"转写以下外部策略代码（来源：{source_platform}）：\n{source_code}",
        run_kind="transcribe",
        context={
            "source_platform": source_platform,
            "source_code_hash": conversation.context["source_code_hash"],
        },
    )
    orchestrator.start_agent_run(run.id)
    return JSONResponse(
        content=ok(
            {
                "conversation_id": conversation.id,
                "input_message_id": user_msg.id,
                "output_message_id": assistant_msg.id,
                "run_id": run.id,
                "status": run.status,
                "events_url": f"/chat/runs/{run.id}/events",
            }
        ),
        status_code=202,
    )


# ---------------------------------------------------------------------------
# 会话产物
# ---------------------------------------------------------------------------


@router.get("/chat/conversations/{conversation_id}/artifacts")
def list_artifacts(
    conversation_id: int,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    c = _load_conversation(session, conversation_id, user_id)
    rows = (
        session.query(ConversationArtifactModel)
        .filter(ConversationArtifactModel.conversation_id == c.id)
        .order_by(ConversationArtifactModel.id.desc())
        .all()
    )
    items = []
    for row in rows:
        asset = session.get(AssetModel, row.asset_id)
        items.append(
            {
                "id": row.id,
                "asset_id": row.asset_id,
                "kind": row.kind,
                "name": asset.name if asset else None,
                "market": asset.market if asset else None,
                "created_at": row.created_at.isoformat(),
            }
        )
    return ok({"items": items, "total": len(items)})


@router.post("/chat/conversations/{conversation_id}/artifacts")
def create_artifact(
    conversation_id: int,
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    c = _load_conversation(session, conversation_id, user_id)
    asset_id = body.get("asset_id")
    asset = session.get(AssetModel, int(asset_id)) if asset_id else None
    if asset is None:
        raise ApiError("not_found", "资产不存在")
    check_ownership(asset.user_id, user_id)
    kind = body.get("kind") or asset.kind
    row = ConversationArtifactModel(
        conversation_id=c.id, user_id=user_id, asset_id=asset.id, kind=kind
    )
    session.add(row)
    session.commit()
    return JSONResponse(
        content=ok(
            {"id": row.id, "asset_id": row.asset_id, "kind": row.kind, "created_at": row.created_at.isoformat()}
        ),
        status_code=201,
    )
