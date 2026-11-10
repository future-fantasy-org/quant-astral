"""执行域路由：回测/因子分析运行、SSE、取消、运行历史、CSV/PDF 导出。"""
from __future__ import annotations

import csv
import io
from typing import Any

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.auth import check_ownership, require_user
from app.core.envelope import ApiError, Page, ok, page_params
from app.core.idempotency import check_idempotency, request_fingerprint, save_idempotency
from app.core.sse import event_stream, parse_last_event_id
from app.db import get_session
from app.models import AssetModel, AssetVersionModel, RunModel
from app.services import runs as runs_service
from app.services.pdf_report import build_backtest_report

router = APIRouter()


def _load_run(session: Session, run_id: str, user_id: int) -> RunModel:
    run = session.get(RunModel, run_id)
    if run is None:
        raise ApiError("not_found", "运行不存在")
    check_ownership(run.user_id, user_id)
    return run


def _require_key(idempotency_key: str | None) -> str:
    if not idempotency_key or not idempotency_key.strip():
        raise ApiError("invalid_param", "缺少 Idempotency-Key 请求头")
    return idempotency_key.strip()


def _submit_run(
    session: Session,
    kind: str,
    asset_id: int,
    user_id: int,
    path: str,
    idempotency_key: str | None,
    body: dict[str, Any] | None,
    params: dict[str, Any],
    code: str,
    code_type: str | None,
    market: str,
) -> Response:
    key = _require_key(idempotency_key)
    fp = request_fingerprint("POST", path, body or {})
    existing = check_idempotency(key, fp)
    if existing is not None:
        return JSONResponse(content=ok(existing), status_code=200)
    # 受理点算力扣减：回测 10 / 因子分析 10；余额不足 → quota_exceeded，任务不受理
    from app.core import audit as audit_service
    from app.services import wallet as wallet_service

    wallet_service.charge(session, user_id, "backtest" if kind == "strategy" else "analysis")
    run = runs_service.create_run(
        session, kind, asset_id, user_id, market, code, code_type, params
    )
    payload = {"id": run.id, "status": run.status, "params": run.params}
    save_idempotency(key, fp, payload)
    audit_service.audit(session, "run", "submit", user_id,
                        {"run_id": run.id, "kind": kind, "asset_id": asset_id})
    session.commit()
    runs_service.start_run(run.id)
    return JSONResponse(content=ok(payload), status_code=201)


def _default_backtest_params(asset: AssetModel) -> dict[str, Any]:
    params = dict((asset.parameters or {}).get("backtest") or {})
    params.setdefault("engine", "real")
    params.setdefault("market", asset.market)
    params.setdefault("reference_market", asset.reference_market or asset.market)
    params.setdefault("init_balance", 1_000_000)
    params.setdefault("frequency", "1d")
    params.setdefault("commission_rate", 1.0)
    params.setdefault("slippage", 0.0)
    params.setdefault("period_start", "20230101")
    params.setdefault("period_end", "20251231")
    params.setdefault("standard_symbol", "上证指数")
    return params


def _default_analysis_params(asset: AssetModel) -> dict[str, Any]:
    params = dict((asset.parameters or {}).get("analysis") or (asset.parameters or {}).get("backtest") or {})
    params.setdefault("period_start", "20240101")
    params.setdefault("period_end", "20241231")
    params.setdefault("adjustment_cycle", 5)
    params.setdefault("group_number", 5)
    params.setdefault("factor_direction", 1)
    params.setdefault("stock_pool", "沪深300")
    params.setdefault("market_type", None)
    return params


# ---------------------------------------------------------------------------
# 策略回测
# ---------------------------------------------------------------------------


@router.post("/strategy/run-backtest/{strategy_id}")
def submit_backtest(
    strategy_id: int,
    request: Request,
    body: dict[str, Any] | None = None,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
):
    asset = session.get(AssetModel, strategy_id)
    if asset is None or asset.kind != "strategy":
        raise ApiError("not_found", "策略不存在")
    check_ownership(asset.user_id, user_id)
    params = _default_backtest_params(asset)
    if body and isinstance(body.get("params"), dict):
        params.update(body["params"])
    return _submit_run(
        session, "strategy", asset.id, user_id,
        f"/strategy/run-backtest/{strategy_id}", idempotency_key, body,
        params=params, code=asset.code or "", code_type=None, market=asset.market,
    )


@router.get("/strategy/runs/{strategy_id}")
def list_strategy_runs(
    strategy_id: int,
    offset: int = 0,
    limit: int = 20,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    offset, limit = page_params(offset, limit)
    asset = session.get(AssetModel, strategy_id)
    if asset is None or asset.kind != "strategy":
        raise ApiError("not_found", "策略不存在")
    check_ownership(asset.user_id, user_id)
    total = session.scalar(
        select(func.count()).select_from(RunModel).where(
            RunModel.kind == "strategy", RunModel.asset_id == strategy_id, RunModel.user_id == user_id
        )
    ) or 0
    rows = session.scalars(
        select(RunModel).where(
            RunModel.kind == "strategy", RunModel.asset_id == strategy_id, RunModel.user_id == user_id
        ).order_by(RunModel.created_at.desc(), RunModel.id.desc()).offset(offset).limit(limit)
    ).all()
    return ok(Page(items=[runs_service.run_summary(r) for r in rows], total=total, offset=offset, limit=limit).as_dict())


@router.get("/strategy-runs/{run_id}")
def get_strategy_run(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_run(session, run_id, user_id)
    if run.kind != "strategy":
        raise ApiError("not_found", "运行不存在")
    return ok(runs_service.strategy_run_detail(session, run))


@router.post("/strategy-runs/{run_id}/cancel")
def cancel_strategy_run(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_run(session, run_id, user_id)
    if run.kind != "strategy":
        raise ApiError("not_found", "运行不存在")
    from app.core import audit as audit_service

    audit_service.audit(session, "run", "cancel", user_id, {"run_id": run.id})
    session.commit()
    return ok(runs_service.run_summary(runs_service.request_cancel(session, run)))


@router.get("/strategy-runs/{run_id}/stream")
async def stream_strategy_run(
    request: Request,
    run_id: str,
    after_seq: int | None = None,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
):
    run = _load_run(session, run_id, user_id)
    if run.kind != "strategy":
        raise ApiError("not_found", "运行不存在")
    start = after_seq if after_seq is not None else parse_last_event_id(last_event_id)
    events = list(run.events or [])
    return event_stream_response(events, start)


def event_stream_response(events: list[dict[str, Any]], start: int | None) -> Response:
    from fastapi.responses import StreamingResponse

    async def gen():
        async for chunk in event_stream(events, start):
            yield chunk

    return StreamingResponse(gen(), media_type="text/event-stream")


# ---------------------------------------------------------------------------
# 因子分析
# ---------------------------------------------------------------------------


@router.post("/factor/run-analysis/{factor_id}")
def submit_analysis(
    factor_id: int,
    body: dict[str, Any] | None = None,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
):
    asset = session.get(AssetModel, factor_id)
    if asset is None or asset.kind != "factor":
        raise ApiError("not_found", "因子不存在")
    check_ownership(asset.user_id, user_id)
    params = _default_analysis_params(asset)
    if body and isinstance(body.get("params"), dict):
        params.update(body["params"])
    return _submit_run(
        session, "factor", asset.id, user_id,
        f"/factor/run-analysis/{factor_id}", idempotency_key, body,
        params=params, code=asset.code or "", code_type=asset.code_type or "formula",
        market=asset.market,
    )


@router.get("/factor/runs/{factor_id}")
def list_factor_runs(
    factor_id: int,
    offset: int = 0,
    limit: int = 20,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    offset, limit = page_params(offset, limit)
    asset = session.get(AssetModel, factor_id)
    if asset is None or asset.kind != "factor":
        raise ApiError("not_found", "因子不存在")
    check_ownership(asset.user_id, user_id)
    total = session.scalar(
        select(func.count()).select_from(RunModel).where(
            RunModel.kind == "factor", RunModel.asset_id == factor_id, RunModel.user_id == user_id
        )
    ) or 0
    rows = session.scalars(
        select(RunModel).where(
            RunModel.kind == "factor", RunModel.asset_id == factor_id, RunModel.user_id == user_id
        ).order_by(RunModel.created_at.desc(), RunModel.id.desc()).offset(offset).limit(limit)
    ).all()
    return ok(Page(items=[runs_service.run_summary(r) for r in rows], total=total, offset=offset, limit=limit).as_dict())


@router.get("/factor-runs/{run_id}")
def get_factor_run(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_run(session, run_id, user_id)
    if run.kind != "factor":
        raise ApiError("not_found", "运行不存在")
    return ok(runs_service.factor_run_detail(session, run))


@router.post("/factor-runs/{run_id}/cancel")
def cancel_factor_run(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_run(session, run_id, user_id)
    if run.kind != "factor":
        raise ApiError("not_found", "运行不存在")
    from app.core import audit as audit_service

    audit_service.audit(session, "run", "cancel", user_id, {"run_id": run.id})
    session.commit()
    return ok(runs_service.run_summary(runs_service.request_cancel(session, run)))


@router.get("/factor-runs/{run_id}/stream")
async def stream_factor_run(
    request: Request,
    run_id: str,
    after_seq: int | None = None,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
):
    run = _load_run(session, run_id, user_id)
    if run.kind != "factor":
        raise ApiError("not_found", "运行不存在")
    start = after_seq if after_seq is not None else parse_last_event_id(last_event_id)
    return event_stream_response(list(run.events or []), start)


# ---------------------------------------------------------------------------
# 运行历史（四组分页）
# ---------------------------------------------------------------------------


def _asset_history_page(session: Session, kind: str, user_id: int, offset: int, limit: int):
    offset, limit = page_params(offset, limit)
    assets = session.scalars(
        select(AssetModel).where(AssetModel.kind == kind, AssetModel.user_id == user_id)
        .order_by(AssetModel.updated_at.desc()).offset(offset).limit(limit)
    ).all()
    total = session.scalar(
        select(func.count()).select_from(AssetModel).where(AssetModel.kind == kind, AssetModel.user_id == user_id)
    ) or 0
    items = []
    for a in assets:
        stats = session.execute(
            select(func.count(RunModel.id), func.max(RunModel.created_at)).where(
                RunModel.kind == kind, RunModel.asset_id == a.id
            )
        ).one()
        items.append(
            {
                "id": a.id,
                "name": a.name,
                "market": a.market,
                "reference_market": a.reference_market,
                "run_count": stats[0] or 0,
                "last_run_at": stats[1].isoformat() if stats[1] else None,
            }
        )
    return ok(Page(items=items, total=total, offset=offset, limit=limit).as_dict())


def _asset_runs_page(session: Session, kind: str, asset_id: int, user_id: int, offset: int, limit: int):
    offset, limit = page_params(offset, limit)
    asset = session.get(AssetModel, asset_id)
    if asset is None or asset.kind != kind:
        raise ApiError("not_found", "资产不存在")
    check_ownership(asset.user_id, user_id)
    total = session.scalar(
        select(func.count()).select_from(RunModel).where(
            RunModel.kind == kind, RunModel.asset_id == asset_id, RunModel.user_id == user_id
        )
    ) or 0
    rows = session.scalars(
        select(RunModel).where(
            RunModel.kind == kind, RunModel.asset_id == asset_id, RunModel.user_id == user_id
        ).order_by(RunModel.created_at.desc()).offset(offset).limit(limit)
    ).all()
    summaries = []
    for r in rows:
        s = runs_service.run_summary(r)
        s["period_start"] = (r.params or {}).get("period_start")
        s["period_end"] = (r.params or {}).get("period_end")
        # 关联版本：保存版本时记录了 run_id
        version = session.scalar(
            select(AssetVersionModel).where(AssetVersionModel.run_id == r.id).limit(1)
        )
        s["version"] = (
            {"id": version.id, "version_number": version.version_number, "name": version.name}
            if version is not None
            else None
        )
        # 性能预览：仅成功运行有结果归档；预览与详情不一致以详情为准
        preview = None
        if r.status == "succeeded":
            result_row = session.get(runs_service.RunResultModel, r.id)
            metrics = (result_row.result if result_row is not None else {}).get("metrics") or {}
            preview = {
                "annual_return": metrics.get("annual_return"),
                "max_drawdown": metrics.get("max_drawdown"),
                "total_return": metrics.get("total_return"),
            }
        s["performance_preview"] = preview
        summaries.append(s)
    return ok(Page(items=summaries, total=total, offset=offset, limit=limit).as_dict())


@router.get("/run-history/strategies/page")
def history_strategies(offset: int = 0, limit: int = 20, session: Session = Depends(get_session), user_id: int = Depends(require_user)):
    return _asset_history_page(session, "strategy", user_id, offset, limit)


@router.get("/run-history/strategy-runs/page")
def history_strategy_runs(strategy_id: int, offset: int = 0, limit: int = 20, session: Session = Depends(get_session), user_id: int = Depends(require_user)):
    return _asset_runs_page(session, "strategy", strategy_id, user_id, offset, limit)


@router.get("/run-history/factors/page")
def history_factors(offset: int = 0, limit: int = 20, session: Session = Depends(get_session), user_id: int = Depends(require_user)):
    return _asset_history_page(session, "factor", user_id, offset, limit)


@router.get("/run-history/factor-runs/page")
def history_factor_runs(factor_id: int, offset: int = 0, limit: int = 20, session: Session = Depends(get_session), user_id: int = Depends(require_user)):
    return _asset_runs_page(session, "factor", factor_id, user_id, offset, limit)


# ---------------------------------------------------------------------------
# 导出：CSV（全量）与 PDF（占位报告）
# ---------------------------------------------------------------------------


def _require_result(session: Session, run: RunModel) -> dict[str, Any]:
    from app.models import RunResultModel

    if run.status not in ("succeeded",):
        raise ApiError("insufficient_data", "运行未成功完成，无可导出结果")
    row = session.get(RunResultModel, run.id)
    if row is None:
        raise ApiError("insufficient_data", "结果未归档，无可导出数据")
    return row.result or {}


@router.get("/strategy-runs/{run_id}/trades/export.csv")
def export_trades_csv(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_run(session, run_id, user_id)
    result = _require_result(session, run)
    trades = result.get("trades") or []
    # 全量导出：不受任何搜索/分页参数影响
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(["ts", "symbol", "side", "offset", "price", "qty", "fee", "reason"])
    for t in trades:
        writer.writerow([t.get("ts", ""), t.get("symbol", ""), t.get("side", ""),
                         t.get("offset", ""), t.get("price", 0), t.get("qty", 0),
                         t.get("fee", 0), t.get("reason", "")])
    content = buf.getvalue().encode("utf-8")
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="trades-{run_id}.csv"',
            "X-Total-Rows": str(len(trades)),
        },
    )


@router.get("/strategy-runs/{run_id}/report.pdf")
def export_report_pdf(
    run_id: str,
    session: Session = Depends(get_session),
    user_id: int = Depends(require_user),
):
    run = _load_run(session, run_id, user_id)
    detail = runs_service.strategy_run_detail(session, run)
    if run.status != "succeeded":
        raise ApiError("insufficient_data", "运行未成功完成，无法生成报告")
    pdf = build_backtest_report(detail)
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="report-{run_id}.pdf"'},
    )
