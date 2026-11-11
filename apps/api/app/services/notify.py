# 通知服务：任务完成/取消/扣费消息
from ..models.db import db, new_id, now_iso


def push(user_id: str, title: str, content: str = "", ntype: str = "task"):
    db.execute("INSERT INTO notifications(id,user_id,title,content,type,status,created_at) VALUES(?,?,?,?,?,?,?)",
               (new_id(), user_id, title, content, ntype, "unread", now_iso()))


def summary(user_id: str) -> dict:
    row = db.one("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND status='unread'", (user_id,))
    return {"unreadCount": row["n"]}


def get_messages(user_id: str, page_no: int = 1, page_size: int = 20) -> dict:
    rows = db.query("SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC", (user_id,))
    start = (page_no - 1) * page_size
    page = [{"id": r["id"], "title": r["title"], "content": r["content"], "type": r["type"],
             "status": r["status"], "createdAt": r["created_at"]} for r in rows[start:start + page_size]]
    return {"items": page, "total": len(rows), "has_more": start + page_size < len(rows)}


def mark_read(user_id: str, ids: list[str] | None, mark_all: bool = False):
    if mark_all or ids == "all" or not ids:
        db.execute("UPDATE notifications SET status='read' WHERE user_id=?", (user_id,))
    else:
        for nid in ids:
            db.execute("UPDATE notifications SET status='read' WHERE user_id=? AND id=?", (user_id, nid))
    return summary(user_id)
