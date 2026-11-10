"""资产域路由：策略/因子 CRUD、代码校验、版本管理（Page 信封 + 归属校验）。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.auth import check_ownership, require_user
from app.core.envelope import ApiError, Page, ok, page_params
from app.db import get_session
from app.models import AssetModel, AssetVersionModel
from app.services.validator import validate_factor_code, validate_strategy_code

router = APIRouter()


def _asset_dict(a: AssetModel) -> dict[str, Any]:
    return {
        "id": a.id,
        "kind": a.kind,
        "user_id": a.user_id,
        "name": a.name,
        "description": a.description,
        "market": a.market,
        "reference_market": a.reference_market,
        "code": a.code,
        "code_type": a.code_type,
        "parameters": a.parameters or {"backtest": {}, "strategy": {}},
        "revision": a.revision,
        "created_at": a.created_at.isoformat(),
        "updated_at": a.updated_at.isoformat(),
    }


def _version_dict(v: AssetVersionModel) -> dict[str, Any]:
    return {
        "id": v.id,
        "asset_id": v.asset_id,
        "version_number": v.version_number,
        "name": v.name,
        "run_id": v.run_id,
        "code": v.code,
        "code_type": v.code_type,
        "parameters": v.parameters or {},
        "created_at": v.created_at.isoformat(),
    }


def _load_asset(session: Session, kind: str, asset_id: int, user_id: int) -> AssetModel:
    a = session.get(AssetModel, asset_id)
    if a is None or a.kind != kind:
        raise ApiError("not_found", "资源不存在")
    check_ownership(a.user_id, user_id)
    return a


def _load_version(session: Session, asset: AssetModel, version_id: int) -> AssetVersionModel:
    v = session.get(AssetVersionModel, version_id)
    if v is None or v.asset_id != asset.id:
        raise ApiError("not_found", "版本不存在")
    return v


def _create_asset(session: Session, kind: str, user_id: int, body: dict[str, Any]) -> AssetModel:
    name = (body.get("name") or "").strip()
    if not name:
        raise ApiError("invalid_param", "name 必填")
    market = body.get("market") or "stock"
    if market not in ("stock", "futures"):
        raise ApiError("invalid_param", "market 必须为 stock/futures")
    reference_market = body.get("reference_market")
    if reference_market is not None and reference_market not in ("stock", "etf", "futures"):
        raise ApiError("invalid_param", "reference_market 必须为 stock/etf/futures")
    code_type = body.get("code_type")
    if kind == "factor" and code_type not in ("formula", "python"):
        code_type = "formula"
    a = AssetModel(
        kind=kind,
        user_id=user_id,
        name=name,
        description=body.get("description") or "",
        market=market,
        reference_market=reference_market,
        code=body.get("code") or "",
        code_type=code_type,
        parameters={"backtest": {}, "strategy": {}},
        revision=1,
    )
    session.add(a)
    session.commit()
    return a


def _patch_asset(
    session: Session, kind: str, asset_id: int, user_id: int, body: dict[str, Any]
) -> AssetModel:
    a = _load_asset(session, kind, asset_id, user_id)
    revision = body.get("revision")
    if revision is not None and revision != a.revision:
        raise ApiError("conflict", f"修订号过期：当前 revision={a.revision}，请刷新后重试")
    for field in ("name", "description", "code", "code_type"):
        if field in body and body[field] is not None:
            setattr(a, field, body[field])
    if "parameters" in body and body["parameters"] is not None:
        params = dict(a.parameters or {})
        for key, value in (body["parameters"] or {}).items():
            params[key] = value
        a.parameters = params
    a.revision += 1
    session.commit()
    return a


def _page_assets(
    session: Session, kind: str, user_id: int, offset: int, limit: int,
    market: str | None, reference_market: str | None, q: str | None,
) -> dict[str, Any]:
    offset, limit = page_params(offset, limit)
    stmt = select(AssetModel).where(AssetModel.kind == kind, AssetModel.user_id == user_id)
    if market:
        stmt = stmt.where(AssetModel.market == market)
    if reference_market:
        stmt = stmt.where(AssetModel.reference_market == reference_market)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(AssetModel.name.like(like), AssetModel.code.like(like)))
    total = len(session.scalars(stmt).all())
    items = (
        session.scalars(
            stmt.order_by(AssetModel.updated_at.desc()).offset(offset).limit(limit)
        ).all()
    )
    return Page(items=[_asset_dict(a) for a in items], total=total, offset=offset, limit=limit).as_dict()


def _create_version(session: Session, kind: str, asset_id: int, user_id: int, body: dict[str, Any]) -> AssetVersionModel:
    a = _load_asset(session, kind, asset_id, user_id)
    last = session.scalar(
        select(AssetVersionModel.version_number)
        .where(AssetVersionModel.asset_id == a.id)
        .order_by(AssetVersionModel.version_number.desc())
        .limit(1)
    )
    v = AssetVersionModel(
        asset_id=a.id,
        user_id=user_id,
        version_number=(last or 0) + 1,
        name=body.get("name") or f"v{(last or 0) + 1}",
        run_id=body.get("run_id"),
        code=a.code,
        code_type=a.code_type,
        parameters=a.parameters or {},
    )
    session.add(v)
    session.commit()
    return v


def _list_versions(session: Session, kind: str, asset_id: int, user_id: int, offset: int, limit: int) -> dict:
    offset, limit = page_params(offset, limit)
    a = _load_asset(session, kind, asset_id, user_id)
    stmt = select(AssetVersionModel).where(AssetVersionModel.asset_id == a.id)
    total = len(session.scalars(stmt).all())
    items = session.scalars(
        stmt.order_by(AssetVersionModel.version_number.desc()).offset(offset).limit(limit)
    ).all()
    return Page(items=[_version_dict(v) for v in items], total=total, offset=offset, limit=limit).as_dict()


def _restore_version(session: Session, kind: str, asset_id: int, version_id: int, user_id: int) -> dict:
    from app.core import audit as audit_service

    a = _load_asset(session, kind, asset_id, user_id)
    v = _load_version(session, a, version_id)
    a.code = v.code
    a.code_type = v.code_type
    a.parameters = v.parameters or {}
    a.revision += 1
    audit_service.audit(session, "asset_version", "restore", user_id,
                        {"asset_id": a.id, "kind": kind, "version_id": v.id,
                         "version_number": v.version_number})
    session.commit()
    return _asset_dict(a)


def _patch_version(session: Session, kind: str, asset_id: int, version_id: int, user_id: int, body: dict) -> dict:
    a = _load_asset(session, kind, asset_id, user_id)
    v = _load_version(session, a, version_id)
    if "name" in body and body["name"]:
        v.name = body["name"]
    session.commit()
    return _version_dict(v)


def _delete_version(session: Session, kind: str, asset_id: int, version_id: int, user_id: int) -> None:
    a = _load_asset(session, kind, asset_id, user_id)
    v = _load_version(session, a, version_id)
    session.delete(v)
    session.commit()


# ---------- 策略 ----------


@router.post("/strategy")
def create_strategy(
    body: dict, user_id: int = Depends(require_user), session: Session = Depends(get_session)
):
    return ok(_asset_dict(_create_asset(session, "strategy", user_id, body)))


@router.get("/strategy/page")
def strategy_page(
    offset: int = 0,
    limit: int = 20,
    market: str | None = None,
    reference_market: str | None = None,
    q: str | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_page_assets(session, "strategy", user_id, offset, limit, market, reference_market, q))


@router.post("/strategy/validate-code")
def strategy_validate_code(body: dict, user_id: int = Depends(require_user)):
    code = body.get("code") or ""
    if "market" not in body:
        raise ApiError("invalid_param", "market 必填")
    return ok(
        validate_strategy_code(
            code, body.get("market"), body.get("reference_market"), body.get("scope") or "backtest"
        )
    )


@router.get("/strategy/{asset_id}")
def get_strategy(
    asset_id: int, user_id: int = Depends(require_user), session: Session = Depends(get_session)
):
    return ok(_asset_dict(_load_asset(session, "strategy", asset_id, user_id)))


@router.patch("/strategy/{asset_id}")
def patch_strategy(
    asset_id: int,
    body: dict,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_asset_dict(_patch_asset(session, "strategy", asset_id, user_id, body)))


@router.post("/strategy/{asset_id}/versions")
def create_strategy_version(
    asset_id: int,
    body: dict | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_version_dict(_create_version(session, "strategy", asset_id, user_id, body or {})))


@router.get("/strategy/{asset_id}/versions")
def strategy_versions(
    asset_id: int,
    offset: int = 0,
    limit: int = 20,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_list_versions(session, "strategy", asset_id, user_id, offset, limit))


@router.patch("/strategy/{asset_id}/versions/{version_id}")
def patch_strategy_version(
    asset_id: int,
    version_id: int,
    body: dict,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_patch_version(session, "strategy", asset_id, version_id, user_id, body))


@router.delete("/strategy/{asset_id}/versions/{version_id}")
def delete_strategy_version(
    asset_id: int,
    version_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    _delete_version(session, "strategy", asset_id, version_id, user_id)
    return ok({"deleted": True})


@router.post("/strategy/{asset_id}/versions/{version_id}/restore")
def restore_strategy_version(
    asset_id: int,
    version_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_restore_version(session, "strategy", asset_id, version_id, user_id))


# ---------- 因子 ----------


@router.post("/factor")
def create_factor(
    body: dict, user_id: int = Depends(require_user), session: Session = Depends(get_session)
):
    return ok(_asset_dict(_create_asset(session, "factor", user_id, body)))


@router.get("/factor/page")
def factor_page(
    offset: int = 0,
    limit: int = 20,
    market: str | None = None,
    q: str | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_page_assets(session, "factor", user_id, offset, limit, market, None, q))


@router.post("/factor/validate-code")
def factor_validate_code(body: dict, user_id: int = Depends(require_user)):
    code = body.get("code") or ""
    code_type = body.get("code_type") or "formula"
    return ok(
        validate_factor_code(code, code_type, body.get("market") or "stock", body.get("scope") or "analysis")
    )


@router.get("/factor/{asset_id}")
def get_factor(
    asset_id: int, user_id: int = Depends(require_user), session: Session = Depends(get_session)
):
    return ok(_asset_dict(_load_asset(session, "factor", asset_id, user_id)))


@router.patch("/factor/{asset_id}")
def patch_factor(
    asset_id: int,
    body: dict,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_asset_dict(_patch_asset(session, "factor", asset_id, user_id, body)))


@router.post("/factor/{asset_id}/versions")
def create_factor_version(
    asset_id: int,
    body: dict | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_version_dict(_create_version(session, "factor", asset_id, user_id, body or {})))


@router.get("/factor/{asset_id}/versions")
def factor_versions(
    asset_id: int,
    offset: int = 0,
    limit: int = 20,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_list_versions(session, "factor", asset_id, user_id, offset, limit))


@router.patch("/factor/{asset_id}/versions/{version_id}")
def patch_factor_version(
    asset_id: int,
    version_id: int,
    body: dict,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_patch_version(session, "factor", asset_id, version_id, user_id, body))


@router.delete("/factor/{asset_id}/versions/{version_id}")
def delete_factor_version(
    asset_id: int,
    version_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    _delete_version(session, "factor", asset_id, version_id, user_id)
    return ok({"deleted": True})


@router.post("/factor/{asset_id}/versions/{version_id}/restore")
def restore_factor_version(
    asset_id: int,
    version_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    return ok(_restore_version(session, "factor", asset_id, version_id, user_id))
