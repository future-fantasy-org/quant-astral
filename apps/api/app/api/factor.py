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


@router.post("/{factor_id}/ai-optimize", status_code=202)
def ai_optimize(factor_id: str, body: dict, user: dict = Depends(require_user)):
    """因子 AI 优化：优化后自动提交新的因子分析（产品 §5.2）。"""
    from ..services import agent_tasks
    row = assets.require_asset("factor", factor_id, user["id"])
    return agent_tasks.start_task_run(
        user["id"], f"AI 优化——{row['name']}",
        f"优化因子「{row['name']}」并重新分析",
        "ai_optimize_factor", {"factor_id": factor_id, "context": body or {}},
        asset_type="factor", asset_id=factor_id)


@router.post("/{factor_id}/to-strategy", status_code=202)
def to_strategy(factor_id: str, body: dict, user: dict = Depends(require_user)):
    """因子转策略（产品 §5.3）：按选股/期货配置生成策略草稿，校验通过后入库，不自动回测。"""
    from ..services import agent_tasks
    row = assets.require_asset("factor", factor_id, user["id"])
    if not (row["code"] or "").strip():
        raise ApiError(40902, "因子尚无代码，无法转策略")
    return agent_tasks.start_task_run(
        user["id"], f"因子转策略——{row['name']}",
        f"将因子「{row['name']}」转为策略",
        "to_strategy", {"factor_id": factor_id, "config": body or {}},
        asset_type="factor", asset_id=factor_id)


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
