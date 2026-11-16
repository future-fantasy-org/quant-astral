"""Strategy domain routes (contract §3)."""
from __future__ import annotations

import json
from typing import Optional

from fastapi import APIRouter, Header, Request
from pydantic import BaseModel, Field

from ..core.auth import UserDep
from ..core.envelope import (CODE_BAD_PARAM, CODE_CONFLICT, CODE_NOT_FOUND, CODE_STATE_CONFLICT,
                             ApiError, ok, page)
from ..engine.validator import validate_strategy_code
from ..models.db import db
from ..services import assets_service as assets
from ..services import runs_service as runs_svc
from ..services.runs_service import DEFAULT_BACKTEST, j, j as _j, new_id, now, uj

router = APIRouter()

_SORT_KEYS = {"updated_at", "created_at", "name"}


def _get_strategy_or_404(user: dict, sid: str):
    row = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (sid, user["id"]))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    return row


def _last_success_summary(user_id: str, sid: str):
    row = db.one(
        "SELECT * FROM runs WHERE asset_type='strategy' AND asset_id=? AND user_id=? AND run_type='backtest' AND status='succeeded' ORDER BY created_at DESC LIMIT 1",
        (sid, user_id),
    )
    if not row:
        return None, None
    result = uj(row["result"], {}) or {}
    metrics = uj(row["metrics"], {}) or {}
    summary = {
        "run_id": row["id"], "status": row["status"], "finished_at": row["finished_at"],
        "total_return": metrics.get("total_return"), "sharpe": metrics.get("sharpe"),
        "max_drawdown": metrics.get("max_drawdown"), "trade_count": metrics.get("trade_count"),
        "annual_return": metrics.get("annual_return"),
    }
    thumb = [{"ts": p["ts"], "equity": p["equity"]} for p in result.get("equity", [])[-120:]]
    return summary, (thumb or None)


@router.get("/strategy/page")
def strategy_page(user: dict = UserDep, market: Optional[str] = None, reference_market: Optional[str] = None,
                  q: str = "", sort_by: str = "updated_at", sort_order: str = "desc",
                  offset: int = 0, limit: int = 20):
    limit = max(1, min(limit, 100))
    where, args = "user_id=?", [user["id"]]
    if market:
        where += " AND market=?"
        args.append(market)
    if reference_market:
        where += " AND reference_market=?"
        args.append(reference_market)
    if q:
        where += " AND (name LIKE ? OR description LIKE ?)"
        args += [f"%{q}%", f"%{q}%"]
    if sort_by not in _SORT_KEYS:
        sort_by = "updated_at"
    direction = "ASC" if sort_order.lower() == "asc" else "DESC"
    total = db.val(f"SELECT COUNT(*) FROM strategies WHERE {where}", tuple(args))
    rows = db.all(f"SELECT * FROM strategies WHERE {where} ORDER BY {sort_by} {direction} LIMIT ? OFFSET ?",
                  tuple(args + [limit, offset]))
    items = []
    for r in rows:
        summary, thumb = _last_success_summary(user["id"], r["id"])
        items.append({
            "id": r["id"], "name": r["name"], "description": r["description"],
            "market": r["market"], "reference_market": r["reference_market"],
            "updated_at": r["updated_at"], "last_run_summary": summary, "equity_thumbnail": thumb,
        })
    return ok(page(items, total, offset, limit))


@router.get("/strategy/versioned-page")
def versioned_page(user: dict = UserDep, market: Optional[str] = None, offset: int = 0, limit: int = 20):
    limit = max(1, min(limit, 100))
    where, args = "s.user_id=?", [user["id"]]
    if market:
        where += " AND s.market=?"
        args.append(market)
    rows = db.all(
        f"SELECT s.* FROM strategies s WHERE {where} AND EXISTS(SELECT 1 FROM asset_versions v WHERE v.asset_type='strategy' AND v.asset_id=s.id) ORDER BY s.updated_at DESC LIMIT ? OFFSET ?",
        tuple(args + [limit, offset]),
    )
    total = db.val(
        f"SELECT COUNT(*) FROM strategies s WHERE {where} AND EXISTS(SELECT 1 FROM asset_versions v WHERE v.asset_type='strategy' AND v.asset_id=s.id)",
        tuple(args),
    )
    items = []
    for r in rows:
        vers = db.all("SELECT id, version_number, name, created_at FROM asset_versions WHERE asset_type='strategy' AND asset_id=? ORDER BY version_number", (r["id"],))
        items.append({
            "id": r["id"], "name": r["name"], "market": r["market"], "reference_market": r["reference_market"], "updated_at": r["updated_at"],
            "versions": [{"id": v["id"], "version_number": v["version_number"], "name": v["name"], "updated_at": v["created_at"]} for v in vers],
        })
    return ok(page(items, total, offset, limit))


class StrategyCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = ""
    market: str
    reference_market: str


@router.post("/strategy", status_code=201)
def create_strategy(body: StrategyCreate, user: dict = UserDep):
    if body.market not in ("stock", "futures"):
        raise ApiError(CODE_BAD_PARAM, "market 必须是 stock 或 futures")
    if body.reference_market not in ("stock", "etf", "futures"):
        raise ApiError(CODE_BAD_PARAM, "reference_market 必须是 stock/etf/futures")
    s = assets.create_strategy(user["id"], body.name, body.description, body.market, body.reference_market)
    return ok({"id": s["id"]}, status_code=201)


@router.get("/strategy/{sid}")
def get_strategy(sid: str, user: dict = UserDep):
    row = _get_strategy_or_404(user, sid)
    params = uj(row["parameters"], {})
    code_params = _code_strategy_params(row["code"])
    return ok({
        "id": row["id"], "name": row["name"], "description": row["description"],
        "market": row["market"], "reference_market": row["reference_market"],
        "code": row["code"],
        "parameters": {"backtest": params.get("backtest", dict(DEFAULT_BACKTEST)), "strategy": code_params},
        "revision": row["revision"], "created_at": row["created_at"], "updated_at": row["updated_at"],
    })


def _code_strategy_params(code: str) -> dict:
    if not code:
        return {}
    try:
        import ast as _ast
        tree = _ast.parse(code)
        for node in tree.body:
            if isinstance(node, _ast.Assign):
                for t in node.targets:
                    if isinstance(t, _ast.Name) and t.id == "STRATEGY_PARAMS" and isinstance(node.value, _ast.Dict):
                        out = {}
                        for k, v in zip(node.value.keys, node.value.values):
                            key = k.value if isinstance(k, _ast.Constant) else _ast.unparse(k)
                            try:
                                out[key] = _ast.literal_eval(v)
                            except Exception:
                                out[key] = _ast.unparse(v)
                        return out
    except Exception:
        pass
    return {}


class StrategyPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    code: Optional[str] = None
    parameters: Optional[dict] = None
    revision: int


@router.patch("/strategy/{sid}")
def patch_strategy(sid: str, body: StrategyPatch, user: dict = UserDep):
    row = _get_strategy_or_404(user, sid)
    if body.revision != row["revision"]:
        raise ApiError(CODE_CONFLICT, f"修订号不匹配：当前 revision={row['revision']}")
    params = uj(row["parameters"], {"backtest": {}, "strategy": {}})
    if body.parameters is not None:
        merged = {"backtest": params.get("backtest", {}), "strategy": params.get("strategy", {})}
        merged.update({k: v for k, v in body.parameters.items() if v is not None})
        params = merged
    with db.tx() as conn:
        conn.execute(
            "UPDATE strategies SET name=?, description=?, code=?, parameters=?, revision=revision+1, updated_at=? WHERE id=?",
            (body.name if body.name is not None else row["name"],
             body.description if body.description is not None else row["description"],
             body.code if body.code is not None else row["code"],
             j(params), now(), sid),
        )
    return ok({"revision": row["revision"] + 1, "updated_at": now()})


@router.delete("/strategy/{sid}")
def delete_strategy(sid: str, user: dict = UserDep, confirm_name: str = ""):
    row = _get_strategy_or_404(user, sid)
    if confirm_name != row["name"]:
        raise ApiError(CODE_BAD_PARAM, "confirm_name 与策略名称不匹配，删除需二次确认")
    with db.tx() as conn:
        conn.execute("DELETE FROM strategies WHERE id=?", (sid,))
        conn.execute("DELETE FROM asset_versions WHERE asset_type='strategy' AND asset_id=?", (sid,))
        conn.execute("UPDATE runs SET status='deleted' WHERE asset_type='strategy' AND asset_id=?", (sid,))
    return ok(None)


class ValidateCodeIn(BaseModel):
    code: str
    market: str = "stock"
    reference_market: str = "stock"
    scope: str = "full"


@router.post("/strategy/validate-code")
def validate_code(body: ValidateCodeIn, user: dict = UserDep):
    v = validate_strategy_code(body.code, body.market, body.reference_market, body.scope)
    return ok(v)


@router.post("/strategy/run-backtest/{sid}", status_code=201)
async def run_backtest(sid: str, request: Request, user: dict = UserDep,
                       idempotency_key: Optional[str] = Header(default=None)):
    try:
        body = await request.json()
        if not isinstance(body, dict):
            body = {}
    except Exception:
        body = {}
    fingerprint = json.dumps(body or {}, sort_keys=True, ensure_ascii=False)
    import hashlib
    fp = hashlib.sha256(fingerprint.encode()).hexdigest()
    if idempotency_key:
        existing = runs_svc.check_idempotency(user["id"], idempotency_key, fp)
        if existing:
            row = db.one("SELECT id, status, params FROM runs WHERE id=?", (existing,))
            return ok({"run_id": existing, "status": row["status"] if row else "queued",
                       "params": uj(row["params"], {}) if row else {}}, status_code=201)
    result = runs_svc.submit_backtest(
        user, sid,
        bt_override=(body or {}).get("backtest"),
        sp_override=(body or {}).get("strategy"),
        idem_key=idempotency_key, fingerprint=fp,
    )
    return ok(result, status_code=201)


@router.get("/strategy/runs/{sid}")
def strategy_runs(sid: str, user: dict = UserDep, offset: int = 0, limit: int = 20):
    _get_strategy_or_404(user, sid)
    limit = max(1, min(limit, 100))
    total = db.val("SELECT COUNT(*) FROM runs WHERE asset_type='strategy' AND asset_id=? AND user_id=? AND run_type='backtest'", (sid, user["id"]))
    rows = db.all("SELECT * FROM runs WHERE asset_type='strategy' AND asset_id=? AND user_id=? AND run_type='backtest' ORDER BY created_at DESC LIMIT ? OFFSET ?",
                  (sid, user["id"], limit, offset))
    return ok(page([runs_svc.run_snapshot(r) for r in rows], total, offset, limit))


# ---------------- versions ----------------

@router.get("/strategy/{sid}/versions")
def list_versions(sid: str, user: dict = UserDep):
    _get_strategy_or_404(user, sid)
    rows = db.all("SELECT * FROM asset_versions WHERE asset_type='strategy' AND asset_id=? ORDER BY version_number", (sid,))
    return ok({
        "items": [{"id": v["id"], "asset_id": v["asset_id"], "run_id": v["run_id"], "version_number": v["version_number"],
                   "name": v["name"], "created_at": v["created_at"]} for v in rows],
        "total": len(rows),
    })


class VersionCreate(BaseModel):
    run_id: Optional[str] = None
    name: Optional[str] = None


@router.post("/strategy/{sid}/versions", status_code=201)
def create_version(sid: str, body: VersionCreate, user: dict = UserDep):
    _get_strategy_or_404(user, sid)
    if body.run_id:
        r = db.one("SELECT * FROM runs WHERE id=? AND user_id=? AND asset_type='strategy' AND asset_id=?", (body.run_id, user["id"], sid))
        if not r:
            raise ApiError(CODE_NOT_FOUND, "关联运行不存在")
    out = assets.save_version(user["id"], "strategy", sid, body.name or "", body.run_id)
    return ok({"version_id": out["version_id"], "version_number": out["version_number"]}, status_code=201)


def _get_version(user: dict, sid: str, vid: str):
    _get_strategy_or_404(user, sid)
    v = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type='strategy' AND asset_id=?", (vid, sid))
    if not v:
        raise ApiError(CODE_NOT_FOUND, "版本不存在")
    return v


@router.post("/strategy/{sid}/versions/{vid}/restore")
def restore_version(sid: str, vid: str, user: dict = UserDep):
    row = _get_strategy_or_404(user, sid)
    v = _get_version(user, sid, vid)
    with db.tx() as conn:
        conn.execute("UPDATE strategies SET code=?, parameters=?, revision=revision+1, updated_at=? WHERE id=?",
                     (v["code"], v["parameters"], now(), sid))
    return ok({"revision": row["revision"] + 1, "restored_version": v["version_number"]})


class VersionPatch(BaseModel):
    name: str


@router.patch("/strategy/{sid}/versions/{vid}")
def patch_version(sid: str, vid: str, body: VersionPatch, user: dict = UserDep):
    _get_version(user, sid, vid)
    with db.tx() as conn:
        conn.execute("UPDATE asset_versions SET name=? WHERE id=?", (body.name, vid))
    return ok({"id": vid, "name": body.name})


@router.delete("/strategy/{sid}/versions/{vid}")
def delete_version(sid: str, vid: str, user: dict = UserDep):
    _get_version(user, sid, vid)
    with db.tx() as conn:
        conn.execute("DELETE FROM asset_versions WHERE id=?", (vid,))
    return ok(None)


# ---------------- AI repair / optimize (contract shape, agent domain pending) ----------------

def _agent_placeholder(user: dict, strategy_row, kind: str, extra_ctx: str = "") -> dict:
    conv_id = new_id("cv")
    title = f"[{kind}] {strategy_row['name']}"
    with db.tx() as conn:
        conn.execute("INSERT INTO conversations(id, user_id, title, pinned, archived, created_at, last_message_at) VALUES(?,?,?,0,0,?,?)",
                     (conv_id, user["id"], title, now(), now()))
        msg = (f"AI {kind} 已排队（携带策略「{strategy_row['name']}」上下文{extra_ctx}）。"
               "Agent 域并行开发中，本接口保证契约形状：会话与运行已创建，稍后可在此会话中继续。")
        conn.execute("INSERT INTO messages(id, conversation_id, role, content, parts, status, created_at) VALUES(?,?,?,?,?,?,?)",
                     (new_id("m"), conv_id, "assistant", msg, _j([{"part_id": new_id("p"), "kind": "text", "type": "text", "status": "done", "content": msg, "seq_start": 0, "seq_end": 1}]), "done", now()))
        run_id = new_id("ar")
        conn.execute("INSERT INTO agent_runs(id, conversation_id, user_id, input, model, approval_mode, status, provider, created_at) VALUES(?,?,?,?,?,?,?,? ,?)",
                     (run_id, conv_id, user["id"], msg, None, "ask", "queued", "placeholder", now()))
    assets.link_artifact(conv_id, "strategy", strategy_row["id"])
    return {"conversation_id": conv_id, "run_id": run_id}


@router.post("/strategy/{sid}/ai-repair")
def ai_repair(sid: str, user: dict = UserDep):
    row = _get_strategy_or_404(user, sid)
    return ok(_agent_placeholder(user, row, "修复", "：最近校验/回测错误"), status_code=202)


@router.post("/strategy/{sid}/ai-optimize")
def ai_optimize(sid: str, user: dict = UserDep):
    row = _get_strategy_or_404(user, sid)
    return ok(_agent_placeholder(user, row, "优化", "：最近成功回测基线"), status_code=202)
