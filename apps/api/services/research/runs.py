"""Run routes: detail / cancel / SSE / exports + internal callbacks from execution."""
from __future__ import annotations

import asyncio
import csv
import io
from typing import Optional

from fastapi import APIRouter, Body, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from qalib.envelope import CODE_NOT_FOUND, CODE_STATE_CONFLICT, ApiError, no_content, ok
from qalib.jwt_auth import require_internal
from qalib.sse import sse_format, sse_response, terminal

from . import assets_service as assets
from . import runs_service as svc
from .db import db, uj
from .deps import UserDep

router = APIRouter()

_TERMINAL = ("succeeded", "failed", "cancelled", "deleted")


def _load_run(user: dict, run_id: str, run_type: str):
    row = db.one("SELECT * FROM runs WHERE id=? AND user_id=? AND run_type=?", (run_id, user["id"], run_type))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "运行记录不存在")
    return row


async def _run_stream(run_id: str):
    last_seq = -1

    async def gen():
        nonlocal last_seq
        while True:
            r = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
            if not r:
                return
            seq = r["event_seq"]
            progress = uj(r["progress"], {}) or {}
            status = r["status"]
            if seq != last_seq or status in _TERMINAL:
                last_seq = seq
                yield sse_format("progress", {
                    "run_id": run_id, "seq": seq, "type": "progress", "ts": r["created_at"],
                    "stage": progress.get("stage"), "percent": progress.get("percent", 0),
                    "message": progress.get("message", ""), "status": status,
                }, seq=seq)
            if terminal(status):
                yield sse_format("run_finished", {
                    "run_id": run_id, "seq": seq + 1, "type": "run_finished",
                    "ts": r["finished_at"] or "", "status": status,
                    "error": r["error"], "metrics": uj(r["metrics"]),
                }, seq=seq + 1)
                return
            await asyncio.sleep(0.5)

    return sse_response(gen())


@router.get("/strategy-runs/{run_id}")
def strategy_run_detail(run_id: str, user: dict = UserDep):
    return ok(svc.run_detail(run_id, user["id"]))


@router.post("/strategy-runs/{run_id}/cancel", status_code=204)
def cancel_strategy_run(run_id: str, user: dict = UserDep):
    row = _load_run(user, run_id, "backtest")
    if row["status"] in _TERMINAL:
        raise ApiError(CODE_STATE_CONFLICT, f"运行已处于终态 {row['status']}，无法取消")
    with db.tx() as conn:
        conn.execute("UPDATE runs SET cancel_requested=1, event_seq=event_seq+1 WHERE id=?", (run_id,))
    return no_content()


@router.get("/strategy-runs/{run_id}/stream")
async def strategy_run_stream(run_id: str, user: dict = UserDep):
    _load_run(user, run_id, "backtest")
    return await _run_stream(run_id)


@router.get("/strategy-runs/{run_id}/trades.csv")
def strategy_trades_csv(run_id: str, user: dict = UserDep):
    row = _load_run(user, run_id, "backtest")
    trades = (uj(row["result"], {}) or {}).get("trades", [])
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["ts", "symbol", "side", "offset", "price", "qty", "fee", "reason"])
    for t in trades:
        writer.writerow([t.get("ts"), t.get("symbol"), t.get("side"), t.get("offset"),
                         t.get("price"), t.get("qty"), t.get("fee"), t.get("reason")])
    content = "\ufeff" + buf.getvalue()
    return StreamingResponse(io.BytesIO(content.encode("utf-8")), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="{run_id}-trades.csv"'})


@router.get("/strategy-runs/{run_id}/report.pdf")
def strategy_report_pdf(run_id: str, user: dict = UserDep):
    row = _load_run(user, run_id, "backtest")
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas as pdfcanvas

    result = uj(row["result"], {}) or {}
    metrics = uj(row["metrics"], {}) or {}
    params = uj(row["params"], {}) or {}
    bt = params.get("backtest", {})
    buf = io.BytesIO()
    c = pdfcanvas.Canvas(buf, pagesize=A4)
    w, h = A4
    y = h - 50

    def line(text, size=10, dy=16):
        nonlocal y
        if y < 60:
            c.showPage()
            y = h - 50
        c.setFont("Helvetica", size)
        c.drawString(40, y, text)
        y -= dy

    c.setFont("Helvetica-Bold", 16)
    c.drawString(40, y, "QuantAstral Backtest Report")
    y -= 30
    line(f"Run: {run_id}    Status: {row['status']}    Data: {row['data_version'] or '-'} ({row['data_source'] or '-'})", 9)
    line(f"Period: {bt.get('period_start')} - {bt.get('period_end')}    Market: {params.get('market')}", 9)
    y -= 10
    line("Metrics", 12, 20)
    for k in ("total_return", "annual_return", "max_drawdown", "sharpe", "sortino", "calmar",
              "trade_count", "benchmark_return", "win_rate"):
        v = metrics.get(k)
        line(f"  {k}: {'null' if v is None else v}")
    eq = result.get("equity", [])
    if eq:
        y -= 10
        line("Equity Curve", 12, 20)
        vals = [p["equity"] for p in eq]
        lo, hi = min(vals), max(vals)
        chart_h, chart_w = 180, max(w - 80, 100)
        x0, y0 = 40, max(y - chart_h, 60)
        c.setStrokeColorRGB(0.1, 0.3, 0.6)
        if hi > lo:
            pts = [(x0 + i / max(len(vals) - 1, 1) * chart_w, y0 + (v - lo) / (hi - lo) * chart_h)
                   for i, v in enumerate(vals)]
            p = c.beginPath()
            p.moveTo(*pts[0])
            for pt in pts[1:]:
                p.lineTo(*pt)
            c.drawPath(p)
        y = y0 - 20
    for s in result.get("symbol_performance", []):
        line(f"  {s.get('symbol')}: realized={s.get('realized_pnl')} fee={s.get('fee')} net={s.get('net_pnl')}", 9)
    trades = result.get("trades", [])
    line(f"Trades ({len(trades)} total)", 12, 20)
    for t in trades[:400]:
        line(f"  {t.get('ts')} {t.get('symbol')} {t.get('side')}/{t.get('offset')} px={t.get('price')} qty={t.get('qty')} fee={t.get('fee')}", 8, 12)
    if len(trades) > 400:
        line(f"  ... {len(trades) - 400} more trades omitted", 8)
    logs = result.get("log", [])
    line(f"Logs ({len(logs)} entries)", 12, 20)
    for lg in logs[:200]:
        line(f"  [{lg.get('level')}] {lg.get('ts')} {lg.get('message')}", 8, 12)
    c.showPage()
    c.save()
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{run_id}-report.pdf"'})


# ---------------- factor runs mirror ----------------

@router.get("/factor-runs/{run_id}")
def factor_run_detail(run_id: str, user: dict = UserDep):
    return ok(svc.run_detail(run_id, user["id"]))


@router.post("/factor-runs/{run_id}/cancel", status_code=204)
def cancel_factor_run(run_id: str, user: dict = UserDep):
    row = _load_run(user, run_id, "factor_analysis")
    if row["status"] in _TERMINAL:
        raise ApiError(CODE_STATE_CONFLICT, f"运行已处于终态 {row['status']}，无法取消")
    with db.tx() as conn:
        conn.execute("UPDATE runs SET cancel_requested=1, event_seq=event_seq+1 WHERE id=?", (run_id,))
    return no_content()


@router.get("/factor-runs/{run_id}/stream")
async def factor_run_stream(run_id: str, user: dict = UserDep, after_seq: int = 0):
    _load_run(user, run_id, "factor_analysis")
    return await _run_stream(run_id)


# ---------------- internal callbacks / read models (execution, agent, simulation) ----------------

class ProgressIn(BaseModel):
    stage: str
    percent: float = 0
    message: str = ""


@router.post("/int/runs/{run_id}/progress")
def int_progress(run_id: str, body: ProgressIn, request: Request):
    require_internal(request)
    svc.record_progress(run_id, body.stage, body.percent, body.message)
    return ok({"run_id": run_id})


class ResultIn(BaseModel):
    status: str
    result: Optional[dict] = None
    metrics: Optional[dict] = None
    error: Optional[str] = None
    data_version: Optional[str] = None
    data_source: Optional[str] = None


@router.post("/int/runs/{run_id}/result")
def int_result(run_id: str, body: ResultIn, request: Request):
    require_internal(request)
    svc.record_result(run_id, body.status, body.result, body.metrics, body.error,
                      body.data_version, body.data_source)
    return ok({"run_id": run_id, "status": body.status})


@router.get("/int/runs/{run_id}/cancel-requested")
def int_cancel_requested(run_id: str, request: Request):
    require_internal(request)
    return ok(svc.cancel_requested(run_id))


@router.get("/int/strategies/{strategy_id}")
def int_strategy(strategy_id: str, request: Request, user_id: Optional[str] = None):
    require_internal(request)
    return ok(assets.int_strategy(user_id, strategy_id))


@router.get("/int/strategy-versions/{vid}")
def int_strategy_version(vid: str, request: Request):
    require_internal(request)
    return ok(assets.int_strategy_version(vid))


# ---------------- internal wallet / notify (for the agent orchestrator) ----------------

class WalletChargeIn(BaseModel):
    user_id: str
    amount: float
    reason: str = ""


@router.post("/int/wallet-charge")
def int_wallet_charge(body: WalletChargeIn, request: Request):
    require_internal(request)
    if body.amount <= 0:
        from qalib.envelope import CODE_BAD_PARAM, ApiError
        raise ApiError(CODE_BAD_PARAM, "amount 必须大于 0")
    svc.wallet_charge(body.user_id, body.amount, body.reason or "agent 调用")
    remaining = db.val("SELECT computing_power FROM wallets WHERE user_id=?", (body.user_id,))
    return ok({"user_id": body.user_id, "charged": body.amount, "computing_power": remaining})


class NotifyIn(BaseModel):
    user_id: str
    title: str
    content: str
    type: str = "task"


@router.post("/int/notify")
def int_notify(body: NotifyIn, request: Request):
    require_internal(request)
    svc.notify(body.user_id, body.title, body.content, body.type)
    return ok(None)


class WalletEnsureIn(BaseModel):
    user_id: str
    initial_power: Optional[float] = None


class WalletBatchIn(BaseModel):
    user_ids: list[str]


class WalletAdjustIn(BaseModel):
    user_id: str
    delta: float
    reason: str = ""
    operator: str = ""


@router.post("/int/wallets/ensure")
def int_wallets_ensure(body: WalletEnsureIn, request: Request):
    require_internal(request)
    return ok(svc.ensure_wallet(body.user_id, body.initial_power))


@router.post("/int/wallets/batch")
def int_wallets_batch(body: WalletBatchIn, request: Request):
    require_internal(request)
    return ok(svc.wallets_batch(body.user_ids))


@router.post("/int/wallets/adjust")
def int_wallets_adjust(body: WalletAdjustIn, request: Request):
    require_internal(request)
    return ok(svc.wallet_adjust(body.user_id, body.delta, body.reason, body.operator))
