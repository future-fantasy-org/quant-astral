"""交易数据接口（/pandaApi/poc/trade/simulation-accounts/{id}）：funds/positions/orders/
trades/curves/performance/logs/日报/源码。响应走统一信封，字段按设计文档驼峰。"""
from __future__ import annotations

import datetime as _dt
from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.auth import check_ownership, require_user
from app.core.envelope import ApiError, ok, page_params
from app.db import get_session
from app.engine.metrics import compute_metrics
from app.models import (
    AssetModel,
    AssetVersionModel,
    SimDailySettlementModel,
    SimEquityPointModel,
    SimLogModel,
    SimOrderModel,
    SimPositionModel,
    SimTradeModel,
    SimulationAccountModel,
)
from app.services import sim_runner
from app.services.xlsx_report import XLSX_MIME, build_xlsx

router = APIRouter()


def _load(session: Session, account_id: int, user_id: int) -> SimulationAccountModel:
    acct = session.get(SimulationAccountModel, account_id)
    if acct is None:
        raise ApiError("not_found", "资源不存在")
    check_ownership(acct.user_id, user_id)
    return acct


def _trade_status(session: Session, acct: SimulationAccountModel) -> tuple[str, str | None]:
    """运行状态取交易侧运行器：不可用 → unknown + errorMessage，不用绑定记录推测。"""
    if sim_runner.fault_mode:
        return "unknown", "交易侧暂不可用，无法获取运行器状态"
    runner = sim_runner.get_runner(acct.id)
    if runner is not None:
        if runner.crashed:
            return "unknown", f"运行器异常：{runner.error or '未知错误'}"
        return acct.status, acct.error
    # 无运行器：仅非运行态可信；running 绑定无运行器 → 未知
    if acct.status == "running":
        return "unknown", "交易侧暂不可用：运行器不在线"
    return acct.status, acct.error


def _account_info(session: Session, acct: SimulationAccountModel) -> dict[str, Any]:
    status, err = _trade_status(session, acct)
    strategy = session.get(AssetModel, acct.strategy_id)
    version = session.get(AssetVersionModel, acct.version_id)
    return {
        "simulationAccountId": acct.id,
        "market": acct.market,
        "accountName": acct.name,
        "strategyName": strategy.name if strategy else None,
        "strategyInfo": {
            "strategyId": acct.strategy_id,
            "versionId": acct.version_id,
            "versionNumber": version.version_number if version else None,
        },
        "status": status,
        "errorMessage": err,
        "initCash": acct.init_cash,
        "createdAt": acct.created_at.isoformat(),
        "updatedAt": acct.updated_at.isoformat(),
    }


def _positions_memory(session: Session, acct: SimulationAccountModel) -> list[SimPositionModel]:
    return session.scalars(
        select(SimPositionModel).where(
            SimPositionModel.account_id == acct.id, SimPositionModel.user_id == acct.user_id,
            SimPositionModel.volume > 0)
    ).all()


# ---------------------------------------------------------------------------
# funds
# ---------------------------------------------------------------------------


def _funds_stock(session: Session, acct: SimulationAccountModel) -> dict[str, Any]:
    pos = _positions_memory(session, acct)
    market_value = sum(p.volume * p.last_price for p in pos)
    t1_sellable = sum(p.yd_position * p.last_price for p in pos)
    settlements = session.scalars(
        select(SimDailySettlementModel)
        .where(SimDailySettlementModel.account_id == acct.id)
        .order_by(SimDailySettlementModel.trade_date)
    ).all()
    equity = settlements[-1].equity if settlements else float(acct.init_cash)
    total_commission = round(sum(s.commission for s in settlements), 2)
    unrealized = 0.0
    for p in pos:
        unrealized += (p.last_price - p.cost_price) * p.volume
    total_profit = round(equity - float(acct.init_cash) + total_commission, 2)
    return {
        "availableFunds": round(equity - market_value, 2),
        "frozenCapital": 0.0,
        "marketValue": round(market_value, 2),
        "totalProfit": total_profit,
        "totalCommission": total_commission,
        "netValue": round(equity / float(acct.init_cash), 6),
        "t1SellableMarketValue": round(t1_sellable, 2),
        "equity": round(equity, 2),
    }


def _funds_futures(session: Session, acct: SimulationAccountModel) -> dict[str, Any]:
    pos = _positions_memory(session, acct)
    long_mv = sum(p.volume * p.last_price * p.multiplier for p in pos if p.side == "long")
    short_mv = sum(p.volume * p.last_price * p.multiplier for p in pos if p.side == "short")
    margin = sum(p.volume * p.last_price * p.multiplier * p.margin_rate for p in pos)
    settlements = session.scalars(
        select(SimDailySettlementModel)
        .where(SimDailySettlementModel.account_id == acct.id)
        .order_by(SimDailySettlementModel.trade_date)
    ).all()
    equity = settlements[-1].equity if settlements else float(acct.init_cash)
    holding_pnl = 0.0
    for p in pos:
        sign = 1.0 if p.side == "long" else -1.0
        holding_pnl += sign * (p.last_price - p.cost_price) * p.volume * p.multiplier
    return {
        "availableFunds": round(equity - margin, 2),
        "margin": round(margin, 2),
        "marginRatio": round(margin / equity, 6) if equity else None,
        "contractLeverage": round((long_mv + short_mv) / equity, 4) if equity else None,
        "longMarketValue": round(long_mv, 2),
        "shortMarketValue": round(short_mv, 2),
        "netExposureRatio": round((long_mv - short_mv) / equity, 6) if equity else None,
        "holdingPnl": round(holding_pnl, 2),
        "equity": round(equity, 2),
    }


@router.get("/simulation-accounts/{account_id}/funds")
def get_funds(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    data = _funds_futures(session, acct) if acct.market == "futures" else _funds_stock(session, acct)
    return ok(data)


# ---------------------------------------------------------------------------
# positions / orders / trades
# ---------------------------------------------------------------------------


@router.get("/simulation-accounts/{account_id}/positions")
def get_positions(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    items = []
    for p in _positions_memory(session, acct):
        if acct.market == "futures":
            sign = 1.0 if p.side == "long" else -1.0
            items.append({
                "symbol": p.symbol,
                "direction": p.side,
                "offset": "open",
                "volume": p.volume,
                "sellable": p.volume,  # 期货 T+0：全部可平
                "closeable": p.volume,
                "tdPosition": p.td_position,
                "ydPosition": p.yd_position,
                "frozenPosition": p.frozen_position,
                "costPrice": p.cost_price,
                "lastPrice": p.last_price,
                "marketValue": round(p.volume * p.last_price * p.multiplier, 2),
                "floatPnl": round(sign * (p.last_price - p.cost_price) * p.volume * p.multiplier, 2),
                "margin": round(p.volume * p.last_price * p.multiplier * p.margin_rate, 2),
                "multiplier": p.multiplier,
                "marginRate": p.margin_rate,
            })
        else:
            items.append({
                "symbol": p.symbol,
                "volume": p.volume,
                "sellable": p.yd_position,  # 股票 T+1：可卖=昨仓
                "tdPosition": p.td_position,
                "ydPosition": p.yd_position,
                "frozenPosition": p.frozen_position,
                "costPrice": p.cost_price,
                "lastPrice": p.last_price,
                "marketValue": round(p.volume * p.last_price, 2),
                "floatPnl": round((p.last_price - p.cost_price) * p.volume, 2),
            })
    return ok({"items": items, "total": len(items)})


@router.get("/simulation-accounts/{account_id}/orders")
def get_orders(
    account_id: int,
    scope: str | None = None,
    skip: int = Query(0, ge=0),
    count: int = Query(20, ge=1, le=100),
    symbol: str | None = None,
    status: str | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    _ = scope
    conds = [SimOrderModel.account_id == acct.id, SimOrderModel.user_id == acct.user_id]
    if symbol:
        conds.append(SimOrderModel.symbol == symbol)
    if status:
        conds.append(SimOrderModel.status == status)
    total = session.scalar(select(func.count(SimOrderModel.id)).where(*conds)) or 0
    rows = session.scalars(
        select(SimOrderModel).where(*conds).order_by(SimOrderModel.id.desc())
        .offset(skip).limit(count)
    ).all()
    items = [{
        "orderId": o.id,
        "symbol": o.symbol,
        "direction": o.direction,
        "offset": o.offset,
        "quantity": o.quantity,
        "filledQuantity": o.filled_quantity,
        "status": o.status,
        "price": o.price,
        "dateTime": o.created_at.isoformat(),
        "reason": o.reason,
    } for o in rows]
    return ok({"items": items, "total": total, "skip": skip, "count": count})


@router.get("/simulation-accounts/{account_id}/trades")
def get_trades(
    account_id: int,
    scope: str | None = None,
    skip: int = Query(0, ge=0),
    count: int = Query(20, ge=1, le=100),
    symbol: str | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    _ = scope
    from sqlalchemy import func

    conds = [SimTradeModel.account_id == acct.id, SimTradeModel.user_id == acct.user_id]
    if symbol:
        conds.append(SimTradeModel.symbol == symbol)
    total = session.scalar(select(func.count(SimTradeModel.id)).where(*conds)) or 0
    rows = session.scalars(
        select(SimTradeModel).where(*conds).order_by(SimTradeModel.id.desc())
        .offset(skip).limit(count)
    ).all()
    items = [{
        "tradeId": t.id,
        "orderId": t.order_id,
        "symbol": t.symbol,
        "direction": t.direction,
        "offset": t.offset,
        "price": t.price,
        "quantity": t.quantity,
        "amount": t.amount,
        "fee": t.fee,
        "closePnl": t.close_pnl,
        "dateTime": t.ts.isoformat(),
        "tradeDay": t.trade_day,
    } for t in rows]
    return ok({"items": items, "total": total, "skip": skip, "count": count})


# ---------------------------------------------------------------------------
# curves / performance
# ---------------------------------------------------------------------------


@router.get("/simulation-accounts/{account_id}/curves/minute")
def get_minute_curve(
    account_id: int,
    day: str | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    conds = [
        SimEquityPointModel.account_id == acct.id,
        SimEquityPointModel.user_id == acct.user_id,
        SimEquityPointModel.granularity == "minute",
    ]
    if day:
        conds.append(SimEquityPointModel.trade_day == day)
    else:
        latest = session.scalar(
            select(SimEquityPointModel.trade_day)
            .where(*conds)
            .order_by(SimEquityPointModel.trade_day.desc())
            .limit(1)
        )
        if latest is None:
            conds.append(SimEquityPointModel.trade_day == "")
        else:
            conds.append(SimEquityPointModel.trade_day == latest)
    rows = session.scalars(
        select(SimEquityPointModel).where(*conds).order_by(SimEquityPointModel.point_time)
    ).all()
    items = [{
        "time": p.point_time,
        "tradeDay": p.trade_day,
        "equity": p.equity,
        "pnl": p.pnl,
    } for p in rows]
    return ok({"items": items, "tradeDay": items[-1]["tradeDay"] if items else None})


_RANGE_DAYS = {"today": 1, "month": 21, "year": 244}


@router.get("/simulation-accounts/{account_id}/performance")
def get_performance(
    account_id: int,
    range: str = Query("inception", pattern="^(today|month|year|inception)$"),
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    settlements = session.scalars(
        select(SimDailySettlementModel)
        .where(SimDailySettlementModel.account_id == acct.id,
               SimDailySettlementModel.user_id == acct.user_id)
        .order_by(SimDailySettlementModel.trade_date)
    ).all()
    full_curve = [{"ts": s.trade_date, "equity": s.equity} for s in settlements]
    # 长期指标固定 inception 口径（区间切换不影响）
    metrics = compute_metrics(full_curve, [], len(full_curve))
    insufficiency: list[str] = []
    if len(full_curve) < 2:
        insufficiency.append("结算样本不足，收益风险指标不可得")
    if not any(s.commission for s in settlements):
        insufficiency.append("暂无交易，执行质量指标不可得")
    # 区间过滤曲线
    if range == "today":
        curve = full_curve[-1:]
    elif range in _RANGE_DAYS and full_curve:
        curve = full_curve[-_RANGE_DAYS[range]:]
    else:
        curve = full_curve
    # 月度收益
    monthly: dict[str, float] = {}
    prev = float(acct.init_cash)
    for s in settlements:
        month = s.trade_date[:6]
        monthly[month] = round(s.equity / prev - 1.0, 6) if prev else None
        prev = s.equity
    # 标的归因
    attribution: dict[str, dict[str, float]] = {}
    trades = session.scalars(
        select(SimTradeModel).where(SimTradeModel.account_id == acct.id,
                                    SimTradeModel.user_id == acct.user_id)
    ).all()
    for t in trades:
        a = attribution.setdefault(t.symbol, {"realized": 0.0, "unrealized": 0.0, "fee": 0.0,
                                              "net": 0.0, "tradeCount": 0})
        a["realized"] += t.close_pnl
        a["fee"] += t.fee
        a["tradeCount"] += 1
    for p in _positions_memory(session, acct):
        sign = 1.0 if p.side == "long" else -1.0
        a = attribution.setdefault(p.symbol, {"realized": 0.0, "unrealized": 0.0, "fee": 0.0,
                                              "net": 0.0, "tradeCount": 0})
        if acct.market == "futures":
            a["unrealized"] += sign * (p.last_price - p.cost_price) * p.volume * p.multiplier
        else:
            a["unrealized"] += (p.last_price - p.cost_price) * p.volume
    for a in attribution.values():
        a["net"] = round(a["realized"] + a["unrealized"] - a["fee"], 2)
        a["realized"] = round(a["realized"], 2)
        a["unrealized"] = round(a["unrealized"], 2)
        a["fee"] = round(a["fee"], 2)
    attribution_items = [{"symbol": sym, **vals} for sym, vals in attribution.items()]

    data = {
        "range": range,
        "totalReturn": metrics.get("total_return"),
        "annualReturn": metrics.get("annual_return"),
        "maxDrawdown": metrics.get("max_drawdown"),
        "maxDrawdownRate": metrics.get("max_drawdown_rate"),
        "sharpe": metrics.get("sharpe"),
        "sortino": metrics.get("sortino"),
        "calmar": metrics.get("calmar"),
        "finalEquity": metrics.get("final_equity"),
        "netValue": round((metrics.get("final_equity") or float(acct.init_cash)) / float(acct.init_cash), 6),
        "insufficiency": insufficiency,
        "curve": [{"ts": p["ts"], "equity": p["equity"]} for p in curve],
        "monthly": [{"month": m, "return": r} for m, r in sorted(monthly.items())],
        "attribution": attribution_items,
    }
    return ok(data)


# ---------------------------------------------------------------------------
# logs / daily report / source code
# ---------------------------------------------------------------------------


@router.get("/simulation-accounts/{account_id}/logs")
def get_logs(
    account_id: int,
    level: str | None = None,
    q: str | None = None,
    date: str | None = None,
    skip: int = Query(0, ge=0),
    count: int = Query(50, ge=1, le=200),
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    conds = [SimLogModel.account_id == acct.id, SimLogModel.user_id == acct.user_id]
    if level:
        conds.append(SimLogModel.level == level)
    if q:
        conds.append(SimLogModel.text.contains(q))
    if date:
        day_start = _dt.datetime.strptime(date, "%Y%m%d")
        day_end = day_start + _dt.timedelta(days=1)
        conds.append(SimLogModel.ts >= day_start)
        conds.append(SimLogModel.ts < day_end)
    rows = session.scalars(
        select(SimLogModel).where(*conds).order_by(SimLogModel.id.desc())
        .offset(skip).limit(count)
    ).all()
    items = [{"ts": l.ts.isoformat(), "level": l.level, "text": l.text} for l in rows]
    return ok({"items": items, "total": len(items)})


@router.get("/simulation-accounts/{account_id}/logs/download")
def download_logs(
    account_id: int,
    start: str | None = None,
    end: str | None = None,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    """按时间范围导出日志；不含界面筛选条件（level/q/date）。"""
    acct = _load(session, account_id, user_id)
    conds = [SimLogModel.account_id == acct.id, SimLogModel.user_id == acct.user_id]
    if start:
        conds.append(SimLogModel.ts >= _dt.datetime.fromisoformat(start))
    if end:
        conds.append(SimLogModel.ts <= _dt.datetime.fromisoformat(end))
    rows = session.scalars(select(SimLogModel).where(*conds).order_by(SimLogModel.id)).all()
    lines = [f"{l.ts.isoformat()}\t{l.level}\t{l.text}" for l in rows]
    content = "\n".join(lines) or ""
    return Response(content=content, media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition":
                             f"attachment; filename=sim-{account_id}-logs.txt"})


@router.get("/simulation-accounts/{account_id}/daily-report.xlsx")
def daily_report(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    headers = ["交易日", "净值", "权益", "当日盈亏", "日收益率", "累计盈亏", "手续费", "市值"]
    rows = session.scalars(
        select(SimDailySettlementModel)
        .where(SimDailySettlementModel.account_id == acct.id,
               SimDailySettlementModel.user_id == acct.user_id)
        .order_by(SimDailySettlementModel.trade_date)
    ).all()
    table: list[list[object]] = [headers]
    if not rows:
        table.append(["暂无日报记录：账户尚无交易日结算数据，启动后每个交易日生成日报。"])
    else:
        for s in rows:
            table.append([
                s.trade_date, s.net_value, s.equity, s.pnl,
                None if s.daily_return is None else round(s.daily_return, 6),
                s.total_pnl, s.commission, s.market_value,
            ])
    content = build_xlsx("仿真日报", table)
    return Response(content=content, media_type=XLSX_MIME,
                    headers={"Content-Disposition":
                             f"attachment; filename=sim-{account_id}-daily-report.xlsx"})


@router.get("/simulation-accounts/{account_id}/source-code")
def source_code(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    version = session.get(AssetVersionModel, acct.version_id)
    if version is None or version.asset_id != acct.strategy_id:
        raise ApiError("not_found", "版本不存在")
    return ok({"code": version.code, "versionId": version.id,
               "versionNumber": version.version_number})


@router.get("/simulation-accounts/{account_id}/")
def trade_account_root(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    return ok(_account_info(session, acct))


@router.get("/simulation-accounts/{account_id}")
def trade_account_no_slash(
    account_id: int,
    user_id: int = Depends(require_user),
    session: Session = Depends(get_session),
):
    acct = _load(session, account_id, user_id)
    return ok(_account_info(session, acct))
