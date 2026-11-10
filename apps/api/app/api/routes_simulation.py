"""仿真盘业务路由：versioned-page、账户 CRUD、状态机控制（§6.1）。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.auth import check_ownership, require_user
from app.core.envelope import ApiError, Page, ok, page_params
from app.db import get_session
from app.models import (
    AssetModel,
    AssetVersionModel,
    SimulationAccountModel,
    utcnow,
)
from app.services import sim_runner

router = APIRouter()

# 控制状态机（§6.1）：stopped→starting→running；starting→failed；running→stopping→stopped；
# failed→starting。重复控制幂等安全；非法转移 conflict。
_START_ALLOWED = {"stopped", "failed"}
_STOP_ALLOWED = {"running"}
_RESTART_ALLOWED = {"stopped", "running", "failed"}


def _audit(acct: SimulationAccountModel, action: str, **detail: Any) -> None:
    entries = list(acct.audit or [])
    entries.append({"action": action, "at": utcnow().isoformat(), **detail})
    acct.audit = entries


def _gaudit(session: Session, acct: SimulationAccountModel, action: str, user_id: int, **detail: Any) -> None:
    """全局审计账：仿真控制与版本切换跨域可查询。"""
    from app.core import audit as audit_service

    audit_service.audit(session, "simulation", action, user_id,
                        {"account_id": acct.id, **detail})


def _load_account(session: Session, account_id: int, user_id: int) -> SimulationAccountModel:
    acct = session.get(SimulationAccountModel, account_id)
    if acct is None:
        raise ApiError("not_found", "资源不存在")
    check_ownership(acct.user_id, user_id)
    return acct


def _version_dict(v: AssetVersionModel) -> dict[str, Any]:
    return {
        "id": v.id,
        "asset_id": v.asset_id,
        "version_number": v.version_number,
        "name": v.name,
        "created_at": v.created_at.isoformat(),
    }


def _account_dict(session: Session, acct: SimulationAccountModel) -> dict[str, Any]:
    strategy = session.get(AssetModel, acct.strategy_id)
    version = session.get(AssetVersionModel, acct.version_id)
    return {
        "id": acct.id,
        "user_id": acct.user_id,
        "name": acct.name,
        "strategy_id": acct.strategy_id,
        "strategy_name": strategy.name if strategy else None,
        "version_id": acct.version_id,
        "version_number": version.version_number if version else None,
        "version_name": version.name if version else None,
        "run_id": acct.run_id,
        "market": acct.market,
        "init_cash": acct.init_cash,
        "status": acct.status,
        "error": acct.error,
        "audit": acct.audit or [],
        "created_at": acct.created_at.isoformat(),
        "updated_at": acct.updated_at.isoformat(),
    }


# ---------------------------------------------------------------------------
# 策略选择：只列出有已保存版本的、市场能力允许（非 ETF）的策略
# ---------------------------------------------------------------------------


@router.get("/strategy/versioned-page")
def strategy_versioned_page(
    offset: int = Query(0),
    limit: int = Query(20),
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    offset, limit = page_params(offset, limit)
    total = session.scalar(
        select(func.count(AssetModel.id)).where(
            AssetModel.kind == "strategy",
            AssetModel.user_id == user_id,
            AssetModel.reference_market != "etf",  # 市场能力校验：ETF 不入仿真
        )
    ) or 0
    assets = session.scalars(
        select(AssetModel)
        .where(
            AssetModel.kind == "strategy",
            AssetModel.user_id == user_id,
            AssetModel.reference_market != "etf",
        )
        .order_by(AssetModel.updated_at.desc())
        .offset(offset)
        .limit(limit)
    ).all()
    items: list[dict[str, Any]] = []
    for a in assets:
        versions = session.scalars(
            select(AssetVersionModel)
            .where(AssetVersionModel.asset_id == a.id)
            .order_by(AssetVersionModel.version_number.desc())
        ).all()
        if not versions:
            total -= 1
            continue  # 无已保存版本的策略不可选
        items.append(
            {
                "id": a.id,
                "name": a.name,
                "market": a.market,
                "reference_market": a.reference_market,
                "updated_at": a.updated_at.isoformat(),
                "versions": [_version_dict(v) for v in versions],
            }
        )
    total = max(total, 0)
    return ok(Page(items=items, total=total, offset=offset, limit=limit).as_dict())


# ---------------------------------------------------------------------------
# 账户 CRUD
# ---------------------------------------------------------------------------


@router.post("/simulation-accounts")
def create_account(
    body: dict,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    strategy_id = body.get("strategy_id")
    version_id = body.get("version_id")
    if not isinstance(strategy_id, int) or not isinstance(version_id, int):
        raise ApiError("invalid_param", "strategy_id/version_id 必填")
    try:
        init_cash = float(body.get("init_cash"))
    except (TypeError, ValueError):
        raise ApiError("invalid_param", "init_cash 必须为正数")
    if not init_cash > 0:
        raise ApiError("invalid_param", "init_cash 必须为正数")
    name = (body.get("name") or "").strip()
    a = session.get(AssetModel, strategy_id)
    if a is None or a.kind != "strategy":
        raise ApiError("not_found", "资源不存在")
    check_ownership(a.user_id, user_id)
    if a.reference_market == "etf":
        raise ApiError("invalid_param", "仿真盘暂不支持 ETF 策略")
    v = session.get(AssetVersionModel, version_id)
    if v is None or v.asset_id != a.id:
        raise ApiError("not_found", "版本不存在")
    acct = SimulationAccountModel(
        user_id=user_id,
        name=name,
        strategy_id=a.id,
        version_id=v.id,
        market=a.market,
        init_cash=init_cash,
        status="stopped",
        audit=[],
    )
    _audit(acct, "create", version_id=v.id, init_cash=init_cash)
    session.add(acct)
    session.commit()
    return ok(_account_dict(session, acct))


@router.get("/simulation-accounts")
def list_accounts(
    offset: int = Query(0),
    limit: int = Query(20),
    status: str | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    offset, limit = page_params(offset, limit)
    conds = [SimulationAccountModel.user_id == user_id]
    if status:
        conds.append(SimulationAccountModel.status == status)
    total = session.scalar(select(func.count(SimulationAccountModel.id)).where(*conds)) or 0
    rows = session.scalars(
        select(SimulationAccountModel)
        .where(*conds)
        .order_by(SimulationAccountModel.updated_at.desc())
        .offset(offset)
        .limit(limit)
    ).all()
    return ok(Page(items=[_account_dict(session, a) for a in rows], total=total,
                   offset=offset, limit=limit).as_dict())


@router.get("/simulation-accounts/{account_id}")
def get_account(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load_account(session, account_id, user_id)
    return ok(_account_dict(session, acct))


@router.patch("/simulation-accounts/{account_id}")
def patch_account(
    account_id: int,
    body: dict,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load_account(session, account_id, user_id)
    if "name" in body:
        acct.name = (body.get("name") or "").strip()
    if "version_id" in body:
        new_version_id = body["version_id"]
        if acct.status != "stopped":
            raise ApiError("conflict", "版本切换须在停止状态下进行")
        v = session.get(AssetVersionModel, new_version_id)
        if v is None:
            raise ApiError("not_found", "版本不存在")
        # 跨策略切换：version_id 可属于另一策略；须同用户、市场能力兼容（排除 ETF）
        new_strategy = session.get(AssetModel, v.asset_id)
        if new_strategy is None or new_strategy.kind != "strategy":
            raise ApiError("not_found", "版本不存在")
        check_ownership(new_strategy.user_id, user_id)
        if new_strategy.reference_market == "etf":
            raise ApiError("invalid_param", "仿真盘暂不支持 ETF 策略")
        if new_strategy.market != acct.market:
            raise ApiError("invalid_param", "新策略市场能力与账户当前市场不兼容")
        old_strategy_id = acct.strategy_id
        old_version_id = acct.version_id
        if new_version_id != old_version_id or new_strategy.id != old_strategy_id:
            acct.version_id = v.id
            acct.strategy_id = new_strategy.id
            # 切换后账户市场跟随新策略（同市场能力校验已通过）
            acct.market = new_strategy.market
            # 审计：旧策略/旧版本/新策略/新版本/时点
            _audit(acct, "version_switch", old_strategy_id=old_strategy_id,
                   old_version_id=old_version_id, new_strategy_id=new_strategy.id,
                   new_version_id=v.id)
            _gaudit(session, acct, "version_switch", user_id,
                    old_strategy_id=old_strategy_id, old_version_id=old_version_id,
                    new_strategy_id=new_strategy.id, new_version_id=v.id)
    session.commit()
    return ok(_account_dict(session, acct))


# ---------------------------------------------------------------------------
# 状态机控制
# ---------------------------------------------------------------------------


def _effective_status(acct: SimulationAccountModel) -> str:
    """绑定记录状态兜底交易侧不可用场景；控制接口以绑定状态推进。"""
    return acct.status


def _start(session: Session, acct: SimulationAccountModel) -> dict[str, Any]:
    if acct.status in ("running", "starting"):
        return _account_dict(session, acct)  # 幂等：返回现有操作状态，不建第二个运行器
    if acct.status not in _START_ALLOWED:
        raise ApiError("conflict", f"当前状态 {acct.status} 不允许启动")
    version = session.get(AssetVersionModel, acct.version_id)
    if version is None or version.asset_id != acct.strategy_id:
        raise ApiError("not_found", "版本不存在")
    acct.status = "starting"
    acct.error = None
    _audit(acct, "start")
    _gaudit(session, acct, "start", acct.user_id)
    session.commit()
    try:
        sim_runner.start(acct.id, acct.user_id, acct.market, version.code, acct.init_cash)
    except Exception as exc:
        acct = session.get(SimulationAccountModel, acct.id)
        acct.status = "failed"
        acct.error = str(exc)
        _audit(acct, "start_failed", error=str(exc))
        from app.services import notify as notify_service

        notify_service.notify_task_terminal(
            session, acct.user_id, "task", "仿真控制失败",
            f"仿真账户 {acct.id} 启动失败：{exc}",
        )
        session.commit()
    session.expire_all()  # 运行器（独立 session）已推进状态，丢弃本会话缓存
    return _account_dict(session, session.get(SimulationAccountModel, acct.id))


def _stop(session: Session, acct: SimulationAccountModel) -> dict[str, Any]:
    if acct.status in ("stopped",):
        return _account_dict(session, acct)  # 幂等安全
    if acct.status == "stopping":
        return _account_dict(session, acct)
    if acct.status not in _STOP_ALLOWED:
        raise ApiError("conflict", f"当前状态 {acct.status} 不允许停止")
    acct.status = "stopping"
    _audit(acct, "stop")
    _gaudit(session, acct, "stop", acct.user_id)
    session.commit()
    runner = sim_runner.get_runner(acct.id)
    if runner is not None:
        sim_runner.stop(runner)  # 先阻止新委托再等线程退出；持仓保留不平仓
    acct = session.get(SimulationAccountModel, acct.id)
    acct.status = "stopped"
    session.commit()
    return _account_dict(session, acct)


def _restart(session: Session, acct: SimulationAccountModel) -> dict[str, Any]:
    if acct.status in ("starting", "stopping"):
        raise ApiError("conflict", f"当前状态 {acct.status} 不允许重启")
    if acct.status not in _RESTART_ALLOWED:
        raise ApiError("conflict", f"当前状态 {acct.status} 不允许重启")
    _audit(acct, "restart")
    _gaudit(session, acct, "restart", acct.user_id)
    session.commit()
    if acct.status == "running":
        _stop(session, acct)
    return _start(session, acct)


@router.post("/simulation-accounts/{account_id}/start")
def start_account(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load_account(session, account_id, user_id)
    return ok(_start(session, acct))


@router.post("/simulation-accounts/{account_id}/stop")
def stop_account(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load_account(session, account_id, user_id)
    return ok(_stop(session, acct))


@router.post("/simulation-accounts/{account_id}/restart")
def restart_account(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load_account(session, account_id, user_id)
    return ok(_restart(session, acct))
