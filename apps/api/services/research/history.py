"""Run history pages (contract §5.2). Missing metrics stay null, never 0."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter

from qalib.envelope import CODE_BAD_PARAM, ApiError, ok, page

from .db import db
from .deps import UserDep
from .runs_service import run_snapshot

router = APIRouter()

_SORT_KEYS = {"total_return", "sharpe", "max_drawdown", "trade_count", "created_at"}


def _sort_items(items: list, sort_by: str, sort_order: str) -> list:
    if sort_by not in _SORT_KEYS:
        raise ApiError(CODE_BAD_PARAM, f"sort_by 必须是 {'/'.join(sorted(_SORT_KEYS))}")
    reverse = sort_order.lower() != "asc"
    if sort_by == "created_at":
        return sorted(items, key=lambda it: it.get("created_at") or "", reverse=reverse)
    # Keep runs with missing/null metrics (failed/cancelled) at the bottom regardless of sort direction
    with_val = [it for it in items if (it.get("metrics") or {}).get(sort_by) is not None]
    without_val = [it for it in items if (it.get("metrics") or {}).get(sort_by) is None]
    with_val.sort(key=lambda it: float(it["metrics"][sort_by]), reverse=reverse)
    without_val.sort(key=lambda it: it.get("created_at") or "", reverse=True)
    return with_val + without_val


def _runs_page(user: dict, run_type: str, asset_type: str, asset_id: Optional[str],
               offset: int, limit: int, sort_by: str, sort_order: str):
    limit = max(1, min(limit, 100))
    where, args = "user_id=? AND run_type=? AND asset_type=?", [user["id"], run_type, asset_type]
    if asset_id:
        where += " AND asset_id=?"
        args.append(asset_id)
    rows = db.all(f"SELECT * FROM runs WHERE {where}", tuple(args))
    items = _sort_items([run_snapshot(r) for r in rows], sort_by, sort_order)
    total = len(items)
    return ok(page(items[offset:offset + limit], total, offset, limit))


def _asset_page(user: dict, table: str, market: Optional[str], q: str, offset: int, limit: int):
    limit = max(1, min(limit, 100))
    where, args = "user_id=?", [user["id"]]
    if market:
        where += " AND market=?"
        args.append(market)
    if q:
        where += " AND name LIKE ?"
        args.append(f"%{q}%")
    total = db.val(f"SELECT COUNT(*) FROM {table} WHERE {where}", tuple(args))
    cols = "id, name, market, reference_market, updated_at" if table == "strategies" else "id, name, market, updated_at"
    rows = db.all(f"SELECT {cols} FROM {table} WHERE {where} ORDER BY updated_at DESC LIMIT ? OFFSET ?",
                  tuple(args + [limit, offset]))
    asset_type = "strategy" if table == "strategies" else "factor"
    enriched = []
    for r in rows:
        d = dict(r)
        stat = db.one(
            "SELECT COUNT(*) AS cnt, MAX(created_at) AS last_at FROM runs WHERE user_id=? AND asset_type=? AND asset_id=?",
            (user["id"], asset_type, d["id"]),
        )
        d["run_count"] = int(stat["cnt"]) if stat else 0
        d["last_run_at"] = (stat["last_at"] if stat and stat["last_at"] else d.get("updated_at"))
        enriched.append(d)
    return ok(page(enriched, total, offset, limit))


@router.get("/run-history/strategies/page")
def strategies_page(user: dict = UserDep, market: Optional[str] = None, q: str = "",
                    offset: int = 0, limit: int = 20):
    return _asset_page(user, "strategies", market, q, offset, limit)


@router.get("/run-history/factors/page")
def factors_page(user: dict = UserDep, market: Optional[str] = None, q: str = "",
                 offset: int = 0, limit: int = 20):
    return _asset_page(user, "factors", market, q, offset, limit)


@router.get("/run-history/strategy-runs/page")
def strategy_runs_page(user: dict = UserDep, strategy_id: Optional[str] = None,
                       sort_by: str = "created_at", sort_order: str = "desc",
                       offset: int = 0, limit: int = 20):
    return _runs_page(user, "backtest", "strategy", strategy_id, offset, limit, sort_by, sort_order)


@router.get("/run-history/factor-runs/page")
def factor_runs_page(user: dict = UserDep, factor_id: Optional[str] = None,
                     sort_by: str = "created_at", sort_order: str = "desc",
                     offset: int = 0, limit: int = 20):
    return _runs_page(user, "factor_analysis", "factor", factor_id, offset, limit, sort_by, sort_order)
