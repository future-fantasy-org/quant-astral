"""Trading-side simulation data endpoints (contract §6, /pandaApi/poc/trade prefix)."""
from __future__ import annotations

import io
import math
import statistics
from collections import defaultdict
from typing import Optional

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from ..core.auth import UserDep
from ..core.config import TRADE_PREFIX
from ..core import synthetic_market as mkt
from ..core.envelope import CODE_BAD_PARAM, CODE_NOT_FOUND, ApiError, ok
from ..models.db import db
from ..services.runs_service import uj

router = APIRouter(prefix=TRADE_PREFIX)
_builtin_range = range


def _load(user: dict, aid: str):
    acct = db.one("SELECT * FROM simulation_accounts WHERE id=? AND user_id=?", (aid, user["id"]))
    if not acct:
        raise ApiError(CODE_NOT_FOUND, "仿真账户不存在")
    row = db.one("SELECT * FROM sim_state WHERE account_id=?", (aid,))
    state = {
        "cash": row["cash"] if row else 0.0,
        "positions": uj(row["positions"], {}) if row else {},
        "equity_curve": uj(row["equity_curve"], []) if row else [],
        "orders": uj(row["orders"], []) if row else [],
        "trades": uj(row["trades"], []) if row else [],
        "logs": uj(row["logs"], []) if row else [],
        "daily": uj(row["daily"], []) if row else [],
        "version_code": row["version_code"] if row else "",
    }
    return acct, state


def _last_price(symbol: str) -> float:
    bars = mkt.daily(symbol, count=1)
    return bars[-1]["c"] if bars else 0.0


def _equity(acct, state: dict) -> float:
    curve = state["equity_curve"]
    if curve:
        return float(curve[-1].get("equity", acct["init_cash"]))
    return acct["init_cash"]


@router.get("/{aid}/funds")
def funds(aid: str, user: dict = UserDep):
    acct, st = _load(user, aid)
    equity = _equity(acct, st)
    market_value = 0.0
    frozen = 0.0
    margin = 0.0
    long_mv = short_mv = 0.0
    for key, pos in (st["positions"] or {}).items():
        symbol = pos.get("symbol", key.rstrip("#S") if key.endswith("#S") else key)
        price = _last_price(symbol) or pos.get("avg_cost", 0)
        mult = 1
        if acct["market"] == "futures":
            mult = int(mkt.get_instrument(symbol).get("contract_multiplier", 10))
        mv = price * pos.get("qty", 0) * mult
        market_value += mv
        if pos.get("side") == "short":
            short_mv += mv
            margin += mv * 0.12
        else:
            long_mv += mv
            if acct["market"] == "futures":
                margin += mv * 0.12
            else:
                frozen += mv
    total_fee = sum(t.get("fee", 0) for t in st["trades"])
    if acct["market"] == "futures":
        available = st["cash"]
        return ok({
            "availableFunds": round(available, 2),
            "margin": round(margin, 2),
            "marginRatio": round(margin / equity, 4) if equity else None,
            "contractLeverage": round(equity / margin, 2) if margin else None,
            "longMarketValue": round(long_mv, 2),
            "shortMarketValue": round(short_mv, 2),
            "netExposureRatio": round((long_mv - short_mv) / equity, 4) if equity else None,
            "holdingPnl": round(_holding_pnl(st), 2),
            "totalProfit": round(equity - acct["init_cash"], 2),
            "netValue": round(equity / acct["init_cash"], 4) if acct["init_cash"] else None,
        })
    # stock fields (T+1 sellable)
    t1_sellable = 0.0
    for key, pos in (st["positions"] or {}).items():
        symbol = key.rstrip("#S") if key.endswith("#S") else key
        price = _last_price(symbol) or pos.get("avg_cost", 0)
        sellable = max(0, pos.get("qty", 0) - pos.get("td_qty", 0))
        t1_sellable += price * sellable
    return ok({
        "availableFunds": round(st["cash"], 2),
        "frozenCapital": round(frozen, 2),
        "marketValue": round(market_value, 2),
        "totalProfit": round(equity - acct["init_cash"], 2),
        "totalCommission": round(total_fee, 2),
        "netValue": round(equity / acct["init_cash"], 4) if acct["init_cash"] else None,
        "t1SellableMarketValue": round(t1_sellable, 2),
    })


def _holding_pnl(st: dict) -> float:
    pnl = 0.0
    for key, pos in (st["positions"] or {}).items():
        symbol = key.rstrip("#S") if key.endswith("#S") else key
        price = _last_price(symbol) or pos.get("avg_cost", 0)
        mult = 1
        try:
            mult = int(mkt.get_instrument(symbol).get("contract_multiplier", 1)) if symbol in ("RB", "CU", "IF", "AU") else 1
        except Exception:
            pass
        sign = -1 if pos.get("side") == "short" else 1
        pnl += sign * (price - pos.get("avg_cost", 0)) * pos.get("qty", 0) * mult
    return pnl


@router.get("/{aid}/positions")
def positions(aid: str, user: dict = UserDep):
    acct, st = _load(user, aid)
    items = []
    for key, pos in (st["positions"] or {}).items():
        is_short = key.endswith("#S") or pos.get("side") == "short"
        symbol = pos.get("symbol", key[:-2] if key.endswith("#S") else key)
        price = _last_price(symbol) or pos.get("avg_cost", 0)
        mult = 1
        if acct["market"] == "futures":
            try:
                mult = int(mkt.get_instrument(symbol).get("contract_multiplier", 10))
            except Exception:
                mult = 10
        qty = pos.get("qty", 0)
        item = {
            "symbol": symbol, "volume": qty,
            "sellable": max(0, qty - pos.get("td_qty", 0)) if acct["market"] != "futures" else qty,
            "tdPosition": pos.get("td_qty", 0) if acct["market"] != "futures" else qty,
            "ydPosition": max(0, qty - (pos.get("td_qty", 0) if acct["market"] != "futures" else 0)),
            "frozenPosition": 0,
            "costPrice": round(pos.get("avg_cost", 0), 3),
            "lastPrice": round(price, 3),
            "marketValue": round(price * qty * mult, 2),
            "floatPnl": round((1 if not is_short else -1) * (price - pos.get("avg_cost", 0)) * qty * mult, 2),
        }
        if acct["market"] == "futures":
            item["direction"] = "short" if is_short else "long"
            item["margin"] = round(price * qty * mult * 0.12, 2)
            item["holdPnl"] = item["floatPnl"]
        items.append(item)
    return ok({"items": items, "total": len(items)})


def _scoped(items: list, scope: str, skip: int, count: int):
    scope = scope or "all"
    if scope == "today":
        today_prefix = _today()
        items = [i for i in items if str(i.get("ts", "")).startswith(today_prefix)]
    elif scope in ("week", "month"):
        import datetime as _dt
        days = 7 if scope == "week" else 30
        cut = (_dt.date.today() - _dt.timedelta(days=days)).isoformat()
        items = [i for i in items if str(i.get("ts", ""))[:10] >= cut]
    total = len(items)
    return {"items": items[skip:skip + count], "total": total,
            "has_more": skip + count < total, "next_offset": skip + count if skip + count < total else None}


def _today() -> str:
    import datetime as _dt
    return _dt.date.today().isoformat()


@router.get("/{aid}/orders")
def orders(aid: str, user: dict = UserDep, scope: str = "all", skip: int = 0, count: int = 50):
    _, st = _load(user, aid)
    items = sorted(st["orders"], key=lambda o: o.get("seq", 0), reverse=True)
    return ok(_scoped(items, scope, skip, max(1, min(count, 500))))


@router.get("/{aid}/trades")
def trades(aid: str, user: dict = UserDep, scope: str = "all", skip: int = 0, count: int = 50):
    _, st = _load(user, aid)
    items = list(reversed(st["trades"]))
    return ok(_scoped(items, scope, skip, max(1, min(count, 500))))


@router.get("/{aid}/curves/minute")
def curves_minute(aid: str, user: dict = UserDep):
    acct, st = _load(user, aid)
    bars = [{"ts": p["ts"], "equity": p["equity"], "pnl": p.get("pnl", round(p["equity"] - acct["init_cash"], 2))}
            for p in st["equity_curve"]]
    return ok({"bars": bars[-2000:]})


@router.get("/{aid}/logs")
def logs(aid: str, user: dict = UserDep, level: Optional[str] = None, count: int = 100):
    _, st = _load(user, aid)
    items = st["logs"]
    if level:
        items = [l for l in items if l.get("level") == level]
    return ok({"items": list(reversed(items))[:max(1, min(count, 1000))]})


@router.get("/{aid}/source")
def source(aid: str, user: dict = UserDep):
    _, st = _load(user, aid)
    return ok({"code": st["version_code"]})


@router.get("/{aid}/performance")
def performance(aid: str, user: dict = UserDep, range: str = "all"):
    if range not in ("today", "month", "year", "all"):
        raise ApiError(CODE_BAD_PARAM, "range 必须是 today/month/year/all")
    acct, st = _load(user, aid)
    curve = st["equity_curve"]
    trades = st["trades"]
    import datetime as _dt
    today = _dt.date.today()
    if range == "today":
        cut = today.isoformat()
        curve = [p for p in curve if str(p["ts"])[:10] == cut]
        trades = [t for t in trades if str(t.get("ts", ""))[:10] == cut]
    elif range == "month":
        cut = (today - _dt.timedelta(days=30)).isoformat()
        curve = [p for p in curve if str(p["ts"])[:10] >= cut]
        trades = [t for t in trades if str(t.get("ts", ""))[:10] >= cut]
    elif range == "year":
        cut = (today - _dt.timedelta(days=365)).isoformat()
        curve = [p for p in curve if str(p["ts"])[:10] >= cut]
        trades = [t for t in trades if str(t.get("ts", ""))[:10] >= cut]
    out: dict = {"range": range}
    insufficient = []
    if len(curve) < 2:
        out["insufficient_reason"] = "样本不足：权益曲线少于 2 个点"
        out["equity_curve"], out["drawdown"] = curve, None
        return ok(out)
    eq = [p["equity"] for p in curve]
    base = eq[0] if range != "all" else acct["init_cash"]
    rets = [(eq[i] / eq[i - 1] - 1) if eq[i - 1] else 0.0 for i in _builtin_range(1, len(eq))]
    peak = eq[0]
    dd_series, max_dd = [], 0.0
    for p, v in zip(curve, eq):
        peak = max(peak, v)
        dd_series.append({"ts": p["ts"], "drawdown": round(v / peak - 1, 6)})
        max_dd = min(max_dd, v / peak - 1)
    mean_r = statistics.mean(rets) if rets else 0.0
    std_r = statistics.pstdev(rets) if len(rets) > 1 else 0.0
    sharpe = mean_r / std_r * math.sqrt(252 * 240) if std_r > 1e-12 else None
    downside = [r for r in rets if r < 0]
    dstd = statistics.pstdev(downside) if len(downside) > 1 else 0.0
    sortino = mean_r / dstd * math.sqrt(252 * 240) if dstd > 1e-12 else None
    total_return = eq[-1] / base - 1
    annual = (eq[-1] / base) ** (252 / max(len(eq) / 240, 1)) - 1 if base else None
    out["equity_curve"] = [{"ts": p["ts"], "equity": p["equity"], "return_pct": round(p["equity"] / base - 1, 6)} for p in curve]
    out["drawdown"] = {"series": dd_series[-2000:], "max_drawdown": round(max_dd, 6)}
    out["risk_adjusted"] = {
        "total_return": round(total_return, 6),
        "annual_return": round(annual, 6) if annual is not None else None,
        "sharpe": round(sharpe, 4) if sharpe is not None else None,
        "sortino": round(sortino, 4) if sortino is not None else None,
        "volatility": round(std_r * math.sqrt(252 * 240), 6) if rets else None,
        "calmar": round(annual / abs(max_dd), 4) if (annual is not None and max_dd < -1e-12) else None,
    }
    if not trades:
        out["trade_quality"] = None
        out["execution_quality"] = None
        insufficient.append("暂无成交记录")
    else:
        by_symbol_open: dict[str, dict] = defaultdict(lambda: {"buy_amount": 0.0, "buy_qty": 0, "sell_amount": 0.0, "sell_qty": 0})
        wins = losses = 0
        for t in trades:
            stq = by_symbol_open[t["symbol"]]
            if t["side"] == "buy":
                stq["buy_amount"] += t["price"] * t["qty"]
                stq["buy_qty"] += t["qty"]
            else:
                stq["sell_amount"] += t["price"] * t["qty"]
                stq["sell_qty"] += t["qty"]
        for stq in by_symbol_open.values():
            if stq["sell_qty"] and stq["buy_qty"]:
                pnl = stq["sell_amount"] - stq["buy_amount"] * (stq["sell_qty"] / max(stq["buy_qty"], 1))
                wins, losses = (wins + 1, losses) if pnl >= 0 else (wins, losses + 1)
        out["trade_quality"] = {
            "trade_count": len(trades),
            "win_rate": round(wins / (wins + losses), 4) if wins + losses else None,
            "avg_trade_amount": round(sum(t["price"] * t["qty"] for t in trades) / len(trades), 2),
            "total_fee": round(sum(t.get("fee", 0) for t in trades), 2),
        }
        out["execution_quality"] = {
            "fill_rate": None, "avg_slippage": None,
            "note": "合成行情撮合按下一 bar 收盘价成交，滑点为 0",
        }
    # monthly returns
    monthly: dict[str, list[float]] = defaultdict(list)
    for p in curve:
        monthly[str(p["ts"])[:7]].append(p["equity"])
    mr = []
    for mth in sorted(monthly):
        vals = monthly[mth]
        mr.append({"month": mth, "return": round(vals[-1] / vals[0] - 1, 6) if vals[0] else None})
    out["monthly_returns"] = mr if mr else None
    # symbol attribution
    sym_pnl: dict[str, float] = defaultdict(float)
    sym_fee: dict[str, float] = defaultdict(float)
    for t in trades:
        sign = 1 if t["side"] == "buy" else -1
        sym_pnl[t["symbol"]] -= sign * t["price"] * t["qty"]
        sym_fee[t["symbol"]] += t.get("fee", 0)
    attr = [{"symbol": s, "contribution": round(v, 2), "fee": round(sym_fee.get(s, 0), 2)} for s, v in sym_pnl.items()]
    out["symbol_attribution"] = attr
    # daily performance
    daily = st["daily"] or []
    if daily:
        out["daily_performance"] = [{
            "date": d["date"], "open_equity": d.get("open_equity"), "close_equity": d.get("close_equity"),
            "return": round(d["close_equity"] / d["open_equity"] - 1, 6) if d.get("open_equity") else None,
        } for d in daily if d.get("close_equity") is not None]
    else:
        out["daily_performance"] = None
        insufficient.append("暂无完整交易日快照")
    if insufficient:
        out["insufficient_reason"] = "；".join(insufficient)
    return ok(out)


@router.get("/{aid}/daily-report.xlsx")
def daily_report(aid: str, user: dict = UserDep):
    acct, st = _load(user, aid)
    import xlsxwriter
    buf = io.BytesIO()
    wb = xlsxwriter.Workbook(buf, {"in_memory": True})
    ws = wb.add_worksheet("日报")
    ws.write(0, 0, "日期")
    ws.write(0, 1, "期初权益")
    ws.write(0, 2, "期末权益")
    ws.write(0, 4, f"账户: {acct['name']}  (导出于 {st['equity_curve'][-1]['ts'] if st['equity_curve'] else '-'})")
    daily = [d for d in (st["daily"] or []) if d.get("close_equity") is not None]
    if not daily:
        note = wb.add_worksheet("说明")
        note.write(0, 0, "暂无交易记录/日快照，导出为空表。")
        for r in range(1, 3):
            ws.write(r, 0, "")
    for i, d in enumerate(daily, start=1):
        ws.write(i, 0, d["date"])
        ws.write(i, 1, d.get("open_equity"))
        ws.write(i, 2, d.get("close_equity"))
    wb.close()
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="{aid}-daily-report.xlsx"'})


@router.get("/{aid}/logs/download")
def logs_download(aid: str, user: dict = UserDep, start: Optional[str] = None, end: Optional[str] = None):
    _, st = _load(user, aid)
    lines = []
    for l in st["logs"]:
        ts = str(l.get("ts", ""))
        if start and ts < start:
            continue
        if end and ts > end + "Z":
            continue
        lines.append(f"[{ts}] [{l.get('level', 'info')}] {l.get('message', '')}")
    content = "\n".join(lines) or "(no logs)"
    return StreamingResponse(io.BytesIO(content.encode("utf-8")), media_type="text/plain; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="{aid}-logs.txt"'})
