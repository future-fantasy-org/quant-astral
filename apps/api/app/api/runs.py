# 运行路由：回测/因子分析提交、列表、详情、取消、SSE 进度、CSV/PDF 导出
import asyncio
import json

from fastapi import APIRouter, Depends, Header, Response
from fastapi.responses import StreamingResponse

from ..core.auth import require_user
from ..core.errors import ApiError
from ..services import exports, runs as runs_svc

router = APIRouter(tags=["runs"])


def _sse_stream(run_id: str, after_seq: int, user_id: str, fetch):
    async def gen():
        last = after_seq
        deadline_idle = 60.0
        import time
        start = time.time()
        while True:
            events = runs_svc.events_after(run_id, last)
            for ev in events:
                last = ev["seq"]
                yield f"id: {ev['seq']}\nevent: {ev['type']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n"
            run = fetch(run_id, user_id)
            if run["status"] in ("succeeded", "failed", "cancelled"):
                remaining = runs_svc.events_after(run_id, last)
                for ev in remaining:
                    yield f"id: {ev['seq']}\nevent: {ev['type']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n"
                yield "event: done\ndata: {}\n\n"
                return
            if time.time() - start > deadline_idle:
                return
            await asyncio.sleep(0.1)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---------- 提交 ----------

@router.post("/strategy/run-backtest/{strategy_id}", status_code=201)
def submit_backtest(strategy_id: str, body: dict, user: dict = Depends(require_user),
                    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key")):
    run = runs_svc.submit_run(user["id"], "backtest", "strategy", strategy_id, body,
                              idempotency_key, {"strategy_id": strategy_id, **(body or {})})
    return {"run_id": run["id"], "status": run["status"], "params": run["params"]}


@router.post("/factor/run-analysis/{factor_id}", status_code=201)
def submit_analysis(factor_id: str, body: dict, user: dict = Depends(require_user),
                    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key")):
    run = runs_svc.submit_run(user["id"], "factor_analysis", "factor", factor_id, body,
                              idempotency_key, {"factor_id": factor_id, **(body or {})})
    return {"run_id": run["id"], "status": run["status"], "params": run["params"]}


@router.get("/strategy/runs/{strategy_id}")
def strategy_runs(strategy_id: str, user: dict = Depends(require_user)):
    return {"items": runs_svc.list_runs(user["id"], "strategy", strategy_id)}


@router.get("/factor/runs/{factor_id}")
def factor_runs(factor_id: str, user: dict = Depends(require_user)):
    return {"items": runs_svc.list_runs(user["id"], "factor", factor_id)}


# ---------- 单次运行 ----------

@router.get("/strategy-runs/{run_id}")
def backtest_detail(run_id: str, user: dict = Depends(require_user)):
    run = runs_svc.get_run(run_id, user["id"])
    if run["kind"] != "backtest":
        raise ApiError(40001, "该运行不是回测")
    return runs_svc.run_detail(run)


@router.get("/factor-runs/{run_id}")
def analysis_detail(run_id: str, user: dict = Depends(require_user)):
    run = runs_svc.get_run(run_id, user["id"])
    if run["kind"] != "factor_analysis":
        raise ApiError(40001, "该运行不是因子分析")
    return runs_svc.run_detail(run)


@router.post("/strategy-runs/{run_id}/cancel", status_code=204)
@router.post("/factor-runs/{run_id}/cancel", status_code=204)
def cancel_run(run_id: str, user: dict = Depends(require_user)):
    runs_svc.request_cancel(run_id, user["id"])
    return Response(status_code=204)


@router.get("/strategy-runs/{run_id}/stream")
def backtest_stream(run_id: str, after_seq: int = 0, user: dict = Depends(require_user)):
    runs_svc.get_run(run_id, user["id"])
    return _sse_stream(run_id, after_seq, user["id"], runs_svc.get_run)


@router.get("/factor-runs/{run_id}/stream")
def analysis_stream(run_id: str, after_seq: int = 0, user: dict = Depends(require_user)):
    runs_svc.get_run(run_id, user["id"])
    return _sse_stream(run_id, after_seq, user["id"], runs_svc.get_run)


# ---------- 导出 ----------

@router.get("/strategy-runs/{run_id}/trades.csv")
def trades_csv(run_id: str, user: dict = Depends(require_user)):
    run = runs_svc.get_run(run_id, user["id"])
    if run["status"] != "succeeded":
        raise ApiError(40902, "运行未成功，无交易可导出")
    return Response(content=exports.trades_csv(run), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{run_id}-trades.csv"'})


@router.get("/strategy-runs/{run_id}/report.pdf")
def report_pdf(run_id: str, user: dict = Depends(require_user)):
    run = runs_svc.get_run(run_id, user["id"])
    pdf = exports.report_pdf(run)
    return Response(content=pdf, media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="{run_id}-report.pdf"'})
