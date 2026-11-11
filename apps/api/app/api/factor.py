# 因子域路由
from fastapi import APIRouter, Depends

from ..core.auth import require_user
from ..core.errors import ApiError
from ..core.pagination import page_payload, parse_page
from ..services import assets, validator

router = APIRouter(prefix="/factor", tags=["factor"])


@router.get("/page")
def factor_page(market: str | None = None, q: str | None = None,
                offset: int = 0, limit: int = 20, user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items = assets.asset_page("factor", user["id"], market, None, q, offset, limit)
    return page_payload(items, offset, limit)


@router.post("")
def create_factor(body: dict, user: dict = Depends(require_user)):
    return assets.create_asset("factor", user["id"], body)


@router.post("/validate-code")
def validate_code(body: dict, user: dict = Depends(require_user)):
    code_type = body.get("code_type") or "formula"
    return validator.validate_factor_code(body.get("code") or "", code_type,
                                          body.get("market") or "stock", body.get("scope", "full"))


@router.get("/{factor_id}")
def get_factor(factor_id: str, user: dict = Depends(require_user)):
    row = assets.require_asset("factor", factor_id, user["id"])
    return assets.asset_detail("factor", row)


@router.patch("/{factor_id}")
def patch_factor(factor_id: str, body: dict, user: dict = Depends(require_user)):
    row = assets.require_asset("factor", factor_id, user["id"])
    return assets.patch_asset("factor", row, user["id"], body)


@router.delete("/{factor_id}")
def delete_factor(factor_id: str, confirm_name: str | None = None, user: dict = Depends(require_user)):
    row = assets.require_asset("factor", factor_id, user["id"])
    return assets.delete_asset("factor", row, user["id"], confirm_name)


@router.get("/{factor_id}/versions")
def list_versions(factor_id: str, user: dict = Depends(require_user)):
    return {"items": assets.list_versions("factor", factor_id, user["id"])}


@router.post("/{factor_id}/versions")
def create_version(factor_id: str, body: dict, user: dict = Depends(require_user)):
    return assets.create_version("factor", factor_id, user["id"], body)


@router.post("/{factor_id}/versions/{version_id}/restore")
def restore_version(factor_id: str, version_id: str, user: dict = Depends(require_user)):
    return assets.restore_version("factor", factor_id, version_id, user["id"])


@router.patch("/{factor_id}/versions/{version_id}")
def rename_version(factor_id: str, version_id: str, body: dict, user: dict = Depends(require_user)):
    return assets.rename_version("factor", factor_id, version_id, user["id"], body.get("name", ""))


@router.delete("/{factor_id}/versions/{version_id}")
def delete_version(factor_id: str, version_id: str, user: dict = Depends(require_user)):
    return assets.delete_version("factor", factor_id, version_id, user["id"])
