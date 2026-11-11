# 对话服务：会话/消息/部件投影/反馈/重发
import json

from ..core.errors import ApiError
from ..models.db import db, new_id, now_iso


def _conv(conv_id: str, user_id: str) -> dict:
    conv = db.one("SELECT * FROM conversations WHERE id=?", (conv_id,))
    if conv is None:
        raise ApiError(40401, "会话不存在")
    if conv["user_id"] != user_id:
        raise ApiError(40301, "无权限访问该会话")
    return conv


def _touch(conv_id: str):
    db.execute("UPDATE conversations SET updated_at=?, last_message_at=? WHERE id=?",
               (now_iso(), now_iso(), conv_id))


def list_conversations(user_id: str, archived: bool = False, offset: int = 0, limit: int = 20) -> list[dict]:
    rows = db.query("SELECT * FROM conversations WHERE user_id=? AND archived=? "
                    "ORDER BY pinned DESC, COALESCE(last_message_at, updated_at) DESC",
                    (user_id, 1 if archived else 0))
    out = []
    for r in rows[offset:offset + limit]:
        active = db.one("SELECT COUNT(*) AS n FROM chat_runs WHERE conversation_id=? AND status IN ('queued','running','waiting_approval')",
                        (r["id"],))
        out.append({"id": r["id"], "title": r["title"], "last_message_at": r["last_message_at"],
                    "pinned": bool(r["pinned"]), "archived": bool(r["archived"]),
                    "active": active["n"] > 0, "unread": False})
    return out


def create_conversation(user_id: str, title: str | None = None) -> dict:
    cid = new_id()
    db.execute("INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?)",
               (cid, user_id, (title or "新会话")[:60], now_iso(), now_iso()))
    return get_conversation(cid, user_id)


def get_conversation(conv_id: str, user_id: str) -> dict:
    r = _conv(conv_id, user_id)
    return {"id": r["id"], "title": r["title"], "last_message_at": r["last_message_at"],
            "pinned": bool(r["pinned"]), "archived": bool(r["archived"]), "active": False, "unread": False}


def patch_conversation(conv_id: str, user_id: str, body: dict) -> dict:
    _conv(conv_id, user_id)
    sets, args = [], []
    if "title" in body:
        sets.append("title=?"); args.append((body["title"] or "新会话")[:60])
    if "pinned" in body:
        sets.append("pinned=?"); args.append(1 if body["pinned"] else 0)
    if "archived" in body:
        sets.append("archived=?"); args.append(1 if body["archived"] else 0)
    if sets:
        sets.append("updated_at=?"); args.append(now_iso())
        args.append(conv_id)
        db.execute(f"UPDATE conversations SET {', '.join(sets)} WHERE id=?", args)
    return get_conversation(conv_id, user_id)


def delete_conversation(conv_id: str, user_id: str):
    _conv(conv_id, user_id)
    msgs = db.query("SELECT id FROM messages WHERE conversation_id=?", (conv_id,))
    for m in msgs:
        db.execute("DELETE FROM message_parts WHERE message_id=?", (m["id"],))
    db.execute("DELETE FROM messages WHERE conversation_id=?", (conv_id,))
    db.execute("DELETE FROM chat_artifacts WHERE conversation_id=?", (conv_id,))
    db.execute("DELETE FROM conversations WHERE id=?", (conv_id,))
    return {"deleted": True}


def _next_seq(conv_id: str) -> int:
    row = db.one("SELECT MAX(seq) AS n FROM messages WHERE conversation_id=?", (conv_id,))
    return (row["n"] or 0) + 1


def add_message(conv_id: str, user_id: str, role: str, content: str = "", run_id: str | None = None) -> dict:
    mid = new_id()
    seq = _next_seq(conv_id)
    db.execute("INSERT INTO messages(id,conversation_id,user_id,role,content,status,run_id,created_at,seq)"
               " VALUES(?,?,?,?,?,?,?,?,?)",
               (mid, conv_id, user_id, role, content, "done" if role == "user" else "running",
                run_id, now_iso(), seq))
    _touch(conv_id)
    return get_message(mid, user_id)


def get_message(message_id: str, user_id: str) -> dict:
    m = db.one("SELECT * FROM messages WHERE id=?", (message_id,))
    if m is None:
        raise ApiError(40401, "消息不存在")
    if m["user_id"] != user_id:
        raise ApiError(40301, "无权限访问该消息")
    parts = db.query("SELECT * FROM message_parts WHERE message_id=? ORDER BY created_at", (message_id,))
    return {"id": m["id"], "conversation_id": m["conversation_id"], "role": m["role"],
            "content": m["content"], "parts": [part_view(p) for p in parts],
            "status": m["status"], "error": m["error"], "feedback": m["feedback"],
            "created_at": m["created_at"]}


def part_view(p: dict) -> dict:
    return {"part_id": p["part_id"], "kind": p["kind"], "type": p["type"], "status": p["status"],
            "content": p["content"], "data": json.loads(p["data"]) if p["data"] else None,
            "seq_start": p["seq_start"], "seq_end": p["seq_end"]}


def list_messages(conv_id: str, user_id: str, offset: int = 0, limit: int = 50) -> dict:
    _conv(conv_id, user_id)
    total = db.one("SELECT COUNT(*) AS n FROM messages WHERE conversation_id=?", (conv_id,))["n"]
    rows = db.query("SELECT * FROM messages WHERE conversation_id=? ORDER BY seq LIMIT ? OFFSET ?",
                    (conv_id, limit, offset))
    messages = [get_message(r["id"], user_id) for r in rows]
    active = db.query("SELECT run_id, status FROM chat_runs WHERE conversation_id=? AND status IN "
                      "('queued','running','waiting_approval')", (conv_id,))
    return {"conversation_id": conv_id, "messages": messages,
            "active_runs": [{"run_id": r["run_id"], "status": r["status"]} for r in active],
            "has_more": offset + limit < total}


def set_feedback(message_id: str, user_id: str, feedback: str | None) -> dict:
    if feedback not in ("like", "dislike", None):
        raise ApiError(40001, "feedback 必须为 like/dislike/null")
    m = get_message(message_id, user_id)
    # 互斥切换：再次点击已选的可撤销
    new = None if m["feedback"] == feedback else feedback
    db.execute("UPDATE messages SET feedback=? WHERE id=?", (new, message_id))
    return {"id": message_id, "feedback": new}


def resend_message(message_id: str, user_id: str, input_text: str, cfg: dict) -> dict:
    """编辑后重发：删除原消息之后的旧分支，创建新的输入/输出消息并启动新运行。"""
    from . import orchestrator as orch
    m = get_message(message_id, user_id)
    if m["role"] != "user":
        raise ApiError(40001, "只能重发用户消息")
    conv_id = m["conversation_id"]
    db.execute("DELETE FROM messages WHERE conversation_id=? AND seq>?", (conv_id, m_seq(message_id)))
    db.execute("UPDATE messages SET content=? WHERE id=?", (input_text, message_id))
    result = orch.start_chat_run(user_id, conv_id, input_text,
                                 model=cfg.get("model"), reasoning_effort=cfg.get("reasoning_effort"),
                                 approval_mode=cfg.get("approval_mode", "auto"),
                                 active_strategy_id=cfg.get("active_strategy_id"),
                                 active_factor_id=cfg.get("active_factor_id"),
                                 input_message_id=m["id"])
    return result


def m_seq(message_id: str) -> int:
    return db.one("SELECT seq FROM messages WHERE id=?", (message_id,))["seq"]


# ---------- 部件投影（编排器调用） ----------

def create_part(run_id: str, message_id: str, kind: str, ptype: str, seq: int,
                content: str = "", data: dict | None = None) -> str:
    pid = new_id()
    db.execute("INSERT INTO message_parts(part_id,message_id,kind,type,status,content,data,seq_start,created_at,updated_at)"
               " VALUES(?,?,?,?,?,?,?,?,?,?)",
               (pid, message_id, kind, ptype, "running" if kind == "text" else "done",
                content, json.dumps(data, ensure_ascii=False) if data else None, seq, now_iso(), now_iso()))
    return pid


def append_part(part_id: str, content: str, seq: int):
    db.execute("UPDATE message_parts SET content=content || ?, seq_end=?, updated_at=? WHERE part_id=?",
               (content, seq, now_iso(), part_id))
    db.execute("UPDATE messages SET content=content || ? WHERE id=(SELECT message_id FROM message_parts WHERE part_id=?)",
               (content, part_id))


def finish_part(part_id: str, status: str, data: dict | None = None, seq: int = None):
    db.execute("UPDATE message_parts SET status=?, updated_at=? WHERE part_id=?", (status, now_iso(), part_id))
    if data is not None:
        db.execute("UPDATE message_parts SET data=? WHERE part_id=?",
                   (json.dumps(data, ensure_ascii=False), part_id))
    if seq is not None:
        db.execute("UPDATE message_parts SET seq_end=? WHERE part_id=?", (seq, part_id))


def finish_message(message_id: str, status: str, error: str | None = None):
    db.execute("UPDATE messages SET status=?, error=? WHERE id=?", (status, error, message_id))


def link_artifact(conv_id: str, asset_type: str, asset_id: str):
    db.execute("INSERT OR IGNORE INTO chat_artifacts(conversation_id,asset_type,asset_id,created_at) VALUES(?,?,?,?)",
               (conv_id, asset_type, asset_id, now_iso()))
