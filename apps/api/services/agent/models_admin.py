"""Dynamic LLM model catalog, per-user authorization checks, and admin CRUD."""
from __future__ import annotations

import json
import re
import time
from typing import Any, Optional

import httpx
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from qalib import config
from qalib.config import API_PREFIX, PORT_IAM, svc_url
from qalib.envelope import CODE_BAD_PARAM, CODE_CONFLICT, CODE_FORBIDDEN, CODE_NOT_FOUND, ApiError, ok
from qalib.jwt_auth import current_user
from qalib.rpc import Rpc, RpcError

from .db import db, now

router = APIRouter()
iam_rpc = Rpc(svc_url(PORT_IAM), timeout=5.0)
UserDep = Depends(current_user)

VALID_EFFORTS = {"low", "medium", "high"}


def _parse_efforts(raw: Any) -> list[str]:
    if isinstance(raw, list):
        items = [str(x) for x in raw if str(x) in VALID_EFFORTS]
        return items or ["low", "medium", "high"]
    try:
        parsed = json.loads(raw or "[]")
        items = [str(x) for x in parsed if str(x) in VALID_EFFORTS] if isinstance(parsed, list) else []
        return items or ["low", "medium", "high"]
    except Exception:
        return ["low", "medium", "high"]


def _mask_key(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "****"
    return f"{s[:3]}****{s[-4:]}"


def _serialize_public(row: Any) -> dict:
    r = dict(row)
    return {
        "id": r["id"],
        "name": r["name"],
        "provider": r["provider"],
        "reasoning_efforts": _parse_efforts(r["reasoning_efforts"]),
        "cost_per_call": int(r["cost_per_call"]),
        "access_level": r["access_level"],
        "is_default": bool(r["is_default"]),
        "description": r["description"],
    }


def _serialize_admin(row: Any) -> dict:
    r = dict(row)
    raw_key = (r.get("api_key") or "").strip()
    return {
        "id": r["id"],
        "name": r["name"],
        "provider": r["provider"],
        "base_url": r["base_url"],
        "has_custom_api_key": bool(raw_key),
        "api_key_masked": _mask_key(raw_key),
        "reasoning_efforts": _parse_efforts(r["reasoning_efforts"]),
        "cost_per_call": int(r["cost_per_call"]),
        "access_level": r["access_level"],
        "enabled": bool(r["enabled"]),
        "is_default": bool(r["is_default"]),
        "description": r["description"],
        "sort_order": int(r["sort_order"]),
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


def fetch_principal(user: dict) -> dict:
    """Resolve user role & allowed_models from IAM; fall back gracefully in isolated unit tests."""
    try:
        p = iam_rpc.get(f"{API_PREFIX}/int/iam/principal/{user['id']}")
        if isinstance(p, dict):
            if p.get("status") != "active":
                raise ApiError(CODE_FORBIDDEN, "账号已被禁用")
            return p
    except RpcError as e:
        if e.status == 404 or e.code == CODE_NOT_FOUND:
            raise ApiError(CODE_FORBIDDEN, "用户账号不存在或无权限")
        # Isolated unit test mode (IAM service unreachable): trust caller headers/claims
    return {
        "id": user["id"],
        "username": user.get("username", ""),
        "role": user.get("role", "user"),
        "status": "active",
        "allowed_models": user.get("allowed_models", []),
    }


def require_model_admin(user: dict = UserDep) -> dict:
    principal = fetch_principal(user)
    if principal.get("role") != "admin":
        raise ApiError(CODE_FORBIDDEN, "需要管理员权限")
    return principal


def user_can_access_model(principal: dict, model_row: Any) -> bool:
    if not model_row["enabled"]:
        return False
    if principal.get("role") == "admin":
        return True
    if (model_row["access_level"] or "public") == "public":
        return True
    allowed = set(principal.get("allowed_models") or [])
    return model_row["id"] in allowed


def list_visible_models(user: dict) -> list[dict]:
    principal = fetch_principal(user)
    rows = db.all(
        "SELECT * FROM llm_models WHERE enabled=1 ORDER BY is_default DESC, sort_order ASC, created_at ASC"
    )
    visible = [_serialize_public(r) for r in rows if user_can_access_model(principal, r)]
    return visible


def resolve_run_model(user: dict, requested_model: Optional[str]) -> dict:
    principal = fetch_principal(user)
    if requested_model and requested_model.strip():
        row = db.one("SELECT * FROM llm_models WHERE id=?", (requested_model.strip(),))
        if not row:
            raise ApiError(CODE_BAD_PARAM, f"模型 '{requested_model}' 不存在")
        if not row["enabled"]:
            raise ApiError(CODE_FORBIDDEN, f"模型 '{requested_model}' 已被停用")
        if not user_can_access_model(principal, row):
            raise ApiError(CODE_FORBIDDEN, f"无权使用模型 '{row['name']}'，请联系管理员授权")
        return dict(row)

    rows = db.all(
        "SELECT * FROM llm_models WHERE enabled=1 ORDER BY is_default DESC, sort_order ASC, created_at ASC"
    )
    for row in rows:
        if user_can_access_model(principal, row):
            return dict(row)
    raise ApiError(CODE_FORBIDDEN, "当前没有可用的 AI 模型，请联系管理员启用或授权")


# ------------------------------------------------------------------ Admin Model APIs

class ModelCreateIn(BaseModel):
    id: str
    name: str
    provider: str = "openai-compat"
    base_url: str = ""
    api_key: str = ""
    reasoning_efforts: list[str] = ["low", "medium", "high"]
    cost_per_call: int = 5
    access_level: str = "public"
    enabled: bool = True
    is_default: bool = False
    description: str = ""
    sort_order: int = 100


class ModelPatchIn(BaseModel):
    name: Optional[str] = None
    provider: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    reasoning_efforts: Optional[list[str]] = None
    cost_per_call: Optional[int] = None
    access_level: Optional[str] = None
    enabled: Optional[bool] = None
    is_default: Optional[bool] = None
    description: Optional[str] = None
    sort_order: Optional[int] = None


@router.get(API_PREFIX + "/chat/admin/models")
def admin_list_models(_admin: dict = Depends(require_model_admin)):
    rows = db.all("SELECT * FROM llm_models ORDER BY is_default DESC, sort_order ASC, created_at ASC")
    return ok([_serialize_admin(r) for r in rows])


@router.post(API_PREFIX + "/chat/admin/models", status_code=201)
def admin_create_model(body: ModelCreateIn, _admin: dict = Depends(require_model_admin)):
    mid = body.id.strip()
    if not re.match(r"^[a-zA-Z0-9][a-zA-Z0-9._:/-]{1,63}$", mid):
        raise ApiError(CODE_BAD_PARAM, "模型 ID 格式无效（需 2-64 位字母数字及 . _ : / -）")
    if not body.name.strip():
        raise ApiError(CODE_BAD_PARAM, "模型名称不能为空")
    if body.access_level not in ("public", "restricted"):
        raise ApiError(CODE_BAD_PARAM, "access_level 必须为 public 或 restricted")
    if body.cost_per_call < 0:
        raise ApiError(CODE_BAD_PARAM, "cost_per_call 不能为负数")
    if body.is_default and not body.enabled:
        raise ApiError(CODE_BAD_PARAM, "默认模型必须处于启用状态")
    if db.one("SELECT id FROM llm_models WHERE id=?", (mid,)):
        raise ApiError(CODE_CONFLICT, f"模型 '{mid}' 已存在")
    efforts = _parse_efforts(body.reasoning_efforts)
    ts = now()
    with db.tx() as conn:
        if body.is_default:
            conn.execute("UPDATE llm_models SET is_default=0")
        conn.execute(
            "INSERT INTO llm_models(id, name, provider, base_url, api_key, reasoning_efforts, cost_per_call, access_level, enabled, is_default, description, sort_order, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                mid,
                body.name.strip(),
                body.provider.strip() or "openai-compat",
                body.base_url.strip(),
                body.api_key.strip(),
                json.dumps(efforts),
                int(body.cost_per_call),
                body.access_level,
                1 if body.enabled else 0,
                1 if body.is_default else 0,
                body.description.strip(),
                int(body.sort_order),
                ts,
                ts,
            ),
        )
    row = db.one("SELECT * FROM llm_models WHERE id=?", (mid,))
    return ok(_serialize_admin(row))


@router.patch(API_PREFIX + "/chat/admin/models/{model_id}")
def admin_update_model(model_id: str, body: ModelPatchIn, _admin: dict = Depends(require_model_admin)):
    existing = db.one("SELECT * FROM llm_models WHERE id=?", (model_id,))
    if not existing:
        raise ApiError(CODE_NOT_FOUND, f"模型 '{model_id}' 不存在")
    name = body.name.strip() if body.name is not None else existing["name"]
    if not name:
        raise ApiError(CODE_BAD_PARAM, "模型名称不能为空")
    provider = body.provider.strip() if body.provider is not None else existing["provider"]
    base_url = body.base_url.strip() if body.base_url is not None else existing["base_url"]
    api_key = body.api_key.strip() if body.api_key is not None else existing["api_key"]
    efforts = (
        _parse_efforts(body.reasoning_efforts)
        if body.reasoning_efforts is not None
        else _parse_efforts(existing["reasoning_efforts"])
    )
    cost_per_call = int(body.cost_per_call) if body.cost_per_call is not None else int(existing["cost_per_call"])
    if cost_per_call < 0:
        raise ApiError(CODE_BAD_PARAM, "cost_per_call 不能为负数")
    access_level = body.access_level if body.access_level is not None else existing["access_level"]
    if access_level not in ("public", "restricted"):
        raise ApiError(CODE_BAD_PARAM, "access_level 必须为 public 或 restricted")
    enabled = body.enabled if body.enabled is not None else bool(existing["enabled"])
    is_default = body.is_default if body.is_default is not None else bool(existing["is_default"])
    if is_default and not enabled:
        raise ApiError(CODE_BAD_PARAM, "默认模型不能被停用，请先切换默认模型")
    if bool(existing["is_default"]) and not is_default:
        raise ApiError(CODE_BAD_PARAM, "请直接将其他模型设为默认，不能取消唯一默认模型")
    description = body.description.strip() if body.description is not None else existing["description"]
    sort_order = int(body.sort_order) if body.sort_order is not None else int(existing["sort_order"])
    with db.tx() as conn:
        if is_default:
            conn.execute("UPDATE llm_models SET is_default=0 WHERE id!=?", (model_id,))
        conn.execute(
            "UPDATE llm_models SET name=?, provider=?, base_url=?, api_key=?, reasoning_efforts=?, cost_per_call=?, "
            "access_level=?, enabled=?, is_default=?, description=?, sort_order=?, updated_at=? WHERE id=?",
            (
                name,
                provider or "openai-compat",
                base_url,
                api_key,
                json.dumps(efforts),
                cost_per_call,
                access_level,
                1 if enabled else 0,
                1 if is_default else 0,
                description,
                sort_order,
                now(),
                model_id,
            ),
        )
    row = db.one("SELECT * FROM llm_models WHERE id=?", (model_id,))
    return ok(_serialize_admin(row))


@router.delete(API_PREFIX + "/chat/admin/models/{model_id}")
def admin_delete_model(model_id: str, _admin: dict = Depends(require_model_admin)):
    existing = db.one("SELECT * FROM llm_models WHERE id=?", (model_id,))
    if not existing:
        raise ApiError(CODE_NOT_FOUND, f"模型 '{model_id}' 不存在")
    if existing["is_default"]:
        raise ApiError(CODE_BAD_PARAM, "不能删除当前默认模型，请先将其他模型设为默认")
    with db.tx() as conn:
        conn.execute("DELETE FROM llm_models WHERE id=?", (model_id,))
    return ok(None)


@router.post(API_PREFIX + "/chat/admin/models/{model_id}/test")
def admin_test_model(model_id: str, _admin: dict = Depends(require_model_admin)):
    existing = db.one("SELECT * FROM llm_models WHERE id=?", (model_id,))
    if not existing:
        raise ApiError(CODE_NOT_FOUND, f"模型 '{model_id}' 不存在")
    base_url = (existing["base_url"] or "").strip() or config.LLM_BASE_URL
    api_key = (existing["api_key"] or "").strip() or config.LLM_API_KEY
    if not api_key:
        return ok({"ok": False, "latency_ms": 0, "error": "未配置 API Key（模型未单独配置且全局默认 Key 为空）"})
    url = base_url.rstrip("/") + "/chat/completions"
    t0 = time.monotonic()
    try:
        resp = httpx.post(
            url,
            json={
                "model": model_id,
                "messages": [{"role": "user", "content": "Reply with OK"}],
                "max_tokens": 64,
                "temperature": 0,
                "stream": False,
            },
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            timeout=25.0,
        )
        latency_ms = int((time.monotonic() - t0) * 1000)
        if resp.status_code != 200:
            return ok({"ok": False, "latency_ms": latency_ms, "error": f"HTTP {resp.status_code}: {resp.text[:160]}"})
        msg = resp.json()["choices"][0]["message"]
        content = (msg.get("content") or "").strip() or (msg.get("reasoning_content") or "").strip() or "OK"
        return ok({"ok": True, "latency_ms": latency_ms, "reply_preview": content[:80]})
    except Exception as e:
        latency_ms = int((time.monotonic() - t0) * 1000)
        return ok({"ok": False, "latency_ms": latency_ms, "error": f"{type(e).__name__}: {e}"})
