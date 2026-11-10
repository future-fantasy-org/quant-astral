"""参数调优路由：创建任务、按策略分页/列表、详情、取消、应用候选。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.auth import check_ownership, require_user
from app.core.envelope import ApiError, Page, ok, page_params
from app.db import get_session
from app.models import AssetModel, RunModel, TuningCandidateModel, TuningTaskModel, utcnow
from app.services import runs as runs_service
from app.services import tunings as tunings_service

router = APIRouter()


@router.post("/strategy/{strategy_id}/parameter-tunings")
def create_tuning(
    strategy_id: int,
    body: dict[str, Any],
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    if not isinstance(body, dict):
        raise ApiError("invalid_param", "请求体不能为空")
    objective = body.get("objective")
    param_space = body.get("param_space")
    baseline = body.get("baseline", True)
    if not isinstance(baseline, bool):
        raise ApiError("invalid_param", "baseline 必须为布尔值")
    task = tunings_service.create_tuning_task(
        session,
        strategy_id=strategy_id,
        user_id=user_id,
        objective=objective,
        param_space=param_space,
        baseline=baseline,
    )
    return JSONResponse_CREATED(tunings_service.task_dict(task))


def JSONResponse_CREATED(payload: dict[str, Any]):
    from fastapi.responses import JSONResponse

    return JSONResponse(content=ok(payload), status_code=201)


@router.get("/strategy-parameter-tunings/page")
def tunings_page(
    offset: int = 0,
    limit: int = 20,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    """按策略聚合：策略摘要 + 调优任务数 + 最近运行时间。"""
    offset, limit = page_params(offset, limit)
    task_rows = session.scalars(
        select(TuningTaskModel).where(TuningTaskModel.user_id == user_id)
    ).all()
    by_strategy: dict[int, list[TuningTaskModel]] = {}
    for t in task_rows:
        by_strategy.setdefault(t.strategy_id, []).append(t)
    entries = []
    for sid, tasks in by_strategy.items():
        asset = session.get(AssetModel, sid)
        if asset is None or asset.kind != "strategy":
            continue
        check_ownership(asset.user_id, user_id)
        run_ids = session.scalars(
            select(TuningCandidateModel.run_id).where(
                TuningCandidateModel.tuning_id.in_([t.id for t in tasks])
            )
        ).all()
        last_run_at = None
        if run_ids:
            last_run_at = session.scalar(
                select(func.max(RunModel.created_at)).where(RunModel.id.in_(run_ids))
            )
        entries.append(
            {
                "strategy_id": sid,
                "strategy_name": asset.name,
                "market": asset.market,
                "last_run_at": last_run_at.isoformat() if last_run_at else None,
                "task_count": len(tasks),
            }
        )
    entries.sort(key=lambda e: e["last_run_at"] or "", reverse=True)
    total = len(entries)
    items = entries[offset : offset + limit]
    return ok(Page(items=items, total=total, offset=offset, limit=limit).as_dict())


@router.get("/strategy/{strategy_id}/parameter-tunings")
def list_strategy_tunings(
    strategy_id: int,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    asset = session.get(AssetModel, strategy_id)
    if asset is None or asset.kind != "strategy":
        raise ApiError("not_found", "策略不存在")
    check_ownership(asset.user_id, user_id)
    tasks = session.scalars(
        select(TuningTaskModel)
        .where(TuningTaskModel.strategy_id == strategy_id, TuningTaskModel.user_id == user_id)
        .order_by(TuningTaskModel.created_at.desc())
    ).all()
    return ok([tunings_service.task_dict(t) for t in tasks])


@router.get("/strategy-parameter-tunings/{tuning_id}")
def tuning_detail(
    tuning_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    # 读取前先按运行归档刷新一次（进度/排序实时性）
    if session.get(TuningTaskModel, tuning_id) is not None:
        tunings_service.recompute_task_in_session(session, tuning_id)
    return ok(tunings_service.task_detail(session, tuning_id, user_id))


@router.post("/strategy-parameter-tunings/{tuning_id}/cancel")
def cancel_tuning(
    tuning_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    task = tunings_service.cancel_tuning(session, tuning_id, user_id)
    return ok(tunings_service.task_dict(task))


@router.post("/strategy-parameter-tunings/{tuning_id}/runs/{run_id}/apply")
def apply_candidate(
    tuning_id: str,
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    task = tunings_service.load_task(session, tuning_id, user_id)
    cand = session.scalar(
        select(TuningCandidateModel).where(
            TuningCandidateModel.tuning_id == tuning_id,
            TuningCandidateModel.run_id == run_id,
        )
    )
    if cand is None:
        raise ApiError("not_found", "候选不存在或不属于该任务")

    def _payload(strategy: AssetModel) -> dict[str, Any]:
        from app.api.routes_assets import _asset_dict

        return {
            "strategy": _asset_dict(strategy),
            "applied": cand.applied_at.isoformat() if cand.applied_at else None,
            "requires_version_save": True,
        }

    asset = session.get(AssetModel, task.strategy_id)
    if asset is None or asset.kind != "strategy":
        raise ApiError("not_found", "策略不存在")
    check_ownership(asset.user_id, user_id)

    if cand.applied_at is not None:
        # 幂等：已应用候选重复 apply 返回同结果
        return ok(_payload(asset))

    run = session.get(RunModel, run_id)
    if run is None or run.status != "succeeded":
        raise ApiError("invalid_param", "候选运行未成功，不可应用")

    # 来源快照校验：代码或参数已变化 → 冲突，不静默覆盖
    source_params_now = dict((asset.parameters or {}).get("strategy") or {})
    code_hash_now = tunings_service._sha256_json(asset.code or "")
    params_hash_now = tunings_service._sha256_json(source_params_now)
    if code_hash_now != task.source_code_hash or params_hash_now != task.source_params_hash:
        raise ApiError("conflict", "来源已变化，请重新获取")

    # 应用：覆盖当前策略 parameters.strategy（STRATEGY_PARAMS 范围），应用≠保存版本
    parameters = dict(asset.parameters or {})
    parameters["strategy"] = dict(cand.effective_strategy_params)
    asset.parameters = parameters
    asset.updated_at = utcnow()
    cand.applied_at = utcnow()
    from app.core import audit as audit_service

    audit_service.audit(session, "tuning", "apply", user_id,
                        {"tuning_id": tuning_id, "run_id": run_id,
                         "strategy_id": asset.id,
                         "requires_version_save": True})
    session.commit()
    return ok(_payload(asset))
