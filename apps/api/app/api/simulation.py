"""Simulation account routes (contract §6, research side)."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..core.auth import UserDep
from ..core.envelope import CODE_BAD_PARAM, CODE_STATE_CONFLICT, ApiError, ok
from ..services import simulation_service as sim

router = APIRouter()


class AccountCreate(BaseModel):
    strategy_id: str
    version_id: str
    name: Optional[str] = None
    init_cash: float = Field(gt=0)


@router.post("/simulation-accounts", status_code=201)
def create_account(body: AccountCreate, user: dict = UserDep):
    return ok(sim.create_account(user, body.strategy_id, body.version_id, body.name, body.init_cash), status_code=201)


@router.get("/simulation-accounts")
def list_accounts(user: dict = UserDep, offset: int = 0, limit: int = 20):
    return ok(sim.list_accounts(user, offset, limit))


@router.get("/simulation-accounts/{aid}")
def account_detail(aid: str, user: dict = UserDep):
    return ok(sim.account_detail(user, aid))


class AccountPatch(BaseModel):
    name: Optional[str] = None
    version_id: Optional[str] = None


@router.patch("/simulation-accounts/{aid}")
def patch_account(aid: str, body: AccountPatch, user: dict = UserDep):
    if body.name is None and body.version_id is None:
        raise ApiError(CODE_BAD_PARAM, "至少提供 name 或 version_id")
    return ok(sim.patch_account(user, aid, body.name, body.version_id))


@router.delete("/simulation-accounts/{aid}")
def delete_account(aid: str, user: dict = UserDep, confirm_name: str = ""):
    sim.delete_account(user, aid, confirm_name)
    return ok(None)


@router.post("/simulation-accounts/{aid}/start")
def start_account(aid: str, user: dict = UserDep):
    return ok(sim.start_account(user, aid))


@router.post("/simulation-accounts/{aid}/stop")
def stop_account(aid: str, user: dict = UserDep):
    return ok(sim.stop_account(user, aid))


@router.post("/simulation-accounts/{aid}/restart")
def restart_account(aid: str, user: dict = UserDep):
    return ok(sim.restart_account(user, aid))
