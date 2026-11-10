"""行情域路由：instruments / snapshot / intraday / klines（before 翻页、since 增量）/ close-quote / context。

全部走统一信封；缺失标的 not_found；数据缺口日不伪造成交量。
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.auth import require_user
from app.core.envelope import ApiError, Page, ok, page_params
from app.db import get_session
from app.services import market_data as md
from app.services.instruments import all_instruments, find_instrument

router = APIRouter()

KLINE_DEFAULT_LIMIT = 100
UPSERT_LIMIT = 500


def _require_instrument(market: str, symbol: str, asset_type: str | None = None) -> dict[str, Any]:
    inst = find_instrument(market, symbol, asset_type)
    if inst is None:
        raise ApiError("not_found", "标的不存在")
    return inst


def _validate_market(market: str) -> None:
    if market not in ("stock", "futures"):
        raise ApiError("invalid_param", "market 必须为 stock/futures")


@router.get("/market/instruments")
def list_instruments(
    market: str = "stock",
    asset_type: str | None = None,
    offset: int = 0,
    limit: int = 20,
    session: Session = Depends(get_session),  # noqa: ARG001 保持信封/依赖一致性
    user_id: int = Depends(require_user),
):
    _ = user_id
    _validate_market(market)
    if asset_type is not None and asset_type not in ("stock", "etf", "futures"):
        raise ApiError("invalid_param", "asset_type 必须为 stock/etf/futures")
    offset, limit = page_params(offset, limit)
    items = [
        e for e in all_instruments() if e["market"] == market and (asset_type is None or e["asset_type"] == asset_type)
    ]
    return ok(Page(items=items[offset : offset + limit], total=len(items), offset=offset, limit=limit).as_dict())


def _latest_daily(market: str, symbol: str) -> list[dict[str, Any]]:
    bars = md.daily_bars(market, symbol)
    if not bars:
        raise ApiError("not_found", "标的不存在")
    return bars


@router.get("/market/snapshot")
def market_snapshot(
    market: str = "stock",
    symbol: str = "",
    asset_type: str | None = None,
    session: Session = Depends(get_session),  # noqa: ARG001
    user_id: int = Depends(require_user),
):
    _ = user_id
    _validate_market(market)
    inst = _require_instrument(market, symbol, asset_type)
    bars = _latest_daily(market, symbol)
    last, prev = bars[-1], (bars[-2] if len(bars) > 1 else None)
    prev_close = prev["close"] if prev else last["open"]
    data: dict[str, Any] = {
        "market": market,
        "symbol": symbol,
        "asset_type": inst["asset_type"],
        "name": inst["name"],
        "trading_day": last["ts"],
        "data_time": f"{last['ts']}150000"[-8:] if market == "stock" else f"{last['ts']}150000",
        "last": last["close"],
        "change": round(last["close"] - prev_close, 4),
        "change_pct": round((last["close"] / prev_close - 1) * 100, 4) if prev_close else None,
        "open": last["open"],
        "high": last["high"],
        "low": last["low"],
        "prev_close": prev_close,
        "volume": last["volume"],
        "amount": last["amount"],
        "market_status": "closed",
        "data_available": True,
    }
    if market == "futures":
        data.update(
            {
                "settlement": round((last["high"] + last["low"] + last["close"]) / 3, 2),
                "open_interest": int(last["volume"] * 0.8),
                "contract": {
                    "dominant_id": inst.get("dominant_id"),
                    "underlying_symbol": inst.get("underlying_symbol"),
                    "contract_multiplier": inst.get("contract_multiplier"),
                    "trading_hours": inst.get("trading_hours"),
                },
            }
        )
    return ok(data)


@router.get("/market/intraday")
def market_intraday(
    market: str = "stock",
    symbol: str = "",
    session: Session = Depends(get_session),  # noqa: ARG001
    user_id: int = Depends(require_user),
):
    _ = user_id
    _validate_market(market)
    inst = _require_instrument(market, symbol)
    bars = _latest_daily(market, symbol)
    last = bars[-1]
    prev_close = bars[-2]["close"] if len(bars) > 1 else last["open"]
    minute = md.get_klines_period(market, symbol, "1m")
    day_bars = [b for b in minute if b["ts"].startswith(last["ts"])]
    return ok(
        {
            "market": market,
            "symbol": symbol,
            "asset_type": inst["asset_type"],
            "trading_day": last["ts"],
            "data_time": day_bars[-1]["ts"] + "00" if day_bars else last["ts"] + "1500",
            "prev_close": prev_close,
            "bars": day_bars,
        }
    )


@router.get("/market/klines")
def market_klines(
    market: str = "stock",
    symbol: str = "",
    period: str = "1d",
    limit: int = KLINE_DEFAULT_LIMIT,
    before: str | None = None,
    session: Session = Depends(get_session),  # noqa: ARG001
    user_id: int = Depends(require_user),
):
    _ = user_id
    _validate_market(market)
    _require_instrument(market, symbol)
    if limit < 1 or limit > UPSERT_LIMIT:
        raise ApiError("invalid_param", "limit 必须在 1..500")
    try:
        all_bars = md.get_klines_period(market, symbol, period)  # 升序
    except ValueError as exc:
        raise ApiError("invalid_param", str(exc)) from None
    if before is not None:
        all_bars = [b for b in all_bars if b["ts"] < before]
    page = list(reversed(all_bars))[:limit]  # 时间倒序
    page_asc = list(reversed(page))
    has_more = len(all_bars) > limit
    # before = 本页时间终点（最旧一条），下一页取 ts < before，翻页拼接连续不重
    next_before = page_asc[0]["ts"] if has_more and page_asc else None
    gaps = sorted(md.GAP_DAYS) if period == "1d" else []
    return ok(
        {
            "market": market,
            "symbol": symbol,
            "period": period,
            "bars": page_asc,
            "has_more": has_more,
            "next_before": next_before,
            "gaps": gaps,
            "data_available": True,
        }
    )


@router.get("/market/klines/updates")
def market_klines_updates(
    market: str = "stock",
    symbol: str = "",
    period: str = "1d",
    since: str = "",
    limit: int = 50,
    asset_type: str | None = None,
    session: Session = Depends(get_session),  # noqa: ARG001
    user_id: int = Depends(require_user),
):
    _ = user_id
    _validate_market(market)
    _require_instrument(market, symbol, asset_type)
    if not since:
        raise ApiError("invalid_param", "since 必填")
    new_bars = [b for b in md.get_klines_period(market, symbol, period) if b["ts"] > since]
    page = new_bars[:limit]
    return ok(
        {
            "market": market,
            "symbol": symbol,
            "period": period,
            "bars": page,
            "has_more": len(new_bars) > limit,
            "next_since": page[-1]["ts"] if page else since,
        }
    )


@router.get("/market/close-quote")
def market_close_quote(
    market: str = "stock",
    symbol: str = "",
    session: Session = Depends(get_session),  # noqa: ARG001
    user_id: int = Depends(require_user),
):
    _ = user_id
    _validate_market(market)
    inst = _require_instrument(market, symbol)
    bars = _latest_daily(market, symbol)
    last = bars[-1]
    tick = max(0.01, last["close"] * 0.0005)
    depth = 5
    bids, asks = [], []
    for i in range(1, depth + 1):
        bids.append(
            {"level": i, "price": round(last["close"] - tick * i, 3), "volume": 100 * (depth - i + 1) * 7}
        )
        asks.append(
            {"level": i, "price": round(last["close"] + tick * i, 3), "volume": 100 * i * 9}
        )
    data: dict[str, Any] = {
        "market": market,
        "symbol": symbol,
        "asset_type": inst["asset_type"],
        "trading_day": last["ts"],
        "quote_time": last["ts"] + "150000",
        "depth": depth,
        "bids": bids,
        "asks": asks,
    }
    if market == "futures":
        data["actual_symbol"] = inst.get("dominant_id")
    return ok(data)


_CONTEXT_TEMPLATES = {
    "risk": [
        {"title": "波动率提示", "detail": "近20日年化波动率处于区间上沿", "level": "medium"},
        {"title": "流动性提示", "detail": "成交额较20日均值下降", "level": "low"},
    ],
    "event": [
        {"title": "公告", "detail": "定期报告披露窗口临近", "level": "info"},
    ],
    "money": [
        {"title": "资金流向", "detail": "主力资金近5日净流入分位偏高", "level": "medium"},
    ],
    "position": [
        {"title": "持仓结构", "detail": "机构持仓比例维持稳定", "level": "info"},
    ],
}


@router.get("/market/context")
def market_context(
    market: str = "stock",
    symbol: str = "",
    session: Session = Depends(get_session),  # noqa: ARG001
    user_id: int = Depends(require_user),
):
    _ = user_id
    _validate_market(market)
    inst = _require_instrument(market, symbol)
    bars = _latest_daily(market, symbol)
    groups = {k: list(v) for k, v in _CONTEXT_TEMPLATES.items()}
    if market == "futures":
        groups["position"].append(
            {"title": "合约持仓", "detail": f"主连 {inst.get('dominant_id')} 持仓随移仓变动", "level": "medium"}
        )
    return ok(
        {
            "market": market,
            "symbol": symbol,
            "asset_type": inst["asset_type"],
            "data_time": bars[-1]["ts"] + "150000",
            "partial": False,
            "groups": groups,
        }
    )
