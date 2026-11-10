"""运行服务：受理、快照冻结、后台执行线程、事件序号、取消收敛。"""
from __future__ import annotations

import subprocess
import sys
import threading
import uuid
from typing import Any, Callable

from sqlalchemy.orm import Session

from app.models import RunModel, RunResultModel, utcnow

from app.models.enums import TERMINAL_STATUSES  # 单一来源：app/models/enums.py
from app.services import terminal

# 测试可切换 inline 同步执行，保证确定性。
execution_mode = "thread"


def new_run_id() -> str:
    return uuid.uuid4().hex


def create_run(
    session: Session,
    kind: str,
    asset_id: int,
    user_id: int,
    market: str,
    code: str,
    code_type: str | None,
    params: dict[str, Any],
) -> RunModel:
    run = RunModel(
        id=new_run_id(),
        kind=kind,
        asset_id=asset_id,
        user_id=user_id,
        market=market,
        status="queued",
        event_seq=0,
        cancel_requested=False,
        progress=0,
        params=params,
        code=code,
        code_type=code_type,
    )
    session.add(run)
    session.commit()
    return run


def append_event(session: Session, run: RunModel, event_type: str, data: Any) -> int:
    run.event_seq += 1
    events = list(run.events or [])
    events.append({"seq": run.event_seq, "type": event_type, "data": data})
    run.events = events
    session.commit()
    return run.event_seq


def _finish(session: Session, run_id: str, status: str, error: str | None, progress: int) -> None:
    run = session.get(RunModel, run_id)
    if run is None:
        return
    # 终态收敛单一入口（含 terminal 事件、通知、失败退款）；已终态幂等保持。
    terminal.finalize_run(session, run, status, error=error, progress=progress)


def execute_run(run_id: str) -> None:
    """引擎执行（可在后台线程或 inline 模式调用）。"""
    from app.db import get_session
    from app.engine.backtest import execute_backtest_safe
    from app.engine.factor_analysis import execute_factor_safe

    session = get_session()
    try:
        run = session.get(RunModel, run_id)
        if run is None or run.status != "queued":
            return
        if run.cancel_requested:
            terminal.finalize_run(session, run, "cancelled")
            return
        run.status = "running"
        run.started_at = utcnow()
        append_event(session, run, "progress", {"progress": 10, "message": "开始执行"})

        if run.cancel_requested:
            _finish(session, run_id, "cancelled", None, run.progress)
            return

        if run.kind == "strategy":
            # 子进程隔离执行（超时 → failed；TODO: 网络与文件系统限制）
            from app.engine.backtest import execute_backtest

            try:
                result = execute_backtest(run.code, run.params, run.market, timeout=120.0)
                output = {"ok": True, "result": result}
            except subprocess.TimeoutExpired:
                output = {"ok": False, "error": "策略执行超时"}
            except Exception as exc:
                output = {"ok": False, "error": str(exc)}
        elif execution_mode == "thread":
            # 生产模式：因子分析用户代码子进程隔离，不在 API 进程内 import 用户代码
            import json as _json
            from pathlib import Path as _Path

            from app.engine.sandbox_limits import BACKTEST_CPU_SECONDS, make_preexec_fn

            payload = _json.dumps(
                {
                    "code": run.code,
                    "code_type": run.code_type or "formula",
                    "params": run.params,
                    "market": run.market,
                },
                ensure_ascii=False,
            )
            api_root = str(_Path(__file__).resolve().parents[2])
            try:
                proc = subprocess.run(  # noqa: S603
                    [sys.executable, "-m", "app.engine.factor_runner"],
                    input=payload,
                    capture_output=True,
                    text=True,
                    timeout=120.0,
                    cwd=api_root,
                    preexec_fn=make_preexec_fn(BACKTEST_CPU_SECONDS),
                )
                lines = [ln for ln in proc.stdout.strip().splitlines() if ln.strip()]
                output = _json.loads(lines[-1]) if lines else {"ok": False, "error": "因子分析无输出"}
            except subprocess.TimeoutExpired:
                output = {"ok": False, "error": "因子分析执行超时"}
            except Exception as exc:
                output = {"ok": False, "error": str(exc)}
        else:
            # inline（测试确定性）：进程内直执行
            output = execute_factor_safe(
                run.code, run.code_type or "formula", run.params, run.market
            )
        if run.cancel_requested:
            # 运行中收到取消请求：结果仍归档，状态由查询收敛为 cancelled。
            pass
        if not output.get("ok"):
            _finish(session, run_id, "failed", output.get("error"), 100)
            return
        session.add(
            RunResultModel(run_id=run_id, user_id=run.user_id, result=output["result"])
        )
        _finish(session, run_id, "cancelled" if run.cancel_requested else "succeeded", None, 100)
    except Exception as exc:  # 引擎/沙箱崩溃 → failed，不展示为零收益成功
        _finish(session, run_id, "failed", f"执行异常: {exc}", 100)
    finally:
        session.close()


def start_run(run_id: str) -> None:
    if execution_mode == "inline":
        execute_run(run_id)
        return
    t = threading.Thread(target=execute_run, args=(run_id,), daemon=True)
    t.start()


def request_cancel(session: Session, run: RunModel) -> RunModel:
    """取消请求：未开始 → cancelled；运行中 → cancelling（以查询收敛）；终态 → 保持。"""
    if run.status in TERMINAL_STATUSES:
        return run
    run.cancel_requested = True
    if run.status == "queued":
        # 取消请求不触发终态通知（与既有行为一致）
        terminal.finalize_run(session, run, "cancelled", notify=False)
    elif run.status == "running":
        run.status = "cancelling"
        append_event(session, run, "progress", {"progress": run.progress, "message": "取消请求已受理"})
    session.commit()
    return run


def run_summary(run: RunModel) -> dict[str, Any]:
    return {
        "id": run.id,
        "kind": run.kind,
        "asset_id": run.asset_id,
        "strategy_id": run.asset_id if run.kind == "strategy" else None,
        "factor_id": run.asset_id if run.kind == "factor" else None,
        "market": run.market,
        "status": run.status,
        "event_seq": run.event_seq,
        "cancel_requested": run.cancel_requested,
        "params": run.params,
        "progress": run.progress,
        "error": run.error,
        "created_at": run.created_at.isoformat(),
        "started_at": run.started_at.isoformat() if run.started_at else None,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
    }


def strategy_run_detail(session: Session, run: RunModel) -> dict[str, Any]:
    detail = run_summary(run)
    detail.update(
        {
            "code": run.code,
            "parameters": run.params,
            "code_type": run.code_type,
        }
    )
    result_row = session.get(RunResultModel, run.id)
    if result_row is not None:
        r = result_row.result or {}
        detail.update(
            {
                "equity": r.get("equity", []),
                "trades": r.get("trades", []),
                "account_summary": r.get("account_summary"),
                "symbol_performance": r.get("symbol_performance", []),
                "log": r.get("log", ""),
                "metrics": r.get("metrics", {}),
                "benchmark": r.get("benchmark", []),
                "performance_preview": {
                    "total_return": (r.get("metrics") or {}).get("total_return"),
                    "final_equity": (r.get("metrics") or {}).get("final_equity"),
                },
            }
        )
    return detail


def factor_run_detail(session: Session, run: RunModel) -> dict[str, Any]:
    detail = run_summary(run)
    detail.update(
        {
            "code": run.code,
            "code_type": run.code_type,
            "parameters": run.params,
        }
    )
    result_row = session.get(RunResultModel, run.id)
    if result_row is not None:
        r = result_row.result or {}
        fd = r.get("factor_data", {})
        detail.update(
            {
                "factor_data": fd,
                "group_return": r.get("group_return", []),
                "last_date_top_factor": r.get("last_date_top_factor", []),
                "return_chart": {
                    "group_curve": r.get("group_curve", []),
                    "long_short_curve": r.get("long_short_curve", []),
                },
                "ic_charts": {
                    "ic_series": r.get("ic_series", []),
                    "ic_distribution": r.get("ic_distribution", []),
                    "ic_decay": r.get("ic_decay", []),
                    "ic_autocorr": r.get("ic_autocorr"),
                },
            }
        )
    return detail
