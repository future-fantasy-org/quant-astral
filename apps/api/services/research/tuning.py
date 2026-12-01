"""Parameter tuning routes (contract §5.1)."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter
from pydantic import BaseModel, Field

from qalib.envelope import CODE_NOT_FOUND, CODE_STATE_CONFLICT, ApiError, no_content, ok, page

from . import runs_service as svc
from .db import db, now
from .deps import UserDep

router = APIRouter()

_TERMINAL = ("succeeded", "failed", "cancelled")


@router.get("/strategy-parameter-tunings/page")
def tunings_page(user: dict = UserDep, market: Optional[str] = None, q: str = "",
                 offset: int = 0, limit: int = 20):
    limit = max(1, min(limit, 100))
    where, args = "t.user_id=?", [user["id"]]
    if market:
        where += " AND s.market=?"
        args.append(market)
    if q:
        where += " AND s.name LIKE ?"
        args.append(f"%{q}%")
    rows = db.all(
        f"""SELECT s.id AS strategy_id, s.name, s.market,
               MAX(t.created_at) AS last_run_at, COUNT(t.id) AS run_count
            FROM strategies s LEFT JOIN tuning_tasks t ON t.strategy_id = s.id
            WHERE {where} AND (
                EXISTS(SELECT 1 FROM runs r WHERE r.asset_type='strategy' AND r.asset_id=s.id AND r.tuning_id IS NOT NULL)
                OR t.id IS NOT NULL)
            GROUP BY s.id, s.name, s.market
            ORDER BY last_run_at DESC LIMIT ? OFFSET ?""",
        tuple(args + [limit, offset]),
    )
    total_rows = db.all(
        f"""SELECT s.id FROM strategies s LEFT JOIN tuning_tasks t ON t.strategy_id = s.id
            WHERE {where} AND (
                EXISTS(SELECT 1 FROM runs r WHERE r.asset_type='strategy' AND r.asset_id=s.id AND r.tuning_id IS NOT NULL)
                OR t.id IS NOT NULL)
            GROUP BY s.id""",
        tuple(args),
    )
    items = [{
        "strategy_id": r["strategy_id"], "name": r["name"], "market": r["market"],
        "last_run_at": r["last_run_at"], "run_count": r["run_count"] or 0,
    } for r in rows]
    return ok(page(items, len(total_rows), offset, limit))


@router.get("/strategy/{sid}/parameter-tunings")
def strategy_tunings(sid: str, user: dict = UserDep):
    s = db.one("SELECT id FROM strategies WHERE id=? AND user_id=?", (sid, user["id"]))
    if not s:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    rows = db.all("SELECT * FROM tuning_tasks WHERE strategy_id=? AND user_id=? ORDER BY created_at DESC",
                  (sid, user["id"]))
    items = []
    for t in rows:
        finished = db.val(
            "SELECT COUNT(*) FROM runs WHERE (tuning_id=? OR id=?) AND status IN ('succeeded','failed','cancelled')",
            (t["id"], t["baseline_run_id"] or ""),
        ) or 0
        items.append({
            "id": t["id"], "strategy_id": t["strategy_id"], "objective": t["objective"], "status": t["status"],
            "baseline_run_id": t["baseline_run_id"], "best_run_id": t["best_run_id"],
            "finished": finished, "created_at": t["created_at"], "finished_at": t["finished_at"],
        })
    return ok({"items": items, "total": len(items)})


class TuningCreate(BaseModel):
    objective: str
    param_space: dict[str, list]
    max_candidates: int = Field(default=63, le=63, ge=1)


@router.post("/strategy/{sid}/parameter-tunings", status_code=201)
def create_tuning(sid: str, body: TuningCreate, user: dict = UserDep):
    out = svc.create_tuning(user, sid, body.objective, body.param_space, body.max_candidates)
    return ok({"tuning_id": out["tuning_id"], "candidates": out["candidates"]}, status_code=201)


@router.get("/strategy-parameter-tunings/{tid}")
def tuning_detail(tid: str, user: dict = UserDep):
    return ok(svc.tuning_detail(tid, user["id"]))


@router.post("/strategy-parameter-tunings/{tid}/cancel", status_code=204)
def cancel_tuning(tid: str, user: dict = UserDep):
    t = db.one("SELECT * FROM tuning_tasks WHERE id=? AND user_id=?", (tid, user["id"]))
    if not t:
        raise ApiError(CODE_NOT_FOUND, "调优任务不存在")
    if t["status"] in _TERMINAL:
        raise ApiError(CODE_STATE_CONFLICT, f"任务已处于终态 {t['status']}")
    with db.tx() as conn:
        conn.execute("UPDATE tuning_tasks SET status='cancelled', finished_at=? WHERE id=?", (now(), tid))
    svc.notify(user["id"], "调优任务已取消", f"调优任务 {tid[:8]} 已请求取消。")
    return no_content()


@router.post("/strategy-parameter-tunings/{tid}/runs/{run_id}/apply")
def apply_candidate(tid: str, run_id: str, user: dict = UserDep):
    return ok(svc.apply_candidate(user, tid, run_id))
