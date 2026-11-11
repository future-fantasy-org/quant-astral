# 全局路由：systemMessage 通知（独立前缀 /pandaApi/systemMessage）+ myWallet 钱包
from fastapi import APIRouter, Depends

from ..core.auth import require_user
from ..core.errors import ApiError
from ..core.pagination import parse_page
from ..services import notify, wallet

system = APIRouter(prefix="/systemMessage", tags=["system"])


@system.get("/summary")
def summary(user: dict = Depends(require_user)):
    return notify.summary(user["id"])


@system.get("/getMessages")
def get_messages(pageNo: int = 1, pageSize: int = 20, user: dict = Depends(require_user)):
    if pageNo < 1 or pageSize < 1:
        raise ApiError(40001, "分页参数必须为正数")
    return notify.get_messages(user["id"], pageNo, pageSize)


@system.post("/markRead")
def mark_read(body: dict, user: dict = Depends(require_user)):
    ids = body.get("ids")
    return notify.mark_read(user["id"], ids if isinstance(ids, list) else None,
                            mark_all=(ids is None or ids == "all"))


wallet_router = APIRouter(prefix="/userWallet", tags=["wallet"])


@wallet_router.get("/myWallet")
def my_wallet(user: dict = Depends(require_user)):
    return wallet.get_wallet(user["id"])
