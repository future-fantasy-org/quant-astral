# 仿真盘路由（研究侧 CRUD+控制）+ 交易数据路由（/pandaApi/poc/trade 前缀）
from fastapi import APIRouter, Depends, Response

from ..core.auth import require_user
from ..core.pagination import page_payload, parse_page
from ..services import simulation as sim

router = APIRouter(tags=["simulation"])


@router.get("/strategy/versioned-page")
def versioned_page(market: str | None = None, offset: int = 0, limit: int = 20,
                   user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    return page_payload(sim.versioned_page(user["id"], market, offset, limit), offset, limit)


@router.post("/simulation-accounts", status_code=201)
def create_account(body: dict, user: dict = Depends(require_user)):
    return sim.create_account(user["id"], body)


@router.get("/simulation-accounts")
def list_accounts(offset: int = 0, limit: int = 20, user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    return page_payload(sim.list_accounts(user["id"], offset, limit), offset, limit)


@router.get("/simulation-accounts/{account_id}")
def account_detail(account_id: str, user: dict = Depends(require_user)):
    return sim.account_detail(account_id, user["id"])


@router.patch("/simulation-accounts/{account_id}")
def patch_account(account_id: str, body: dict, user: dict = Depends(require_user)):
    return sim.patch_account(account_id, user["id"], body)


@router.delete("/simulation-accounts/{account_id}")
def delete_account(account_id: str, confirm_name: str | None = None, user: dict = Depends(require_user)):
    return sim.delete_account(account_id, user["id"], confirm_name)


@router.post("/simulation-accounts/{account_id}/start")
def start(account_id: str, user: dict = Depends(require_user)):
    return sim.control(account_id, user["id"], "start")


@router.post("/simulation-accounts/{account_id}/stop")
def stop(account_id: str, user: dict = Depends(require_user)):
    return sim.control(account_id, user["id"], "stop")


@router.post("/simulation-accounts/{account_id}/restart")
def restart(account_id: str, user: dict = Depends(require_user)):
    return sim.control(account_id, user["id"], "restart")


# ---------- 交易数据（前缀 /pandaApi/poc/trade） ----------

trade = APIRouter(prefix="/poc/trade/simulation-accounts", tags=["trade"])


@trade.get("/{account_id}/funds")
def funds(account_id: str, user: dict = Depends(require_user)):
    return sim.funds(account_id, user["id"])


@trade.get("/{account_id}/positions")
def positions(account_id: str, user: dict = Depends(require_user)):
    return {"items": sim.positions(account_id, user["id"])}


@trade.get("/{account_id}/orders")
def orders(account_id: str, scope: str | None = None, skip: int = 0, count: int = 50,
           user: dict = Depends(require_user)):
    return sim.orders(account_id, user["id"], scope, skip, count)


@trade.get("/{account_id}/trades")
def trades(account_id: str, scope: str | None = None, skip: int = 0, count: int = 50,
           user: dict = Depends(require_user)):
    return sim.trades(account_id, user["id"], scope, skip, count)


@trade.get("/{account_id}/curves/minute")
def curves_minute(account_id: str, user: dict = Depends(require_user)):
    return {"bars": sim.minute_curve(account_id, user["id"])}


@trade.get("/{account_id}/logs")
def logs(account_id: str, level: str | None = None, count: int = 100,
         user: dict = Depends(require_user)):
    return {"items": sim.logs(account_id, user["id"], level, count)}


@trade.get("/{account_id}/source")
def source(account_id: str, user: dict = Depends(require_user)):
    return sim.source(account_id, user["id"])


@trade.get("/{account_id}/performance")
def performance(account_id: str, range: str = "all", user: dict = Depends(require_user)):
    return sim.performance(account_id, user["id"], range)


@trade.get("/{account_id}/daily-report.xlsx")
def daily_report(account_id: str, user: dict = Depends(require_user)):
    content = sim.daily_report_xlsx(account_id, user["id"])
    return Response(content=content,
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{account_id}-daily.xlsx"'})


@trade.get("/{account_id}/logs/download")
def logs_download(account_id: str, start: str | None = None, end: str | None = None,
                  user: dict = Depends(require_user)):
    content = sim.logs_download(account_id, user["id"], start, end)
    return Response(content=content, media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{account_id}-logs.csv"'})
