"""参数调优服务：候选生成、运行驱动、目标排序、取消收敛、来源快照与有效性检查。

- 来源代码与参数在任务创建时冻结并记哈希；apply 前校验快照一致。
- 每个候选（含可选基线）独立提交一次运行；基线与候选共用同一默认回测参数（同区间同成本）。
- 失败/取消/无目标值候选不参与 best_run_id 选择。
"""
from __future__ import annotations

import hashlib
import itertools
import json
import threading
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.envelope import ApiError
from app.models import AssetModel, RunModel, RunResultModel, TuningCandidateModel, TuningTaskModel, utcnow
from app.services import runs as runs_service

MAX_CANDIDATES = 63

# 测试可切换：inline 同步驱动；manual 不自动驱动（服务层直接调用 create_tuning_task 构造状态）。
execution_mode = "thread"


def new_tuning_id() -> str:
    return uuid.uuid4().hex


def _sha256_json(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=False, sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()


def _strategy_params(asset: AssetModel) -> dict[str, Any]:
    return dict((asset.parameters or {}).get("strategy") or {})


def check_effectiveness(code: str, param_space: dict[str, Any]) -> list[str]:
    """静态扫描：候选参数名未出现在策略代码文本 → 提示调优可能无效。"""
    warnings: list[str] = []
    for name in param_space:
        if str(name) not in (code or ""):
            warnings.append(f"参数 {name} 未在代码中引用，调优可能无效")
    return warnings


def expand_param_space(param_space: dict[str, Any]) -> list[dict[str, Any]]:
    """参数空间笛卡尔积展开为候选组合；总数超 63 → invalid_param。"""
    if not isinstance(param_space, dict) or not param_space:
        raise ApiError("invalid_param", "param_space 不能为空")
    names = list(param_space.keys())
    values: list[list[Any]] = []
    for n in names:
        v = param_space[n]
        if not isinstance(v, list) or not v:
            raise ApiError("invalid_param", f"参数 {n} 的候选值必须为非空列表")
        values.append(list(v))
    combos = list(itertools.product(*values))
    if len(combos) > MAX_CANDIDATES:
        raise ApiError("invalid_param", f"候选组合数超过上限 {MAX_CANDIDATES}")
    return [dict(zip(names, combo)) for combo in combos]


def _default_backtest_params(asset: AssetModel) -> dict[str, Any]:
    # 与普通回测提交共用同一默认口径（同区间同成本），保证基线与候选可比。
    from app.api.routes_runs import _default_backtest_params as _default

    return _default(asset)


def _submit_candidate_run(
    session: Session, task: TuningTaskModel, asset: AssetModel, effective: dict[str, Any]
) -> RunModel:
    params = _default_backtest_params(asset)
    params["strategy"] = effective
    run = runs_service.create_run(
        session,
        kind="strategy",
        asset_id=asset.id,
        user_id=task.user_id,
        market=asset.market,
        code=task.code,
        code_type=None,
        params=params,
    )
    return run


def create_tuning_task(
    session: Session,
    strategy_id: int,
    user_id: int,
    objective: str,
    param_space: dict[str, Any],
    baseline: bool = True,
    autostart: bool = True,
) -> TuningTaskModel:
    """冻结快照、创建任务与全部候选运行。autostart=False 供测试/取消场景构造状态。"""
    asset = session.get(AssetModel, strategy_id)
    if asset is None or asset.kind != "strategy":
        raise ApiError("not_found", "策略不存在")
    if asset.user_id != user_id:
        raise ApiError("not_found", "策略不存在")
    if not objective or not str(objective).strip():
        raise ApiError("invalid_param", "objective 不能为空")
    combos = expand_param_space(param_space)
    source_params = _strategy_params(asset)
    code = asset.code or ""

    # 受理点算力扣减：调优任务 50；余额不足 → quota_exceeded，任务不创建
    from app.core import audit as audit_service
    from app.services import wallet as wallet_service

    wallet_service.charge(session, user_id, "tuning")

    task = TuningTaskModel(
        id=new_tuning_id(),
        strategy_id=asset.id,
        user_id=user_id,
        objective=str(objective).strip(),
        status="running",
        param_space=dict(param_space),
        code=code,
        source_params=source_params,
        source_code_hash=_sha256_json(code),
        source_params_hash=_sha256_json(source_params),
        warnings=check_effectiveness(code, param_space),
    )
    session.add(task)
    session.flush()

    candidates: list[TuningCandidateModel] = []

    def _add(run: RunModel, cand_params: dict[str, Any], effective_params: dict[str, Any], is_baseline: bool):
        cand = TuningCandidateModel(
            tuning_id=task.id,
            run_id=run.id,
            candidate_params=cand_params,
            effective_strategy_params=effective_params,
            is_baseline=is_baseline,
            status="queued",
        )
        session.add(cand)
        candidates.append(cand)

    if baseline:
        run = _submit_candidate_run(session, task, asset, dict(source_params))
        task.baseline_run_id = run.id
        _add(run, {}, dict(source_params), True)
    for combo in combos:
        effective = {**source_params, **combo}
        run = _submit_candidate_run(session, task, asset, effective)
        _add(run, dict(combo), effective, False)

    task.total_candidates = len(candidates)
    audit_service.audit(session, "tuning", "create", user_id,
                        {"tuning_id": task.id, "objective": task.objective,
                         "total_candidates": task.total_candidates})
    session.commit()
    if autostart:
        start_drive(task.id)
    return task


def start_drive(tuning_id: str) -> None:
    if execution_mode == "manual":
        return
    if execution_mode == "inline":
        drive_tuning(tuning_id)
        return
    threading.Thread(target=drive_tuning, args=(tuning_id,), daemon=True).start()


def _objective_from_metrics(metrics: dict[str, Any] | None, objective: str) -> float | None:
    if not metrics:
        return None
    v = metrics.get(objective)
    if isinstance(v, bool) or v is None:
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def sync_candidate_from_run(session: Session, task: TuningTaskModel, cand: TuningCandidateModel) -> None:
    """以运行的最终状态与结果归档刷新候选记录。"""
    run = session.get(RunModel, cand.run_id)
    if run is None:
        return
    cand.status = run.status
    cand.error = run.error
    result_row = session.get(RunResultModel, cand.run_id)
    result = (result_row.result if result_row is not None else None) or {}
    metrics = result.get("metrics") or {}
    cand.metrics = metrics
    cand.equity = result.get("equity", [])
    cand.objective_value = _objective_from_metrics(metrics, task.objective)


def recompute_task(session_factory_get: Any, tuning_id: str) -> TuningTaskModel:
    """从运行归档重建候选状态、终态计数与最佳候选（测试与线程驱动共用）。"""
    session = session_factory_get()
    try:
        return recompute_task_in_session(session, tuning_id)
    finally:
        session.close()


def recompute_task_in_session(session: Session, tuning_id: str) -> TuningTaskModel:
    task = session.get(TuningTaskModel, tuning_id)
    if task is None:
        raise ApiError("not_found", "调优任务不存在")
    cands = session.scalars(
        select(TuningCandidateModel).where(TuningCandidateModel.tuning_id == tuning_id)
    ).all()
    completed = failed = cancelled = 0
    best_run_id: str | None = None
    best_value: float | None = None
    all_terminal = True
    for c in cands:
        sync_candidate_from_run(session, task, c)
        if c.status in ("queued", "running", "cancelling"):
            all_terminal = False
        elif c.status == "succeeded":
            completed += 1
            if c.objective_value is not None and (best_value is None or c.objective_value > best_value):
                best_value = c.objective_value
                best_run_id = c.run_id
        elif c.status == "failed":
            failed += 1
        elif c.status == "cancelled":
            cancelled += 1
        else:
            all_terminal = False
    task.completed_count = completed
    task.failed_count = failed
    task.cancelled_count = cancelled
    task.best_run_id = best_run_id
    if all_terminal and task.status == "running":
        task.status = "completed"
        task.finished_at = utcnow()
        from app.services import notify as notify_service

        notify_service.notify_task_terminal(
            session, task.user_id, "task", "调优任务完成",
            f"调优任务 {tuning_id} 完成：{completed} 成功 / {failed} 失败 / {cancelled} 取消",
        )
    session.commit()
    return task


def drive_tuning(tuning_id: str) -> None:
    """顺序驱动候选运行；任务被取消后停止驱动。"""
    session = get_session_safe()
    try:
        task = session.get(TuningTaskModel, tuning_id)
        if task is None:
            return
        cands = session.scalars(
            select(TuningCandidateModel)
            .where(TuningCandidateModel.tuning_id == tuning_id)
            .order_by(TuningCandidateModel.id)
        ).all()
        for cand in cands:
            fresh = session.get(TuningTaskModel, tuning_id)
            if fresh is None or fresh.status != "running":
                return
            run = session.get(RunModel, cand.run_id)
            if run is None or run.status != "queued":
                continue
            session.close()
            runs_service.execute_run(cand.run_id)
            session = get_session_safe()
            recompute_task_in_session(session, tuning_id)
        recompute_task_in_session(session, tuning_id)
    finally:
        session.close()


def get_session_safe():
    from app.db import get_session

    return get_session()


def load_task(session: Session, tuning_id: str, user_id: int) -> TuningTaskModel:
    task = session.get(TuningTaskModel, tuning_id)
    if task is None:
        raise ApiError("not_found", "调优任务不存在")
    if task.user_id != user_id:
        raise ApiError("not_found", "调优任务不存在")
    return task


def cancel_tuning(session: Session, tuning_id: str, user_id: int) -> TuningTaskModel:
    """取消：停止未开始候选、尽力终止运行中；已完成候选保留。"""
    task = load_task(session, tuning_id, user_id)
    if task.status != "running":
        raise ApiError("invalid_param", "任务已结束，无法取消")
    cands = session.scalars(
        select(TuningCandidateModel).where(TuningCandidateModel.tuning_id == tuning_id)
    ).all()
    for cand in cands:
        if cand.status not in ("queued", "running", "cancelling"):
            continue  # 已完成候选保留
        run = session.get(RunModel, cand.run_id)
        if run is not None and run.status not in runs_service.TERMINAL_STATUSES:
            runs_service.request_cancel(session, run)
        fresh = session.get(RunModel, cand.run_id)
        if fresh is not None and fresh.status == "cancelled":
            cand.status = "cancelled"
            cand.error = "任务取消"
    task.status = "cancelled"
    task.finished_at = utcnow()
    # 取消即失败回退：退还任务受理扣减的算力（流水可核对）
    from app.services import notify as notify_service
    from app.services import wallet as wallet_service

    wallet_service.refund(session, task.user_id, "tuning", tuning_id)
    notify_service.notify_task_terminal(
        session, task.user_id, "task", "调优任务已取消",
        f"调优任务 {tuning_id} 已取消，算力扣减已回退",
    )
    session.commit()
    # 运行中候选的最终状态由其执行线程收敛后经 recompute 刷新；此处先按当前快照汇总。
    recompute_counts_preserve_status(session, tuning_id)
    return task


def recompute_counts_preserve_status(session: Session, tuning_id: str) -> None:
    """取消后仅刷新终态计数与 best_run_id，不改任务 cancelled 终态。"""
    task = session.get(TuningTaskModel, tuning_id)
    if task is None:
        return
    cands = session.scalars(
        select(TuningCandidateModel).where(TuningCandidateModel.tuning_id == tuning_id)
    ).all()
    completed = failed = cancelled = 0
    best_run_id: str | None = None
    best_value: float | None = None
    for c in cands:
        if c.status == "succeeded":
            completed += 1
            if c.objective_value is not None and (best_value is None or c.objective_value > best_value):
                best_value = c.objective_value
                best_run_id = c.run_id
        elif c.status == "failed":
            failed += 1
        elif c.status == "cancelled":
            cancelled += 1
    task.completed_count = completed
    task.failed_count = failed
    task.cancelled_count = cancelled
    task.best_run_id = best_run_id
    session.commit()


# ---------------------------------------------------------------------------
# 序列化
# ---------------------------------------------------------------------------


def task_dict(task: TuningTaskModel) -> dict[str, Any]:
    return {
        "id": task.id,
        "strategy_id": task.strategy_id,
        "objective": task.objective,
        "status": task.status,
        "param_space": task.param_space,
        "baseline_run_id": task.baseline_run_id,
        "best_run_id": task.best_run_id,
        "source_code_hash": task.source_code_hash,
        "source_params_hash": task.source_params_hash,
        "total_candidates": task.total_candidates,
        "completed_count": task.completed_count,
        "failed_count": task.failed_count,
        "cancelled_count": task.cancelled_count,
        "warnings": task.warnings or [],
        "created_at": task.created_at.isoformat(),
        "finished_at": task.finished_at.isoformat() if task.finished_at else None,
    }


def candidate_dict(cand: TuningCandidateModel) -> dict[str, Any]:
    return {
        "run_id": cand.run_id,
        "candidate_params": cand.candidate_params,
        "effective_strategy_params": cand.effective_strategy_params,
        "is_baseline": cand.is_baseline,
        "status": cand.status,
        "objective_value": cand.objective_value,
        "metrics": cand.metrics,
        "equity": cand.equity,
        "error": cand.error,
        "applied_at": cand.applied_at.isoformat() if cand.applied_at else None,
    }


def task_detail(session: Session, tuning_id: str, user_id: int) -> dict[str, Any]:
    task = load_task(session, tuning_id, user_id)
    cands = session.scalars(
        select(TuningCandidateModel).where(TuningCandidateModel.tuning_id == tuning_id)
    ).all()
    # 目标值降序，None 排后；其余按创建顺序稳定排序
    ranked = sorted(
        enumerate(cands),
        key=lambda t: (
            0 if t[1].objective_value is not None else 1,
            -(t[1].objective_value if t[1].objective_value is not None else 0.0),
            t[0],
        ),
    )
    d = task_dict(task)
    d["candidates"] = [candidate_dict(c) for _, c in ranked]
    return d
