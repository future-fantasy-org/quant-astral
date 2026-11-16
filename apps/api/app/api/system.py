"""System routes: notifications, wallet (contract §8). These carry their own full prefixes."""
from __future__ import annotations

from typing import Optional, Union

from fastapi import APIRouter
from pydantic import BaseModel

from ..core.auth import UserDep
from ..core.config import SYSTEM_MSG_PREFIX, WALLET_PREFIX
from ..core.envelope import ok, page
from ..models.db import db
from ..services.runs_service import now

router = APIRouter()


@router.get(SYSTEM_MSG_PREFIX + "/summary")
def message_summary(user: dict = UserDep):
    unread = db.val("SELECT COUNT(*) FROM notifications WHERE user_id=? AND status='unread'", (user["id"],)) or 0
    return ok({"unreadCount": unread})


@router.get(SYSTEM_MSG_PREFIX + "/getMessages")
def get_messages(user: dict = UserDep, pageNo: int = 1, pageSize: int = 20):
    pageNo = max(pageNo, 1)
    pageSize = max(1, min(pageSize, 100))
    offset = (pageNo - 1) * pageSize
    total = db.val("SELECT COUNT(*) FROM notifications WHERE user_id=?", (user["id"],)) or 0
    rows = db.all("SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?",
                  (user["id"], pageSize, offset))
    items = [{"id": r["id"], "title": r["title"], "content": r["content"], "type": r["type"],
              "status": r["status"], "createdAt": r["created_at"]} for r in rows]
    return ok(page(items, total, offset, pageSize))


class MarkReadIn(BaseModel):
    ids: Optional[Union[list[str], str]] = None


@router.post(SYSTEM_MSG_PREFIX + "/markRead")
def mark_read(body: MarkReadIn, user: dict = UserDep):
    if isinstance(body.ids, str) and body.ids == "all":
        with db.tx() as conn:
            conn.execute("UPDATE notifications SET status='read' WHERE user_id=?", (user["id"],))
    elif isinstance(body.ids, list) and body.ids:
        with db.tx() as conn:
            conn.execute("UPDATE notifications SET status='read' WHERE user_id=? AND id IN (%s)"
                         % ",".join("?" * len(body.ids)), (user["id"], *body.ids))
    return ok(None)


@router.get(WALLET_PREFIX + "/myWallet")
def my_wallet(user: dict = UserDep):
    row = db.one("SELECT * FROM wallets WHERE user_id=?", (user["id"],))
    if not row:
        with db.tx() as conn:
            conn.execute("INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (user["id"], now()))
        row = db.one("SELECT * FROM wallets WHERE user_id=?", (user["id"],))
    return ok({
        "computingPower": row["computing_power"],
        "freeBalance": row["free_balance"],
        "rechargeBalance": row["recharge_balance"],
        "giftBalance": row["gift_balance"],
        "subscriptionBalance": row["subscription_balance"],
        "debt": row["debt"],
        "updated_at": row["updated_at"],
    })
