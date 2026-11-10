"""幂等键管理：同一键 + 相同请求指纹 → 返回首次结果；不同指纹 → 冲突。"""
from __future__ import annotations

import hashlib
import json
import time
from typing import Any

from app.core.envelope import ApiError

# 内存实现；持久层在后续切片接入 SQLite 后替换存储后端。
_store: dict[str, dict[str, Any]] = {}
_TTL = 24 * 3600


def request_fingerprint(method: str, path: str, body: Any) -> str:
    payload = json.dumps(
        {"m": method, "p": path, "b": body}, ensure_ascii=False, sort_keys=True, default=str
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def check_idempotency(key: str, fingerprint: str, ttl: int | None = None) -> dict[str, Any] | None:
    """返回首次提交的结果快照；指纹不同则抛冲突。ttl 可覆盖默认窗口。"""
    now = time.time()
    rec = _store.get(key)
    if rec and now - rec["ts"] < (ttl if ttl is not None else _TTL):
        if rec["fingerprint"] != fingerprint:
            raise ApiError("conflict", "幂等键已绑定不同请求内容")
        return rec["result"]
    return None


def save_idempotency(key: str, fingerprint: str, result: dict[str, Any]) -> None:
    _store[key] = {"fingerprint": fingerprint, "result": result, "ts": time.time()}


def reset_store() -> None:
    _store.clear()
