"""Execution service :8103 — stateless sandboxed run executor.

Receives jobs from research via POST /int/execute, pulls market data from the
market service, runs user code in a limited subprocess, and reports
progress / result back to research via internal callbacks.
"""
from __future__ import annotations

import concurrent.futures
from typing import Any, Optional

import uvicorn
from fastapi import Body, FastAPI, Request
from pydantic import BaseModel

from qalib.config import HOST, PORT_EXECUTION, PORT_MARKET, PORT_RESEARCH, svc_url
from qalib.envelope import api_error_handler, ok, unhandled_error_handler
from qalib.jwt_auth import require_internal
from qalib.rpc import Rpc, RpcError

from .engine.backtest import run_backtest
from .engine.factor_analysis import run_factor_analysis
from .engine.sandbox import run_in_sandbox

market = Rpc(svc_url(PORT_MARKET), timeout=120.0)
research = Rpc(svc_url(PORT_RESEARCH), timeout=30.0)

_executor = concurrent.futures.ThreadPoolExecutor(max_workers=8, thread_name_prefix="qa-exec")

app = FastAPI(title="QuantAstral Execution")
app.add_exception_handler(Exception, unhandled_error_handler)


class ExecuteJob(BaseModel):
    run_id: str
    kind: str                      # backtest | factor
    code: str
    code_type: Optional[str] = None
    params: dict = {}
    market: str = "stock"
    symbols: list[str] = []
    dates: list[str] = []          # backtest: trading-day strings
    period_start: Optional[str] = None
    period_end: Optional[str] = None
    warmup_days: int = 260


@app.get("/healthz")
async def healthz():
    return {"status": "ok"}


@app.post("/int/execute")
async def execute(job: ExecuteJob, request: Request):
    require_internal(request)
    _executor.submit(_run_job, job.model_dump())
    return ok({"run_id": job.run_id, "status": "accepted"}, status_code=202)


def _progress(run_id: str, stage: str, percent: float, message: str = "") -> None:
    try:
        research.post(f"/int/runs/{run_id}/progress", {"stage": stage, "percent": percent, "message": message})
    except RpcError:
        pass


def _result(run_id: str, status: str, result: Any = None, metrics: Any = None, error: Any = None,
            data_version: Optional[str] = None, data_source: Optional[str] = None) -> None:
    try:
        research.post(f"/int/runs/{run_id}/result", {
            "status": status, "result": result, "metrics": metrics, "error": error,
            "data_version": data_version, "data_source": data_source,
        })
    except RpcError:
        pass


def _cancel_requested(run_id: str) -> bool:
    try:
        return bool(research.get(f"/int/runs/{run_id}/cancel-requested"))
    except RpcError:
        return False


def _fetch_bars(symbols: list[str], start: str, end: str, warmup_days: int) -> dict:
    # large pools (e.g. HS300 factor universes) cold-fetch slowly under the global
    # akshare throttle — allow up to 10 minutes; results are cached market-side.
    return market.post("/int/daily-range", {
        "symbols": symbols, "start": start, "end": end, "warmup_days": warmup_days,
    }, timeout=600.0)


def _run_job(job: dict) -> None:
    run_id = job["run_id"]
    try:
        if _cancel_requested(run_id):
            _result(run_id, "cancelled")
            return
        if job["kind"] == "backtest":
            dates = job["dates"]
            if not dates:
                _result(run_id, "failed", error="样本区间内无交易日")
                return
            start, end = dates[0], dates[-1]
            _progress(run_id, "loading_data", 20, f"从行情服务加载 {len(job['symbols'])} 个标的")
            payload = _fetch_bars(job["symbols"], start, end, job.get("warmup_days", 260))
            benchmark = payload.get("benchmark") or []
            if _cancel_requested(run_id):
                _result(run_id, "cancelled")
                return
            _progress(run_id, "running", 45, "沙箱执行策略逐日回放")
            result = run_in_sandbox({
                "kind": "backtest", "code": job["code"], "params": job["params"],
                "data": payload["data"], "benchmark": benchmark,
                "market": job["market"], "symbols": job["symbols"], "dates": dates,
            })
            if _cancel_requested(run_id):
                _result(run_id, "cancelled")
                return
            _progress(run_id, "calculating", 80, "计算绩效指标")
            _progress(run_id, "archiving", 95, "归档结果")
            _result(run_id, "succeeded", result=result, metrics=result.get("metrics"),
                    data_version=payload.get("data_version"), data_source=payload.get("data_source"))
        elif job["kind"] == "factor":
            _progress(run_id, "loading_data", 25, "加载样本池行情")
            payload = _fetch_bars(job["symbols"], job.get("period_start") or "2018-01-01",
                                  job.get("period_end") or "2026-12-31", 130)
            _progress(run_id, "running", 55, "计算因子值与 IC")
            result = run_in_sandbox({
                "kind": "factor", "code": job["code"], "code_type": job.get("code_type") or "formula",
                "params": job["params"]["analysis"] if "analysis" in job["params"] else job["params"],
                "bars_by_symbol": payload["data"], "instrument_names": payload.get("names", {}),
            })
            _progress(run_id, "archiving", 90, "归档分析结果")
            _result(run_id, "succeeded", result=result, data_version=payload.get("data_version"),
                    data_source=payload.get("data_source"))
        else:
            _result(run_id, "failed", error=f"未知任务类型 {job['kind']}")
    except Exception as e:
        _result(run_id, "failed", error=f"{type(e).__name__}: {e}")


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT_EXECUTION, log_level="warning")
