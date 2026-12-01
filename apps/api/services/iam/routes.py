"""IAM routes: auth, user CRUD, role/menu RBAC, wallet adjustment proxy, internal principal lookup."""
from __future__ import annotations

import json
import re
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel

from qalib.config import API_PREFIX, PORT_RESEARCH, svc_url
from qalib.envelope import (
    CODE_BAD_PARAM,
    CODE_CONFLICT,
    CODE_FORBIDDEN,
    CODE_NOT_FOUND,
    CODE_UNAUTHENTICATED,
    ApiError,
    ok,
)
from qalib.jwt_auth import current_user, issue_jwt, require_internal
from qalib.rpc import Rpc, RpcError

from .db import (
    ALL_MENU_KEYS,
    MENU_CATALOG,
    db,
    hash_password,
    now,
    parse_list,
    sanitize_menus,
    serialize_user,
    verify_password,
)

router = APIRouter()
research_rpc = Rpc(svc_url(PORT_RESEARCH), timeout=10.0)


def _audit(actor_id: str, actor_name: str, action: str, target_id: str = "", detail: object = "") -> None:
    text = json.dumps(detail, ensure_ascii=False) if isinstance(detail, (dict, list)) else str(detail)
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO iam_audit_log(actor_id, actor_name, action, target_id, detail, created_at) VALUES(?,?,?,?,?,?)",
            (actor_id, actor_name, action, target_id, text, now()),
        )


def _ensure_wallet(user_id: str, initial_power: Optional[float] = None) -> Optional[dict]:
    try:
        return research_rpc.post(
            f"{API_PREFIX}/int/wallets/ensure",
            json_body={"user_id": user_id, "initial_power": initial_power},
        )
    except RpcError:
        return None


def _wallets_batch(user_ids: list[str]) -> dict[str, dict]:
    if not user_ids:
        return {}
    try:
        res = research_rpc.post(f"{API_PREFIX}/int/wallets/batch", json_body={"user_ids": user_ids})
        return res if isinstance(res, dict) else {}
    except RpcError:
        return {}


def _load_active_principal(user_id: str, expected_tv: Optional[int] = None) -> tuple[dict, Optional[dict]]:
    u = db.one("SELECT * FROM users WHERE id=?", (user_id,))
    if not u:
        raise ApiError(CODE_UNAUTHENTICATED, "账号不存在或已失效")
    if u["status"] != "active":
        raise ApiError(CODE_FORBIDDEN, "账号已被禁用，请联系管理员")
    if expected_tv is not None and int(expected_tv) != int(u["token_version"]):
        raise ApiError(CODE_UNAUTHENTICATED, "登录凭证已失效，请重新登录")
    role_row = db.one("SELECT * FROM roles WHERE name=?", (u["role"],))
    return dict(u), dict(role_row) if role_row else None


def require_actor(request: Request) -> dict:
    claims = current_user(request)
    u, role_row = _load_active_principal(claims["id"], claims.get("tv"))
    return serialize_user(u, role_row)


def require_iam_admin(actor: dict = Depends(require_actor)) -> dict:
    if actor.get("role") != "admin":
        raise ApiError(CODE_FORBIDDEN, "需要管理员权限")
    return actor


# ------------------------------------------------------------------ Auth APIs

class AuthIn(BaseModel):
    username: str
    password: str
    display_name: str = ""


class ChangePasswordIn(BaseModel):
    old_password: str
    new_password: str


@router.post("/auth/register", status_code=201)
def register(body: AuthIn):
    uname = body.username.strip()
    if len(uname) < 2 or len(uname) > 32:
        raise ApiError(CODE_BAD_PARAM, "用户名长度需在 2-32 个字符之间")
    if len(body.password) < 6:
        raise ApiError(CODE_BAD_PARAM, "密码长度至少为 6 位")
    if db.one("SELECT id FROM users WHERE username=?", (uname,)):
        raise ApiError(CODE_CONFLICT, f"用户名 '{uname}' 已存在")
    uid = str(uuid.uuid4())
    ts = now()
    display = body.display_name.strip() or uname
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO users(id, username, display_name, password, role, status, extra_menus, denied_menus, allowed_models, token_version, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (uid, uname, display, hash_password(body.password), "user", "active", "[]", "[]", "[]", 1, ts, ts),
        )
    wallet = _ensure_wallet(uid)
    u, role_row = _load_active_principal(uid)
    token = issue_jwt(uid, uname, role=u["role"], token_version=u["token_version"])
    return ok({"token": token, "user": serialize_user(u, role_row, wallet)})


@router.post("/auth/login")
def login(body: AuthIn):
    u = db.one("SELECT * FROM users WHERE username=?", (body.username.strip(),))
    if not u or not verify_password(body.password, u["password"]):
        raise ApiError(CODE_UNAUTHENTICATED, "用户名或密码错误")
    if u["status"] != "active":
        raise ApiError(CODE_FORBIDDEN, "账号已被禁用，请联系管理员")
    wallet = _ensure_wallet(u["id"])
    role_row = db.one("SELECT * FROM roles WHERE name=?", (u["role"],))
    token = issue_jwt(u["id"], u["username"], role=u["role"], token_version=u["token_version"])
    return ok({"token": token, "user": serialize_user(u, role_row, wallet)})


@router.post("/auth/exchange")
def exchange(actor: dict = Depends(require_actor)):
    wallet = _wallets_batch([actor["id"]]).get(actor["id"])
    actor_out = dict(actor)
    if wallet is not None:
        actor_out["computing_power"] = float(wallet.get("computing_power", 0))
    token = issue_jwt(
        actor["id"],
        actor["username"],
        role=actor["role"],
        token_version=actor["token_version"],
    )
    return ok({"token": token, "user": actor_out})


@router.get("/auth/me")
def me(actor: dict = Depends(require_actor)):
    wallet = _wallets_batch([actor["id"]]).get(actor["id"])
    actor_out = dict(actor)
    if wallet is not None:
        actor_out["computing_power"] = float(wallet.get("computing_power", 0))
    return ok({"user": actor_out})


@router.post("/auth/change-password")
def change_password(body: ChangePasswordIn, actor: dict = Depends(require_actor)):
    if len(body.new_password) < 6:
        raise ApiError(CODE_BAD_PARAM, "新密码长度至少为 6 位")
    u = db.one("SELECT * FROM users WHERE id=?", (actor["id"],))
    if not u or not verify_password(body.old_password, u["password"]):
        raise ApiError(CODE_BAD_PARAM, "原密码错误")
    new_tv = int(u["token_version"]) + 1
    with db.tx() as conn:
        conn.execute(
            "UPDATE users SET password=?, token_version=?, updated_at=? WHERE id=?",
            (hash_password(body.new_password), new_tv, now(), actor["id"]),
        )
    _audit(actor["id"], actor["username"], "change_password", actor["id"], {})
    u2, role_row = _load_active_principal(actor["id"])
    token = issue_jwt(u2["id"], u2["username"], role=u2["role"], token_version=u2["token_version"])
    return ok({"token": token, "user": serialize_user(u2, role_row)})


# ------------------------------------------------------------------ Menu & Role APIs

@router.get("/iam/menus")
def list_menus(_actor: dict = Depends(require_actor)):
    return ok(MENU_CATALOG)


class RoleCreateIn(BaseModel):
    name: str
    display_name: str
    description: str = ""
    menus: list[str] = []


class RolePatchIn(BaseModel):
    display_name: Optional[str] = None
    description: Optional[str] = None
    menus: Optional[list[str]] = None


@router.get("/iam/roles")
def list_roles(_admin: dict = Depends(require_iam_admin)):
    counts = {
        r["role"]: r["cnt"]
        for r in db.all("SELECT role, COUNT(*) AS cnt FROM users GROUP BY role")
    }
    rows = db.all("SELECT * FROM roles ORDER BY is_system DESC, created_at ASC")
    out = []
    for r in rows:
        d = dict(r)
        d["menus"] = parse_list(d["menus"])
        d["is_system"] = bool(d["is_system"])
        d["user_count"] = counts.get(d["name"], 0)
        out.append(d)
    return ok(out)


@router.post("/iam/roles", status_code=201)
def create_role(body: RoleCreateIn, admin: dict = Depends(require_iam_admin)):
    name = body.name.strip().lower()
    if not re.match(r"^[a-z][a-z0-9_-]{1,31}$", name):
        raise ApiError(CODE_BAD_PARAM, "角色标识需为 2-32 位小写字母、数字、下划线或短横线")
    if not body.display_name.strip():
        raise ApiError(CODE_BAD_PARAM, "角色名称不能为空")
    if db.one("SELECT name FROM roles WHERE name=?", (name,)):
        raise ApiError(CODE_CONFLICT, f"角色 '{name}' 已存在")
    menus = sanitize_menus(body.menus)
    ts = now()
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO roles(name, display_name, description, menus, is_system, created_at, updated_at) VALUES(?,?,?,?,0,?,?)",
            (name, body.display_name.strip(), body.description.strip(), json.dumps(menus), ts, ts),
        )
    _audit(admin["id"], admin["username"], "role_create", name, {"menus": menus})
    row = dict(db.one("SELECT * FROM roles WHERE name=?", (name,)))
    row["menus"] = parse_list(row["menus"])
    row["is_system"] = bool(row["is_system"])
    row["user_count"] = 0
    return ok(row)


@router.patch("/iam/roles/{role_name}")
def update_role(role_name: str, body: RolePatchIn, admin: dict = Depends(require_iam_admin)):
    existing = db.one("SELECT * FROM roles WHERE name=?", (role_name,))
    if not existing:
        raise ApiError(CODE_NOT_FOUND, f"角色 '{role_name}' 不存在")
    display_name = body.display_name.strip() if body.display_name is not None else existing["display_name"]
    if not display_name:
        raise ApiError(CODE_BAD_PARAM, "角色名称不能为空")
    description = body.description.strip() if body.description is not None else existing["description"]
    menus = sanitize_menus(body.menus) if body.menus is not None else parse_list(existing["menus"])
    if role_name == "admin" and "admin" not in menus:
        menus = list(ALL_MENU_KEYS)
    with db.tx() as conn:
        conn.execute(
            "UPDATE roles SET display_name=?, description=?, menus=?, updated_at=? WHERE name=?",
            (display_name, description, json.dumps(menus), now(), role_name),
        )
    _audit(admin["id"], admin["username"], "role_update", role_name, {"display_name": display_name, "menus": menus})
    row = dict(db.one("SELECT * FROM roles WHERE name=?", (role_name,)))
    row["menus"] = parse_list(row["menus"])
    row["is_system"] = bool(row["is_system"])
    row["user_count"] = db.val("SELECT COUNT(*) FROM users WHERE role=?", (role_name,)) or 0
    return ok(row)


@router.delete("/iam/roles/{role_name}")
def delete_role(role_name: str, admin: dict = Depends(require_iam_admin)):
    existing = db.one("SELECT * FROM roles WHERE name=?", (role_name,))
    if not existing:
        raise ApiError(CODE_NOT_FOUND, f"角色 '{role_name}' 不存在")
    if existing["is_system"]:
        raise ApiError(CODE_BAD_PARAM, "系统内置角色不可删除")
    cnt = db.val("SELECT COUNT(*) FROM users WHERE role=?", (role_name,)) or 0
    if cnt > 0:
        raise ApiError(CODE_CONFLICT, f"角色 '{role_name}' 下仍有 {cnt} 名用户，请先调整用户角色")
    with db.tx() as conn:
        conn.execute("DELETE FROM roles WHERE name=?", (role_name,))
    _audit(admin["id"], admin["username"], "role_delete", role_name, {})
    return ok(None)


# ------------------------------------------------------------------ User Admin APIs

class AdminUserCreateIn(BaseModel):
    username: str
    password: str
    display_name: str = ""
    role: str = "user"
    initial_power: Optional[float] = None
    extra_menus: list[str] = []
    denied_menus: list[str] = []
    allowed_models: list[str] = []


class AdminUserPatchIn(BaseModel):
    display_name: Optional[str] = None
    role: Optional[str] = None
    status: Optional[str] = None
    extra_menus: Optional[list[str]] = None
    denied_menus: Optional[list[str]] = None
    allowed_models: Optional[list[str]] = None


class ResetPasswordIn(BaseModel):
    new_password: str


class WalletAdjustIn(BaseModel):
    delta: float
    reason: str = ""


@router.get("/iam/users")
def list_users(
    q: str = Query(""),
    role: str = Query(""),
    status: str = Query(""),
    _admin: dict = Depends(require_iam_admin),
):
    clauses = ["1=1"]
    params: list[object] = []
    if q.strip():
        like = f"%{q.strip()}%"
        clauses.append("(username LIKE ? OR display_name LIKE ?)")
        params.extend([like, like])
    if role.strip():
        clauses.append("role=?")
        params.append(role.strip())
    if status.strip():
        clauses.append("status=?")
        params.append(status.strip())
    rows = db.all(
        f"SELECT * FROM users WHERE {' AND '.join(clauses)} ORDER BY CASE WHEN role='admin' THEN 0 ELSE 1 END, created_at ASC",
        tuple(params),
    )
    roles_map = {r["name"]: dict(r) for r in db.all("SELECT * FROM roles")}
    wallets = _wallets_batch([r["id"] for r in rows])
    items = [serialize_user(r, roles_map.get(r["role"]), wallets.get(r["id"])) for r in rows]
    return ok(items)


@router.post("/iam/users", status_code=201)
def create_user(body: AdminUserCreateIn, admin: dict = Depends(require_iam_admin)):
    uname = body.username.strip()
    if len(uname) < 2 or len(uname) > 32:
        raise ApiError(CODE_BAD_PARAM, "用户名长度需在 2-32 个字符之间")
    if len(body.password) < 6:
        raise ApiError(CODE_BAD_PARAM, "密码长度至少为 6 位")
    if not db.one("SELECT name FROM roles WHERE name=?", (body.role,)):
        raise ApiError(CODE_BAD_PARAM, f"角色 '{body.role}' 不存在")
    if db.one("SELECT id FROM users WHERE username=?", (uname,)):
        raise ApiError(CODE_CONFLICT, f"用户名 '{uname}' 已存在")
    if body.initial_power is not None and body.initial_power < 0:
        raise ApiError(CODE_BAD_PARAM, "初始算力不能为负数")
    uid = str(uuid.uuid4())
    ts = now()
    display = body.display_name.strip() or uname
    extra = sanitize_menus(body.extra_menus)
    denied = sanitize_menus(body.denied_menus)
    models = list(dict.fromkeys(m.strip() for m in body.allowed_models if m.strip()))
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO users(id, username, display_name, password, role, status, extra_menus, denied_menus, allowed_models, token_version, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                uid,
                uname,
                display,
                hash_password(body.password),
                body.role,
                "active",
                json.dumps(extra),
                json.dumps(denied),
                json.dumps(models),
                1,
                ts,
                ts,
            ),
        )
    wallet = _ensure_wallet(uid, body.initial_power)
    _audit(admin["id"], admin["username"], "user_create", uid, {"username": uname, "role": body.role})
    u = db.one("SELECT * FROM users WHERE id=?", (uid,))
    role_row = db.one("SELECT * FROM roles WHERE name=?", (body.role,))
    return ok(serialize_user(u, role_row, wallet))


@router.patch("/iam/users/{user_id}")
def update_user(user_id: str, body: AdminUserPatchIn, admin: dict = Depends(require_iam_admin)):
    existing = db.one("SELECT * FROM users WHERE id=?", (user_id,))
    if not existing:
        raise ApiError(CODE_NOT_FOUND, "用户不存在")
    new_role = body.role if body.role is not None else existing["role"]
    if not db.one("SELECT name FROM roles WHERE name=?", (new_role,)):
        raise ApiError(CODE_BAD_PARAM, f"角色 '{new_role}' 不存在")
    new_status = body.status if body.status is not None else existing["status"]
    if new_status not in ("active", "disabled"):
        raise ApiError(CODE_BAD_PARAM, "status 只能为 active 或 disabled")
    if admin["id"] == user_id:
        if new_status != "active":
            raise ApiError(CODE_BAD_PARAM, "不能禁用当前登录的管理员账号")
        if new_role != "admin":
            raise ApiError(CODE_BAD_PARAM, "不能取消当前登录账号的管理员角色")
    display_name = body.display_name.strip() if body.display_name is not None else existing["display_name"]
    if not display_name:
        display_name = existing["username"]
    extra = sanitize_menus(body.extra_menus) if body.extra_menus is not None else parse_list(existing["extra_menus"])
    denied = sanitize_menus(body.denied_menus) if body.denied_menus is not None else parse_list(existing["denied_menus"])
    models = (
        list(dict.fromkeys(m.strip() for m in body.allowed_models if m.strip()))
        if body.allowed_models is not None
        else parse_list(existing["allowed_models"])
    )
    tv = int(existing["token_version"])
    if new_role != existing["role"] or new_status != existing["status"]:
        tv += 1
    with db.tx() as conn:
        conn.execute(
            "UPDATE users SET display_name=?, role=?, status=?, extra_menus=?, denied_menus=?, allowed_models=?, token_version=?, updated_at=? WHERE id=?",
            (
                display_name,
                new_role,
                new_status,
                json.dumps(extra),
                json.dumps(denied),
                json.dumps(models),
                tv,
                now(),
                user_id,
            ),
        )
    _audit(
        admin["id"],
        admin["username"],
        "user_update",
        user_id,
        {"role": new_role, "status": new_status, "extra_menus": extra, "denied_menus": denied, "allowed_models": models},
    )
    u = db.one("SELECT * FROM users WHERE id=?", (user_id,))
    role_row = db.one("SELECT * FROM roles WHERE name=?", (u["role"],))
    wallet = _wallets_batch([user_id]).get(user_id)
    return ok(serialize_user(u, role_row, wallet))


@router.post("/iam/users/{user_id}/reset-password")
def reset_password(user_id: str, body: ResetPasswordIn, admin: dict = Depends(require_iam_admin)):
    existing = db.one("SELECT * FROM users WHERE id=?", (user_id,))
    if not existing:
        raise ApiError(CODE_NOT_FOUND, "用户不存在")
    if len(body.new_password) < 6:
        raise ApiError(CODE_BAD_PARAM, "新密码长度至少为 6 位")
    new_tv = int(existing["token_version"]) + 1
    with db.tx() as conn:
        conn.execute(
            "UPDATE users SET password=?, token_version=?, updated_at=? WHERE id=?",
            (hash_password(body.new_password), new_tv, now(), user_id),
        )
    _audit(admin["id"], admin["username"], "reset_password", user_id, {"username": existing["username"]})
    return ok({"id": user_id, "token_version": new_tv})


@router.post("/iam/users/{user_id}/wallet-adjust")
def adjust_wallet(user_id: str, body: WalletAdjustIn, admin: dict = Depends(require_iam_admin)):
    existing = db.one("SELECT id, username FROM users WHERE id=?", (user_id,))
    if not existing:
        raise ApiError(CODE_NOT_FOUND, "用户不存在")
    if body.delta == 0:
        raise ApiError(CODE_BAD_PARAM, "算力变动值不能为 0")
    try:
        res = research_rpc.post(
            f"{API_PREFIX}/int/wallets/adjust",
            json_body={
                "user_id": user_id,
                "delta": body.delta,
                "reason": body.reason.strip(),
                "operator": admin["username"],
            },
        )
    except RpcError as e:
        raise ApiError(e.code or CODE_BAD_PARAM, e.message)
    _audit(
        admin["id"],
        admin["username"],
        "wallet_adjust",
        user_id,
        {"username": existing["username"], "delta": body.delta, "reason": body.reason.strip()},
    )
    return ok(res)


@router.get("/iam/audit-logs")
def audit_logs(limit: int = Query(50, ge=1, le=200), _admin: dict = Depends(require_iam_admin)):
    rows = db.all("SELECT * FROM iam_audit_log ORDER BY id DESC LIMIT ?", (limit,))
    return ok([dict(r) for r in rows])


# ------------------------------------------------------------------ Internal RPCs

@router.get("/int/iam/principal/{user_id}")
def int_principal(user_id: str, request: Request):
    require_internal(request)
    u = db.one("SELECT * FROM users WHERE id=?", (user_id,))
    if not u:
        raise ApiError(CODE_NOT_FOUND, "用户不存在")
    role_row = db.one("SELECT * FROM roles WHERE name=?", (u["role"],))
    return ok(serialize_user(u, role_row))
