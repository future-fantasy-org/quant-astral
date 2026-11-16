"""Chat / Agent domain routes (contract §2)."""
from __future__ import annotations

import asyncio
import time
from typing import Optional

from fastapi import APIRouter, Body, Request
from fastapi.responses import Response

from ..core.auth import UserDep
from ..core.envelope import ok
from ..core.sse import sse_format, sse_response
from ..services import chat_service as cs

router = APIRouter(tags=["chat"])  # prefix applied by app.main (API_PREFIX)


# ---------------------------------------------------------------- conversations

@router.get("/chat/conversations")
def list_conversations(user: dict = UserDep, offset: int = 0, limit: int = 20,
                       archived: Optional[bool] = None):
    return ok(cs.list_conversations(user["id"], offset, min(limit, 100), archived))


@router.post("/chat/conversations")
def create_conversation(user: dict = UserDep, body: dict = Body(default={})):
    return ok(cs.create_conversation(user["id"], body.get("title")), 201)


@router.patch("/chat/conversations/{conversation_id}")
def patch_conversation(conversation_id: str, user: dict = UserDep, body: dict = Body(default={})):
    return ok(cs.patch_conversation(user["id"], conversation_id, body))


@router.delete("/chat/conversations/{conversation_id}")
def delete_conversation(conversation_id: str, user: dict = UserDep):
    cs.delete_conversation(user["id"], conversation_id)
    return ok(None)


# ---------------------------------------------------------------- messages

@router.get("/chat/conversations/{conversation_id}/messages")
def list_messages(conversation_id: str, user: dict = UserDep, offset: int = 0, limit: int = 20):
    return ok(cs.list_messages(user["id"], conversation_id, offset, min(limit, 100)))


@router.put("/chat/messages/{message_id}/feedback")
def set_feedback(message_id: str, user: dict = UserDep, body: dict = Body(default={})):
    return ok(cs.set_feedback(user["id"], message_id, body.get("feedback")))


@router.post("/chat/messages/{message_id}/resend")
def resend(message_id: str, user: dict = UserDep, body: dict = Body(default={})):
    return ok(cs.resend(user, message_id, body), 202)


# ---------------------------------------------------------------- runs

@router.post("/chat/runs")
def start_run(user: dict = UserDep, body: dict = Body(...)):
    payload = cs.start_agent_run(
        user,
        conversation_id=body.get("conversation_id"),
        input_text=str(body.get("input") or ""),
        model=body.get("model"),
        reasoning_effort=body.get("reasoning_effort"),
        approval_mode=body.get("approval_mode") or "ask",
        active_strategy_id=body.get("active_strategy_id"),
        active_factor_id=body.get("active_factor_id"),
        skill_ids=body.get("skill_ids") or [],
        template_id=body.get("template_id"),
    )
    return ok(payload, 202)


@router.post("/chat/runs/{run_id}/cancel")
def cancel_run(run_id: str, user: dict = UserDep):
    cs.cancel_run(user["id"], run_id)
    return Response(status_code=204)


@router.get("/chat/runs/{run_id}")
def get_run(run_id: str, user: dict = UserDep):
    return ok(cs.run_dict(cs.get_run(user["id"], run_id)))


@router.get("/chat/runs/{run_id}/events")
async def run_events(run_id: str, request: Request, user: dict = UserDep):
    cs.get_run(user["id"], run_id)
    last_seq = 0
    header = request.headers.get("last-event-id") or request.headers.get("Last-Event-ID")
    if header:
        try:
            last_seq = int(header)
        except ValueError:
            last_seq = 0

    async def gen():
        nonlocal last_seq
        deadline = time.time() + 600
        while time.time() < deadline:
            events = cs.collect_events(run_id)
            finished = bool(events) and events[-1].get("type") == "run_finished"
            for ev in events:
                if ev["seq"] > last_seq:
                    last_seq = ev["seq"]
                    data = {k: v for k, v in ev.items() if k != "type"}
                    yield sse_format(ev["type"], data, seq=ev["seq"])
            if finished:
                break
            await asyncio.sleep(0.5)

    return sse_response(gen())


# ---------------------------------------------------------------- approvals

@router.get("/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/draft")
def approval_draft(run_id: str, approval_id: str, user: dict = UserDep):
    return ok(cs.approval_draft(user["id"], run_id, approval_id))


@router.post("/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve")
def resolve_approval(run_id: str, approval_id: str, user: dict = UserDep, body: dict = Body(...)):
    return ok(cs.resolve_approval(user["id"], run_id, approval_id, str(body.get("decision") or "")))


# ---------------------------------------------------------------- templates / models / translate

@router.get("/chat/templates")
def templates(user: dict = UserDep):
    return ok(cs.list_templates())


@router.get("/chat/models")
def models(user: dict = UserDep):
    return ok(cs.list_models())


@router.post("/chat/translate")
def translate(user: dict = UserDep, body: dict = Body(...)):
    payload = cs.start_translate(user, str(body.get("source_platform") or "auto"), str(body.get("code") or ""))
    return ok(payload, 202)
