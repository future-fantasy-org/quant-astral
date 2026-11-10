"""QuantSkill 路由：技能目录、运行记录分页、执行快照、文件下载。

文件端点：先校验执行归属（不一致按 not_found），再规范化路径（resolve 后必须在工作区内，
防 ../ 穿越），只读下载。
"""
from __future__ import annotations

import os

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.core.auth import check_ownership, require_user
from app.core.envelope import ApiError, Page, ok, page_params
from app.db import get_session
from app.models import SkillRunModel
from app.services.skills import search_skills, skill_snapshot_dict

router = APIRouter()


@router.get("/quant-skills")
def list_skills(
    q: str | None = None,
    offset: int = 0,
    limit: int = 20,
    session: Session = Depends(get_session),  # noqa: ARG001
    user_id: int = Depends(require_user),
):
    _ = user_id, session
    offset, limit = page_params(offset, limit)
    items = search_skills(q)
    return ok(Page(items=items[offset : offset + limit], total=len(items), offset=offset, limit=limit).as_dict())


def _run_dict(run: SkillRunModel) -> dict:
    return {
        "id": run.id,
        "run_id": run.run_id,
        "skill_id": run.skill_id,
        "conversation_id": run.conversation_id,
        "chat_run_id": run.chat_run_id,
        "task_id": run.task_id,
        "sandbox_id": run.sandbox_id,
        "status": run.status,
        "exit_code": run.exit_code,
        "validation_status": run.validation_status,
        "created_at": run.created_at.isoformat(),
    }


@router.get("/quant-skill-runs/page")
def page_skill_runs(
    offset: int = 0,
    limit: int = 20,
    conversation_id: int | None = None,
    skill_id: str | None = None,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    offset, limit = page_params(offset, limit)
    q = session.query(SkillRunModel).filter(SkillRunModel.user_id == user_id)
    if conversation_id is not None:
        q = q.filter(SkillRunModel.conversation_id == conversation_id)
    if skill_id:
        q = q.filter(SkillRunModel.skill_id == skill_id)
    total = q.count()
    rows = q.order_by(SkillRunModel.id.desc()).offset(offset).limit(limit).all()
    return ok(Page(items=[_run_dict(r) for r in rows], total=total, offset=offset, limit=limit).as_dict())


def _load_run(session: Session, run_id: str, user_id: int) -> SkillRunModel:
    run = session.query(SkillRunModel).filter(SkillRunModel.run_id == run_id).first()
    if run is None:
        raise ApiError("not_found", "技能运行不存在")
    check_ownership(run.user_id, user_id)
    return run


@router.get("/quant-skill-runs/{run_id}")
def get_skill_run(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_run(session, run_id, user_id)
    return ok(skill_snapshot_dict(run))


@router.get("/quant-skill-runs/{skill_id}/{run_id}/files/{file_path:path}")
def download_skill_file(
    skill_id: str,
    run_id: str,
    file_path: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = session.query(SkillRunModel).filter(
        SkillRunModel.skill_id == skill_id, SkillRunModel.run_id == run_id
    ).first()
    if run is None or run.skill_id != skill_id:
        raise ApiError("not_found", "技能运行不存在")
    check_ownership(run.user_id, user_id)  # 跨用户按不存在处理
    if not run.workdir:
        raise ApiError("not_found", "工作区不存在")
    workdir = os.path.realpath(run.workdir)
    target = os.path.realpath(os.path.join(workdir, file_path))
    if target != workdir and not target.startswith(workdir + os.sep):
        raise ApiError("not_found", "非法路径")
    if not os.path.isfile(target):
        raise ApiError("not_found", "文件不存在")
    return FileResponse(target, filename=os.path.basename(target))
