# 调优路由 + 运行历史路由
from fastapi import APIRouter, Depends

from ..core.auth import require_user
from ..core.errors import ApiError
from ..core.pagination import page_payload, parse_page
from ..models.db import db
from ..services import tuning as tuning_svc

router = APIRouter(tags=["tuning"])


@router.get("/strategy-parameter-tunings/page")
def tunings_page(market: str | None = None, q: str | None = None,
                 offset: int = 0, limit: int = 20, user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items = tuning_svc.tuning_page(user["id"], market, q, offset, limit)
    return page_payload(items, offset, limit)


@router.get("/strategy/{strategy_id}/parameter-tunings")
def strategy_tunings(strategy_id: str, user: dict = Depends(require_user)):
    return {"items": tuning_svc.list_tunings(user["id"], strategy_id)}


@router.post("/strategy/{strategy_id}/parameter-tunings")
def create_tuning(strategy_id: str, body: dict, user: dict = Depends(require_user)):
    return tuning_svc.create_tuning(user["id"], strategy_id, body)


@router.get("/strategy-parameter-tunings/{tid}")
def tuning_detail(tid: str, user: dict = Depends(require_user)):
    t = tuning_svc.get_tuning(tid, user["id"])
    return tuning_svc.tuning_detail(t)


@router.post("/strategy-parameter-tunings/{tid}/cancel")
def cancel_tuning(tid: str, user: dict = Depends(require_user)):
    return tuning_svc.cancel_tuning(tid, user["id"])


@router.post("/strategy-parameter-tunings/{tid}/runs/{run_id}/apply")
def apply_candidate(tid: str, run_id: str, user: dict = Depends(require_user)):
    return tuning_svc.apply_candidate(tid, run_id, user["id"])


# ---------- 运行历史（契约 §5.2） ----------

SORT_KEYS = {"total_return", "sharpe", "max_drawdown", "trade_count", "created_at"}


def _sort_runs(rows: list[dict], sort_by: str, sort_order: str) -> list[dict]:
    if sort_by not in SORT_KEYS:
        raise ApiError(40001, f"排序键必须为 {'/'.join(sorted(SORT_KEYS))}")
    def key(r):
        if sort_by == "created_at":
            return r["created_at"] or ""
        m = r["metrics"] or {}
        v = m.get(sort_by)
        return v if v is not None else float("-inf")
    return sorted(rows, key=key, reverse=(sort_order != "asc"))


def _run_history(user_id: str, asset_type: str, asset_id: str, sort_by: str, sort_order: str) -> list[dict]:
    from ..services.runs import run_row
    from ..services.assets import require_asset
    require_asset(asset_type, asset_id, user_id)
    rows = db.query("SELECT * FROM runs WHERE user_id=? AND asset_type=? AND asset_id=? AND kind != 'chat'",
                    (user_id, asset_type, asset_id))
    items = [run_row(r) for r in rows]
    return _sort_runs(items, sort_by or "created_at", sort_order or "desc")


history = APIRouter(prefix="/run-history", tags=["run-history"])


@history.get("/strategies/page")
def history_strategies(market: str | None = None, q: str | None = None,
                       offset: int = 0, limit: int = 20, user: dict = Depends(require_user)):
    where, args = ["user_id=?"], [user["id"]]
    if market:
        where.append("market=?"); args.append(market)
    if q:
        where.append("name LIKE ?"); args.append(f"%{q}%")
    rows = db.query(f"SELECT * FROM strategies WHERE {' AND '.join(where)} ORDER BY updated_at DESC", tuple(args))
    items = []
    for s in rows:
        agg = db.one("SELECT COUNT(*) AS n, MAX(created_at) AS last_at FROM runs WHERE asset_type='strategy' AND asset_id=?",
                     (s["id"],))
        items.append({"id": s["id"], "name": s["name"], "market": s["market"],
                      "last_run_at": agg["last_at"], "run_count": agg["n"], "updated_at": s["updated_at"]})
    return page_payload(items[offset:offset + limit], offset, limit, len(items))


@history.get("/strategy-runs/page")
def history_strategy_runs(strategy_id: str, sort_by: str = "created_at", sort_order: str = "desc",
                          offset: int = 0, limit: int = 20, user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items = _run_history(user["id"], "strategy", strategy_id, sort_by, sort_order)
    return page_payload(items[offset:offset + limit], offset, limit, len(items))


@history.get("/factors/page")
def history_factors(market: str | None = None, q: str | None = None,
                    offset: int = 0, limit: int = 20, user: dict = Depends(require_user)):
    where, args = ["user_id=?"], [user["id"]]
    if market:
        where.append("market=?"); args.append(market)
    if q:
        where.append("name LIKE ?"); args.append(f"%{q}%")
    rows = db.query(f"SELECT * FROM factors WHERE {' AND '.join(where)} ORDER BY updated_at DESC", tuple(args))
    items = []
    for f in rows:
        agg = db.one("SELECT COUNT(*) AS n, MAX(created_at) AS last_at FROM runs WHERE asset_type='factor' AND asset_id=?",
                     (f["id"],))
        items.append({"id": f["id"], "name": f["name"], "market": f["market"], "code_type": f["code_type"],
                      "last_run_at": agg["last_at"], "run_count": agg["n"], "updated_at": f["updated_at"]})
    return page_payload(items[offset:offset + limit], offset, limit, len(items))


@history.get("/factor-runs/page")
def history_factor_runs(factor_id: str, sort_by: str = "created_at", sort_order: str = "desc",
                        offset: int = 0, limit: int = 20, user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items = _run_history(user["id"], "factor", factor_id, sort_by, sort_order)
    return page_payload(items[offset:offset + limit], offset, limit, len(items))
