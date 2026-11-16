"""Shared run endpoints: detail / cancel / SSE stream / exports (strategy-runs & factor-runs)."""
from __future__ import annotations

import asyncio
import csv
import io
import json

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from ..core.auth import UserDep
from ..core.envelope import CODE_BAD_PARAM, CODE_NOT_FOUND, CODE_STATE_CONFLICT, ApiError, ok
from ..core.sse import sse_format, sse_response, terminal
from ..models.db import db
from ..services.runs_service import run_detail, uj

router = APIRouter()

_TERMINAL = ("succeeded", "failed", "cancelled", "deleted")


def _load_run(user: dict, run_id: str, run_type: str):
    row = db.one("SELECT * FROM runs WHERE id=? AND user_id=? AND run_type=?", (run_id, user["id"], run_type))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "运行记录不存在")
    return row


async def _run_stream(user: dict, run_id: str, run_type: str):
    row = _load_run(user, run_id, run_type)
    last_seq = -1

    async def gen():
        nonlocal last_seq
        seq = 0
        while True:
            r = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
            if not r:
                return
            seq = r["event_seq"]
            progress = uj(r["progress"], {}) or {}
            status = r["status"]
            if seq != last_seq or status in _TERMINAL:
                last_seq = seq
                payload = {"run_id": run_id, "seq": seq, "type": "progress", "ts": r["created_at"],
                           "stage": progress.get("stage"), "percent": progress.get("percent", 0),
                           "message": progress.get("message", ""), "status": status}
                yield sse_format("progress", payload, seq=seq)
            if terminal(status):
                yield sse_format("run_finished", {"run_id": run_id, "seq": seq + 1, "type": "run_finished",
                                                  "ts": r["finished_at"] or "", "status": status,
                                                  "error": r["error"], "metrics": uj(r["metrics"])}, seq=seq + 1)
                return
            await asyncio.sleep(0.5)

    return sse_response(gen())


@router.get("/strategy-runs/{run_id}")
def strategy_run_detail(run_id: str, user: dict = UserDep):
    return ok(run_detail(run_id, user["id"]))


@router.post("/strategy-runs/{run_id}/cancel", status_code=204)
def cancel_strategy_run(run_id: str, user: dict = UserDep):
    row = _load_run(user, run_id, "backtest")
    if row["status"] in _TERMINAL:
        raise ApiError(CODE_STATE_CONFLICT, f"运行已处于终态 {row['status']}，无法取消")
    with db.tx() as conn:
        conn.execute("UPDATE runs SET cancel_requested=1, event_seq=event_seq+1 WHERE id=?", (run_id,))
    return ok(None, status_code=204)


@router.get("/strategy-runs/{run_id}/stream")
async def strategy_run_stream(run_id: str, user: dict = UserDep):
    return await _run_stream(user, run_id, "backtest")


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
    line(f"Run: {run_id}    Status: {row['status']}    Data: SYNTHETIC (research demo)", 9)
    line(f"Period: {bt.get('period_start')} - {bt.get('period_end')}    Market: {params.get('market')}", 9)
    y -= 10
    line("Metrics", 12, 20)
    for k in ("total_return", "annual_return", "max_drawdown", "sharpe", "sortino", "calmar",
              "trade_count", "benchmark_return", "win_rate"):
        v = metrics.get(k)
        line(f"  {k}: {'null' if v is None else v}")
    # equity chart
    eq = result.get("equity", [])
    if eq:
        y -= 10
        line("Equity Curve", 12, 20)
        vals = [p["equity"] for p in eq]
        lo, hi = min(vals), max(vals)
        chart_h, chart_w = 180, max(w - 80, 100)
        x0 = 40
        y0 = max(y - chart_h, 60)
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
    # symbol performance
    sym_perf = result.get("symbol_performance", [])
    if sym_perf:
        line("Symbol Performance", 12, 20)
        for s in sym_perf:
            line(f"  {s.get('symbol')}: realized={s.get('realized_pnl')} fee={s.get('fee')} net={s.get('net_pnl')}", 9)
    # trades pages
    trades = result.get("trades", [])
    line(f"Trades ({len(trades)} total)", 12, 20)
    for t in trades[:400]:
        line(f"  {t.get('ts')} {t.get('symbol')} {t.get('side')}/{t.get('offset')} px={t.get('price')} qty={t.get('qty')} fee={t.get('fee')}", 8, 12)
    if len(trades) > 400:
        line(f"  ... {len(trades) - 400} more trades omitted", 8)
    # logs
    logs = result.get("log", [])
    line(f"Logs ({len(logs)} entries)", 12, 20)
    for lg in logs[:200]:
        line(f"  [{lg.get('level')}] {lg.get('ts')} {lg.get('message')}", 8, 12)
    c.showPage()
    c.save()
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{run_id}-report.pdf"'})


# ---------------- factor runs (mirror) ----------------

@router.get("/factor-runs/{run_id}")
def factor_run_detail(run_id: str, user: dict = UserDep):
    return ok(run_detail(run_id, user["id"]))


@router.post("/factor-runs/{run_id}/cancel", status_code=204)
def cancel_factor_run(run_id: str, user: dict = UserDep):
    row = _load_run(user, run_id, "factor_analysis")
    if row["status"] in _TERMINAL:
        raise ApiError(CODE_STATE_CONFLICT, f"运行已处于终态 {row['status']}，无法取消")
    with db.tx() as conn:
        conn.execute("UPDATE runs SET cancel_requested=1, event_seq=event_seq+1 WHERE id=?", (run_id,))
    return ok(None, status_code=204)


@router.get("/factor-runs/{run_id}/stream")
async def factor_run_stream(run_id: str, user: dict = UserDep, after_seq: int = 0):
    return await _run_stream(user, run_id, "factor_analysis")
