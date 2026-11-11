# 幂等键：同 key 同指纹返回同一任务；同 key 不同内容 40901
import hashlib
import json

from fastapi import Request

from ..models.db import db, now_iso
from .errors import ApiError


def request_fingerprint(body: dict) -> str:
    return hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def check_idempotency(user_id: str, key: str | None, body: dict) -> dict | None:
    """返回已有任务结果（命中），或 None（首次提交，由调用方落库）。"""
    if not key:
        return None
    fp = request_fingerprint(body)
    row = db.one("SELECT * FROM idempotency_keys WHERE user_id=? AND key=?", (user_id, key))
    if row:
        if row["fingerprint"] != fp:
            raise ApiError(40901, "幂等键已绑定其他请求内容")
        return {"result_type": row["result_type"], "result_id": row["result_id"]}
    return None


def save_idempotency(user_id: str, key: str | None, body: dict, result_type: str, result_id: str):
    if not key:
        return
    fp = request_fingerprint(body)
    db.execute("INSERT OR IGNORE INTO idempotency_keys(user_id,key,fingerprint,result_type,result_id,created_at)"
               " VALUES(?,?,?,?,?,?)", (user_id, key, fp, result_type, result_id, now_iso()))
