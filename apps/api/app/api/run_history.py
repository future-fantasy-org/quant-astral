"""Run history pages (contract §5.2). Missing metrics stay null, never 0."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter

from ..core.auth import UserDep
from ..core.envelope import CODE_BAD_PARAM, ApiError, ok, page
from ..models.db import db
from ..services.runs_service import run_snapshot, uj

router = APIRouter()

_SORT_KEYS = {"total_return", "sharpe", "max_drawdown", "trade_count", "created_at"}


def _sort_items(items: list[dict], sort_by: str, sort_order: str) -> list[dict]:
    if sort_by not in _SORT_KEYS:
        raise ApiError(CODE_BAD_PARAM, f"sort_by 必须是 {'/'.join(sorted(_SORT_KEYS))}")
    reverse = sort_order.lower() != "asc"

    def key(it: dict):
        if sort_by == "created_at":
            return (0, it.get("created_at") or "")
        v = (it.get("metrics") or {}).get(sort_by)
        # None sorts last regardless of direction
        return (0 if v is not None else 1, v if v is not None else 0)

    return sorted(items, key=key, reverse=reverse)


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
    rows = db.all(f"SELECT id, name, market, updated_at FROM {table} WHERE {where} ORDER BY updated_at DESC LIMIT ? OFFSET ?",
                  tuple(args + [limit, offset]))
    return ok(page([dict(r) for r in rows], total, offset, limit))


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
