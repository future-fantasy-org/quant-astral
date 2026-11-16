"""QuantSkill routes (contract §7.2)."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter

from ..core.auth import UserDep
from ..core.envelope import ok
from ..services import skill_service

router = APIRouter(tags=["skill"])  # prefix applied by app.main (API_PREFIX)


@router.get("/quant-skills")
def list_skills(user: dict = UserDep, q: str = "", offset: int = 0, limit: int = 20):
    return ok(skill_service.list_skills(q=q, offset=offset, limit=min(limit, 100)))


@router.get("/quant-skill-runs/page")
def list_skill_runs(user: dict = UserDep, conversation_id: Optional[str] = None,
                    offset: int = 0, limit: int = 20):
    return ok(skill_service.list_skill_runs(user["id"], conversation_id, offset, min(limit, 100)))


@router.get("/quant-skill-runs/{srun_id}")
def get_skill_run(srun_id: str, user: dict = UserDep):
    return ok(skill_service.skill_run_dict(skill_service.get_skill_run(user["id"], srun_id)))


@router.get("/quant-skill-runs/{skill_id}/{run_token}/files/{rel_path:path}")
def get_skill_file(skill_id: str, run_token: str, rel_path: str, user: dict = UserDep):
    return skill_service.get_skill_file(user["id"], skill_id, run_token, rel_path)
