# 策略域路由
import json

from fastapi import APIRouter, Depends

from ..core.auth import require_user
from ..core.errors import ApiError
from ..core.pagination import page_payload, parse_page
from ..models.db import db
from ..services import assets, validator

router = APIRouter(prefix="/strategy", tags=["strategy"])


@router.get("/page")
def strategy_page(market: str | None = None, reference_market: str | None = None, q: str | None = None,
                  offset: int = 0, limit: int = 20, sort_by: str = "updated_at", sort_order: str = "desc",
                  user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items = assets.asset_page("strategy", user["id"], market, reference_market, q, offset, limit)
    return page_payload(items, offset, limit)


@router.post("")
def create_strategy(body: dict, user: dict = Depends(require_user)):
    return assets.create_asset("strategy", user["id"], body)


@router.get("/validate-code")
def validate_code_get():
    raise ApiError(40001, "请使用 POST 提交校验请求")


@router.post("/validate-code")
def validate_code(body: dict, user: dict = Depends(require_user)):
    return validator.validate_strategy_code(body.get("code") or "", body.get("market") or "stock",
                                            body.get("reference_market"), body.get("scope", "full"))


@router.get("/{strategy_id}")
def get_strategy(strategy_id: str, user: dict = Depends(require_user)):
    row = assets.require_asset("strategy", strategy_id, user["id"])
    return assets.asset_detail("strategy", row)


@router.patch("/{strategy_id}")
def patch_strategy(strategy_id: str, body: dict, user: dict = Depends(require_user)):
    row = assets.require_asset("strategy", strategy_id, user["id"])
    return assets.patch_asset("strategy", row, user["id"], body)


@router.delete("/{strategy_id}")
def delete_strategy(strategy_id: str, confirm_name: str | None = None, user: dict = Depends(require_user)):
    row = assets.require_asset("strategy", strategy_id, user["id"])
    return assets.delete_asset("strategy", row, user["id"], confirm_name)


# ---------- 版本族 ----------

@router.get("/{strategy_id}/versions")
def list_versions(strategy_id: str, user: dict = Depends(require_user)):
    return {"items": assets.list_versions("strategy", strategy_id, user["id"])}


@router.post("/{strategy_id}/versions")
def create_version(strategy_id: str, body: dict, user: dict = Depends(require_user)):
    return assets.create_version("strategy", strategy_id, user["id"], body)


@router.post("/{strategy_id}/versions/{version_id}/restore")
def restore_version(strategy_id: str, version_id: str, user: dict = Depends(require_user)):
    return assets.restore_version("strategy", strategy_id, version_id, user["id"])


@router.patch("/{strategy_id}/versions/{version_id}")
def rename_version(strategy_id: str, version_id: str, body: dict, user: dict = Depends(require_user)):
    return assets.rename_version("strategy", strategy_id, version_id, user["id"], body.get("name", ""))


@router.delete("/{strategy_id}/versions/{version_id}")
def delete_version(strategy_id: str, version_id: str, user: dict = Depends(require_user)):
    return assets.delete_version("strategy", strategy_id, version_id, user["id"])
