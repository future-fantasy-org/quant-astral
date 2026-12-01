"""agent service: conversation / message / agent-run domain + HTTP routes (contract §2)."""
from __future__ import annotations

import concurrent.futures
import threading
import time
import uuid
from typing import Optional

from fastapi import APIRouter, Body, Depends, Request
from fastapi.responses import Response

from qalib import config
from qalib.envelope import (ApiError, CODE_BAD_PARAM, CODE_NOT_FOUND,
                            CODE_STATE_CONFLICT, ok, page)
from qalib.jwt_auth import current_user
from qalib.sse import sse_format, sse_response

from . import db as agentdb  # noqa: F401  (re-exported for orchestrator: cs.db)
from .db import db, new_id, now
from .llm.templates import templates_payload
from .models_admin import list_visible_models, resolve_run_model
import json

executor = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="qa-agent")

TERMINAL = ("succeeded", "failed", "cancelled")
REASONING_EFFORTS = ["low", "medium", "high"]

# per-run options not modeled in agent_runs (skills / active assets / translate ctx / message ids)
_RUN_OPTS: dict[str, dict] = {}
_OPTS_LOCK = threading.Lock()


def get_run_options(run_id: str) -> dict:
    with _OPTS_LOCK:
        return dict(_RUN_OPTS.get(run_id) or {})


def _j(obj) -> str:
    return json.dumps(obj, ensure_ascii=False)


def _uj(s: Optional[str], default=None):
    if not s:
        return default
    try:
        return json.loads(s)
    except Exception:
        return default


# ---------------------------------------------------------------- events (in-memory log)

_EVENT_LOG: dict[str, list[dict]] = {}
_EVENT_LOCK = threading.Lock()


def emit(run_id: str, type_: str, data: Optional[dict] = None) -> int:
    with _EVENT_LOCK:
        evs = _EVENT_LOG.setdefault(run_id, [])
        seq = len(evs) + 1
        ev = {"run_id": run_id, "seq": seq, "type": type_, "ts": now()}
        if data:
            ev.update(data)
        evs.append(ev)
        return seq


def reconstruct_events(run_id: str) -> list[dict]:
    """Best-effort event replay from persisted state (e.g. after process restart)."""
    row = db.one("SELECT * FROM agent_runs WHERE id=?", (run_id,))
    if row is None:
        return []
    evs: list[dict] = []

    def add(type_: str, data: Optional[dict] = None) -> None:
        ev = {"run_id": run_id, "seq": len(evs) + 1, "type": type_, "ts": row["created_at"]}
        if data:
            ev.update(data)
        evs.append(ev)

    add("run_started", {"conversation_id": row["conversation_id"]})
    msgs = db.all(
        "SELECT * FROM messages WHERE conversation_id=? AND role='assistant' AND created_at>=? ORDER BY created_at",
        (row["conversation_id"], row["created_at"]),
    )
    for m in msgs:
        for part in _uj(m["parts"], []) or []:
            add("part_created", {"message_id": m["id"], "part": part})
            if part.get("kind") == "activity":
                add("tool_call", {"tool": (part.get("data") or {}).get("tool"),
                                  "args": (part.get("data") or {}).get("args"),
                                  "result_summary": (part.get("data") or {}).get("result_summary"),
                                  "part_id": part.get("part_id")})
    for a in db.all("SELECT * FROM approvals WHERE run_id=?", (run_id,)):
        add("approval_required", {"approval_id": a["id"], "action": a["kind"], "target": a["kind"], "summary": a["summary"]})
    if row["status"] in TERMINAL:
        add("run_finished", {"status": row["status"], **({"error": row["error"]} if row["error"] else {})})
    return evs


def collect_events(run_id: str) -> list[dict]:
    with _EVENT_LOCK:
        evs = _EVENT_LOG.get(run_id)
        if evs is not None:
            return list(evs)
    return reconstruct_events(run_id)


def run_terminal(run_id: str) -> Optional[str]:
    st = db.val("SELECT status FROM agent_runs WHERE id=?", (run_id,))
    return st if st in TERMINAL else None


def cancel_requested(run_id: str) -> bool:
    return db.val("SELECT status FROM agent_runs WHERE id=?", (run_id,)) == "cancelling"


# ---------------------------------------------------------------- message parts

def _new_part_id() -> str:
    return "pt_" + uuid.uuid4().hex[:16]


def _load_message(message_id: str):
    return db.one("SELECT * FROM messages WHERE id=?", (message_id,))


def _save_parts(message_id: str, parts: list, content: Optional[str] = None) -> None:
    with db.tx() as conn:
        if content is None:
            conn.execute("UPDATE messages SET parts=? WHERE id=?", (_j(parts), message_id))
        else:
            conn.execute("UPDATE messages SET parts=?, content=? WHERE id=?", (_j(parts), content, message_id))


def _refresh_content(message_id: str) -> str:
    m = _load_message(message_id)
    parts = _uj(m["parts"], []) or []
    content = "\n".join(p.get("content", "") for p in parts if p.get("kind") == "text" and p.get("content"))
    _save_parts(message_id, parts, content)
    return content


def add_part(run_id: str, message_id: str, kind: str, type_: str, status: str = "done",
             content: str = "", data: Optional[dict] = None) -> dict:
    part = {"part_id": _new_part_id(), "kind": kind, "type": type_, "status": status,
            "content": content, "data": data, "seq_start": None, "seq_end": None}
    seq = emit(run_id, "part_created", {"message_id": message_id, "part": part})
    part["seq_start"] = part["seq_end"] = seq
    m = _load_message(message_id)
    parts = _uj(m["parts"], []) or []
    parts.append(part)
    _save_parts(message_id, parts)
    if kind == "text":
        _refresh_content(message_id)
    return part


def append_text(run_id: str, message_id: str, part_id: str, delta: str) -> None:
    emit(run_id, "part_appended", {"message_id": message_id, "part_id": part_id, "delta": delta})
    m = _load_message(message_id)
    parts = _uj(m["parts"], []) or []
    for p in parts:
        if p.get("part_id") == part_id:
            p["content"] = (p.get("content") or "") + delta
    _save_parts(message_id, parts)          # persist the mutated part content
    _refresh_content(message_id)            # then rebuild message.content from parts


def update_part(run_id: str, message_id: str, part_id: str, *, status: Optional[str] = None,
                content: Optional[str] = None, data: Optional[dict] = None) -> None:
    m = _load_message(message_id)
    parts = _uj(m["parts"], []) or []
    for p in parts:
        if p.get("part_id") == part_id:
            if status is not None:
                p["status"] = status
            if content is not None:
                p["content"] = content
            if data is not None:
                p["data"] = data
    _save_parts(message_id, parts)
    if any(p.get("part_id") == part_id and p.get("kind") == "text" for p in parts):
        _refresh_content(message_id)
    seq = emit(run_id, "part_updated", {"message_id": message_id, "part_id": part_id, "patch": {
        "status": status, "content": content, "data": data}})
    for p in parts:
        if p.get("part_id") == part_id:
            p["seq_end"] = seq
    _save_parts(message_id, parts)


# ---------------------------------------------------------------- conversations

def _conv_dict(row) -> dict:
    active = db.one(
        "SELECT id FROM agent_runs WHERE conversation_id=? AND status NOT IN ('succeeded','failed','cancelled') LIMIT 1",
        (row["id"],),
    )
    return {
        "id": row["id"], "title": row["title"], "last_message_at": row["last_message_at"],
        "pinned": bool(row["pinned"]), "archived": bool(row["archived"]),
        "active": active is not None, "unread": 0,
    }


def get_conversation(user_id: str, conversation_id: str):
    row = db.one("SELECT * FROM conversations WHERE id=? AND user_id=?", (conversation_id, user_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "会话不存在")
    return row


def list_conversations(user_id: str, offset: int, limit: int, archived: Optional[bool]) -> dict:
    where = "user_id=?"
    args: list = [user_id]
    if archived is not None:
        where += " AND archived=?"
        args.append(1 if archived else 0)
    total = db.val(f"SELECT COUNT(*) FROM conversations WHERE {where}", tuple(args))
    rows = db.all(
        f"SELECT * FROM conversations WHERE {where} ORDER BY pinned DESC, COALESCE(last_message_at, created_at) DESC LIMIT ? OFFSET ?",
        tuple(args) + (limit, offset),
    )
    return page([_conv_dict(r) for r in rows], total, offset, limit)


def create_conversation(user_id: str, title: Optional[str]) -> dict:
    cid = new_id("cv")
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO conversations(id, user_id, title, created_at) VALUES(?,?,?,?)",
            (cid, user_id, (title or "新会话").strip()[:60] or "新会话", now()),
        )
    return _conv_dict(get_conversation(user_id, cid))


def patch_conversation(user_id: str, conversation_id: str, patch: dict) -> dict:
    row = get_conversation(user_id, conversation_id)
    sets, args = [], []
    if "title" in patch and patch["title"] is not None:
        sets.append("title=?"); args.append(str(patch["title"]).strip()[:60] or row["title"])
    if "pinned" in patch and patch["pinned"] is not None:
        sets.append("pinned=?"); args.append(1 if patch["pinned"] else 0)
    if "archived" in patch and patch["archived"] is not None:
        sets.append("archived=?"); args.append(1 if patch["archived"] else 0)
    if sets:
        with db.tx() as conn:
            conn.execute(f"UPDATE conversations SET {', '.join(sets)} WHERE id=?", (*args, conversation_id))
    return _conv_dict(get_conversation(user_id, conversation_id))


def delete_conversation(user_id: str, conversation_id: str) -> None:
    get_conversation(user_id, conversation_id)
    with db.tx() as conn:
        conn.execute("DELETE FROM messages WHERE conversation_id=?", (conversation_id,))
        conn.execute("DELETE FROM agent_runs WHERE conversation_id=?", (conversation_id,))
        conn.execute("DELETE FROM conversation_artifacts WHERE conversation_id=?", (conversation_id,))
        conn.execute("DELETE FROM conversations WHERE id=?", (conversation_id,))


# ---------------------------------------------------------------- messages

def _msg_dict(row) -> dict:
    return {
        "id": row["id"], "role": row["role"], "content": row["content"],
        "parts": _uj(row["parts"], []) or [], "feedback": row["feedback"],
        "status": row["status"], "error": row["error"], "created_at": row["created_at"],
    }


def list_messages(user_id: str, conversation_id: str, offset: int, limit: int) -> dict:
    get_conversation(user_id, conversation_id)
    rows = db.all(
        "SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at ASC, CASE WHEN role='user' THEN 0 ELSE 1 END ASC LIMIT ? OFFSET ?",
        (conversation_id, limit, offset),
    )
    total = db.val("SELECT COUNT(*) FROM messages WHERE conversation_id=?", (conversation_id,))
    active = db.all(
        "SELECT id AS run_id, status FROM agent_runs WHERE conversation_id=? AND status NOT IN ('succeeded','failed','cancelled')",
        (conversation_id,),
    )
    return {
        "conversation_id": conversation_id,
        "messages": [_msg_dict(r) for r in rows],
        "active_runs": [{"run_id": r["run_id"], "status": r["status"]} for r in active],
        "has_more": offset + limit < total,
    }


def set_feedback(user_id: str, message_id: str, feedback: Optional[str]) -> dict:
    row = db.one("SELECT m.* FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=? AND c.user_id=?",
                 (message_id, user_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "消息不存在")
    if feedback not in (None, "like", "dislike"):
        raise ApiError(CODE_BAD_PARAM, "feedback 取值必须是 like/dislike/null")
    with db.tx() as conn:
        conn.execute("UPDATE messages SET feedback=? WHERE id=?", (feedback, message_id))
    return _msg_dict(_load_message(message_id))


def list_history_messages(conversation_id: str, exclude_ids: Optional[set[str]] = None,
                          limit: int = 24) -> list[dict]:
    """Return prior completed/partial messages in chronological order for LLM context."""
    rows = db.all(
        "SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at DESC, CASE WHEN role='assistant' THEN 0 ELSE 1 END ASC, id DESC LIMIT ?",
        (conversation_id, limit + 4),
    )
    excl = exclude_ids or set()
    items = [_msg_dict(r) for r in reversed(rows) if r["id"] not in excl]
    if len(items) > limit:
        items = items[-limit:]
    # Trim leading assistant messages so history always starts on a user turn
    while items and items[0].get("role") != "user":
        items.pop(0)
    return items


def latest_conversation_artifacts(conversation_id: str) -> dict[str, str]:
    """Return latest linked asset_id per asset_type (e.g. {'strategy': 'st...', 'factor': 'fc...'})."""
    rows = db.all(
        "SELECT asset_type, asset_id FROM conversation_artifacts WHERE conversation_id=? ORDER BY created_at ASC, asset_id ASC",
        (conversation_id,),
    )
    return {r["asset_type"]: r["asset_id"] for r in rows if r["asset_type"] and r["asset_id"]}


def resend(user: dict, message_id: str, body: dict) -> dict:
    row = db.one("SELECT m.* FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=? AND c.user_id=?",
                 (message_id, user["id"]))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "消息不存在")
    with db.tx() as conn:
        conn.execute("DELETE FROM messages WHERE conversation_id=? AND (created_at>? OR id=?)",
                     (row["conversation_id"], row["created_at"], message_id))
    return start_agent_run(
        user, conversation_id=row["conversation_id"], input_text=str(body.get("input") or row["content"]),
        model=body.get("model"), reasoning_effort=body.get("reasoning_effort"),
        approval_mode=body.get("approval_mode"),
        active_strategy_id=body.get("active_strategy_id"),
        active_factor_id=body.get("active_factor_id"),
    )


# ---------------------------------------------------------------- agent runs

def start_agent_run(user: dict, conversation_id: Optional[str], input_text: str,
                    model: Optional[str] = None, reasoning_effort: Optional[str] = None,
                    approval_mode: str = "ask", active_strategy_id: Optional[str] = None,
                    active_factor_id: Optional[str] = None, skill_ids: Optional[list] = None,
                    template_id: Optional[str] = None, translate_ctx: Optional[dict] = None) -> dict:
    input_text = (input_text or "").strip()
    if not input_text and not translate_ctx:
        raise ApiError(CODE_BAD_PARAM, "input 不能为空")
    if approval_mode not in ("ask", "auto"):
        raise ApiError(CODE_BAD_PARAM, "approval_mode 必须是 ask/auto")
    if reasoning_effort and reasoning_effort not in REASONING_EFFORTS:
        raise ApiError(CODE_BAD_PARAM, f"reasoning_effort 取值 {REASONING_EFFORTS}")
    if conversation_id:
        get_conversation(user["id"], conversation_id)
    else:
        conv = create_conversation(user["id"], input_text[:20])
        conversation_id = conv["id"]

    model_cfg = resolve_run_model(user, model)
    resolved_model = model_cfg["id"]
    run_id = new_id("ar")
    input_mid = new_id("msg")
    output_mid = new_id("msg")
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO messages(id, conversation_id, role, content, status, created_at) VALUES(?,?,?,?,?,?)",
            (input_mid, conversation_id, "user", input_text, "done", now()),
        )
        conn.execute(
            "INSERT INTO messages(id, conversation_id, role, content, status, created_at) VALUES(?,?,?,?,?,?)",
            (output_mid, conversation_id, "assistant", "", "pending", now()),
        )
        conn.execute(
            "INSERT INTO agent_runs(id, conversation_id, user_id, input, model, reasoning_effort, approval_mode, status, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (run_id, conversation_id, user["id"], input_text, resolved_model,
             reasoning_effort or "medium", approval_mode, "queued", now()),
        )
        conn.execute("UPDATE conversations SET last_message_at=? WHERE id=?", (now(), conversation_id))
    with _OPTS_LOCK:
        _RUN_OPTS[run_id] = {
            "skill_ids": skill_ids or [], "active_strategy_id": active_strategy_id,
            "active_factor_id": active_factor_id, "template_id": template_id,
            "translate_ctx": translate_ctx, "input_message_id": input_mid,
            "output_message_id": output_mid, "user": dict(user),
            "model_cfg": model_cfg,
        }
    executor.submit(_run_agent, run_id)
    return {
        "conversation_id": conversation_id,
        "input_message_id": input_mid,
        "output_message_id": output_mid,
        "run_id": run_id,
        "events_url": f"{config.API_PREFIX}/chat/runs/{run_id}/events",
        "status": "queued",
    }


def _run_agent(run_id: str) -> None:
    from .llm import orchestrator  # lazy: avoids import cycle
    try:
        orchestrator.execute_run(run_id)
    except Exception as e:
        try:
            finish_run(run_id, "failed", f"{type(e).__name__}: {e}")
        except Exception:
            pass


def get_run(user_id: str, run_id: str):
    row = db.one("SELECT * FROM agent_runs WHERE id=?", (run_id,))
    if not row or row["user_id"] != user_id:
        raise ApiError(CODE_NOT_FOUND, "运行不存在")
    return row


def run_dict(row) -> dict:
    return {
        "run_id": row["id"], "conversation_id": row["conversation_id"], "status": row["status"],
        "model": row["model"], "reasoning_effort": row["reasoning_effort"],
        "approval_mode": row["approval_mode"], "provider": row["provider"],
        "input": row["input"], "error": row["error"],
        "created_at": row["created_at"], "finished_at": row["finished_at"],
    }


def set_run_status(run_id: str, status: str, error: Optional[str] = None, provider: Optional[str] = None) -> None:
    with db.tx() as conn:
        conn.execute("UPDATE agent_runs SET status=?, error=COALESCE(?, error), provider=COALESCE(?, provider) WHERE id=?",
                     (status, error, provider, run_id))


def _output_message_id(run_id: str) -> Optional[str]:
    opts = get_run_options(run_id)
    if opts.get("output_message_id"):
        return opts["output_message_id"]
    row = db.one("SELECT * FROM agent_runs WHERE id=?", (run_id,))
    if row is None:
        return None
    m = db.one(
        "SELECT id FROM messages WHERE conversation_id=? AND role='assistant' AND created_at>=? ORDER BY created_at LIMIT 1",
        (row["conversation_id"], row["created_at"]),
    )
    return m["id"] if m else None


def output_message_id(run_id: str) -> Optional[str]:
    return _output_message_id(run_id)


def finish_run(run_id: str, status: str, error: Optional[str] = None) -> None:
    row = db.one("SELECT * FROM agent_runs WHERE id=?", (run_id,))
    if row is None:
        return
    mid = _output_message_id(run_id)
    with db.tx() as conn:
        conn.execute("UPDATE agent_runs SET status=?, error=?, finished_at=? WHERE id=?",
                     (status, error, now(), run_id))
        if mid:
            conn.execute("UPDATE messages SET status=?, error=? WHERE id=?",
                         ("done" if status == "succeeded" else status, error, mid))
    emit(run_id, "run_finished", {"status": status, **({"error": error} if error else {})})


def cancel_run(user_id: str, run_id: str) -> None:
    row = get_run(user_id, run_id)
    if row["status"] in TERMINAL:
        raise ApiError(CODE_STATE_CONFLICT, "运行已结束，不能取消")
    set_run_status(run_id, "cancelling")


def touch_output_message(run_id: str, status: str, error: Optional[str] = None) -> None:
    mid = _output_message_id(run_id)
    row = db.one("SELECT conversation_id FROM agent_runs WHERE id=?", (run_id,))
    if not mid or row is None:
        return
    with db.tx() as conn:
        conn.execute("UPDATE messages SET status=?, error=? WHERE id=?", (status, error, mid))
        conn.execute("UPDATE conversations SET last_message_at=? WHERE id=?", (now(), row["conversation_id"]))


# ---------------------------------------------------------------- approvals

def create_approval(run_id: str, kind: str, payload: dict, summary: str) -> str:
    aid = new_id("ap")
    with db.tx() as conn:
        conn.execute("INSERT INTO approvals(id, run_id, kind, payload, summary, created_at) VALUES(?,?,?,?,?,?)",
                     (aid, run_id, kind, _j(payload), summary, now()))
    return aid


def get_approval(user_id: str, run_id: str, approval_id: str):
    a = db.one("SELECT a.* FROM approvals a JOIN agent_runs r ON r.id=a.run_id WHERE a.id=? AND r.id=? AND r.user_id=?",
               (approval_id, run_id, user_id))
    if not a:
        raise ApiError(CODE_NOT_FOUND, "审批不存在")
    return a


def approval_draft(user_id: str, run_id: str, approval_id: str) -> dict:
    a = get_approval(user_id, run_id, approval_id)
    return {"approval_id": a["id"], "run_id": run_id, "action": a["kind"],
            "status": a["status"], "summary": a["summary"], "draft": _uj(a["payload"], {})}


def resolve_approval(user_id: str, run_id: str, approval_id: str, decision: str) -> dict:
    if decision not in ("approve", "reject"):
        raise ApiError(CODE_BAD_PARAM, "decision 必须是 approve/reject")
    a = get_approval(user_id, run_id, approval_id)
    if a["status"] != "pending":
        raise ApiError(CODE_STATE_CONFLICT, f"审批已处理（当前状态 {a['status']}）")
    status = "approved" if decision == "approve" else "rejected"
    with db.tx() as conn:
        conn.execute("UPDATE approvals SET status=?, decision_at=? WHERE id=?", (status, now(), approval_id))
    # reflect the decision on the approval part immediately so every client
    # (even if the orchestrator thread is slow or gone) sees the card resolve
    msgs = db.all(
        "SELECT m.id, m.parts FROM messages m JOIN agent_runs r ON r.conversation_id=m.conversation_id "
        "WHERE r.id=? AND m.role='assistant'", (run_id,))
    for m in msgs:
        parts = _uj(m["parts"], []) or []
        changed = False
        for p_ in parts:
            d = p_.get("data") or {}
            if p_.get("kind") == "approval" and d.get("approval_id") == approval_id and p_.get("status") == "pending":
                d2 = dict(d); d2["result"] = status
                p_["status"] = status; p_["data"] = d2
                changed = True
                emit(run_id, "part_updated", {"message_id": m["id"], "part_id": p_.get("part_id"),
                                              "patch": {"status": status, "data": d2}})
        if changed:
            with db.tx() as conn:
                conn.execute("UPDATE messages SET parts=? WHERE id=?", (_j(parts), m["id"]))
    return {"approval_id": approval_id, "status": status}


def wait_approval(run_id: str, approval_id: str, timeout: float = 600.0) -> str:
    deadline = time.time() + timeout
    while time.time() < deadline:
        st = db.val("SELECT status FROM approvals WHERE id=?", (approval_id,))
        if st in ("approved", "rejected", "expired"):
            return st
        if cancel_requested(run_id):
            return "cancelled"
        time.sleep(1.0)
    with db.tx() as conn:
        conn.execute("UPDATE approvals SET status='expired', decision_at=? WHERE id=? AND status='pending'",
                     (now(), approval_id))
    return "expired"


def link_artifact(conversation_id: str, asset_type: str, asset_id: str) -> None:
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO conversation_artifacts(conversation_id, asset_type, asset_id, created_at) VALUES(?,?,?,?) "
            "ON CONFLICT(conversation_id, asset_type, asset_id) DO UPDATE SET created_at=excluded.created_at",
            (conversation_id, asset_type, asset_id, now()),
        )


# ---------------------------------------------------------------- models & templates & translate

def list_models() -> list[dict]:
    return [{"id": config.LLM_MODEL, "name": config.LLM_MODEL, "reasoning_efforts": list(REASONING_EFFORTS)}]


def list_templates() -> list[dict]:
    return templates_payload()


def start_translate(user: dict, source_platform: str, code: str) -> dict:
    if source_platform not in ("auto", "tbqy", "vnpy", "mt5"):
        raise ApiError(CODE_BAD_PARAM, "source_platform 必须是 auto/tbqy/vnpy/mt5")
    if not (code or "").strip():
        raise ApiError(CODE_BAD_PARAM, "code 不能为空")
    conv = create_conversation(user["id"], f"转写 {source_platform} 策略")
    return start_agent_run(
        user, conversation_id=conv["id"],
        input_text=f"请把以下 {source_platform} 平台代码转写为本平台策略：\n```\n{code[:4000]}\n```",
        translate_ctx={"source_platform": source_platform, "code": code[:20000]},
    )


# ==================================================================== HTTP routes

PREFIX = config.API_PREFIX
UserDep = Depends(current_user)
router = APIRouter()


@router.get(PREFIX + "/chat/conversations")
def r_list_conversations(user: dict = UserDep, offset: int = 0, limit: int = 20,
                         archived: Optional[bool] = None):
    return ok(list_conversations(user["id"], offset, min(limit, 100), archived))


@router.post(PREFIX + "/chat/conversations")
def r_create_conversation(user: dict = UserDep, body: dict = Body(default={})):
    return ok(create_conversation(user["id"], body.get("title")), 201)


@router.patch(PREFIX + "/chat/conversations/{conversation_id}")
def r_patch_conversation(conversation_id: str, user: dict = UserDep, body: dict = Body(default={})):
    return ok(patch_conversation(user["id"], conversation_id, body))


@router.delete(PREFIX + "/chat/conversations/{conversation_id}")
def r_delete_conversation(conversation_id: str, user: dict = UserDep):
    delete_conversation(user["id"], conversation_id)
    return ok(None)


@router.get(PREFIX + "/chat/conversations/{conversation_id}/messages")
def r_list_messages(conversation_id: str, user: dict = UserDep, offset: int = 0, limit: int = 20):
    return ok(list_messages(user["id"], conversation_id, offset, min(limit, 100)))


@router.put(PREFIX + "/chat/messages/{message_id}/feedback")
def r_set_feedback(message_id: str, user: dict = UserDep, body: dict = Body(default={})):
    return ok(set_feedback(user["id"], message_id, body.get("feedback")))


@router.post(PREFIX + "/chat/messages/{message_id}/resend")
def r_resend(message_id: str, user: dict = UserDep, body: dict = Body(default={})):
    return ok(resend(user, message_id, body), 202)


@router.post(PREFIX + "/chat/runs")
def r_start_run(user: dict = UserDep, body: dict = Body(...)):
    payload = start_agent_run(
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


@router.post(PREFIX + "/chat/runs/{run_id}/cancel")
def r_cancel_run(run_id: str, user: dict = UserDep):
    cancel_run(user["id"], run_id)
    return Response(status_code=204)


@router.get(PREFIX + "/chat/runs/{run_id}")
def r_get_run(run_id: str, user: dict = UserDep):
    return ok(run_dict(get_run(user["id"], run_id)))


@router.get(PREFIX + "/chat/runs/{run_id}/events")
async def r_run_events(run_id: str, request: Request, user: dict = UserDep):
    get_run(user["id"], run_id)
    last_seq = 0
    header = request.headers.get("last-event-id")
    if header:
        try:
            last_seq = int(header)
        except ValueError:
            last_seq = 0

    async def gen():
        nonlocal last_seq
        deadline = time.time() + 600
        while time.time() < deadline:
            events = collect_events(run_id)
            finished = bool(events) and events[-1].get("type") == "run_finished"
            for ev in events:
                if ev["seq"] > last_seq:
                    last_seq = ev["seq"]
                    data = {k: v for k, v in ev.items() if k != "type"}
                    yield sse_format(ev["type"], data, seq=ev["seq"])
            if finished:
                break
            await _sleep()

    return sse_response(gen())


async def _sleep():
    import asyncio
    await asyncio.sleep(0.5)


@router.get(PREFIX + "/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/draft")
def r_approval_draft(run_id: str, approval_id: str, user: dict = UserDep):
    return ok(approval_draft(user["id"], run_id, approval_id))


@router.post(PREFIX + "/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve")
def r_resolve_approval(run_id: str, approval_id: str, user: dict = UserDep, body: dict = Body(...)):
    return ok(resolve_approval(user["id"], run_id, approval_id, str(body.get("decision") or "")))


@router.get(PREFIX + "/chat/templates")
def r_templates(user: dict = UserDep):
    return ok(list_templates())


@router.get(PREFIX + "/chat/models")
def r_models(user: dict = UserDep):
    return ok(list_visible_models(user))


@router.post(PREFIX + "/chat/translate")
def r_translate(user: dict = UserDep, body: dict = Body(...)):
    return ok(start_translate(user, str(body.get("source_platform") or "auto"), str(body.get("code") or "")), 202)
