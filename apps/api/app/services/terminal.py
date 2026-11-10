"""终态收敛单一入口：状态写入、终态事件、部件持久化、通知与钱包退款。

行为保持约束（重构自三处就地实现，语义逐一对齐）：
- RunModel（回测/因子）：事件类型 terminal，携带 progress；failed 时按 kind 退款
  （strategy → backtest，factor → analysis）；通知标题带任务域标签（回测/因子分析）。
- AgentRunModel（对话编排）：事件类型 run_terminal；failed 时退款 chat；
  通知标题为「对话任务…」；调用方可注入部件持久化钩子（_persist_parts）。
- notify=False 用于不触发通知的收敛路径（如取消接口）。
"""
from __future__ import annotations

from typing import Any, Callable

from sqlalchemy.orm import Session

from app.models import AgentRunModel, RunModel, utcnow
from app.models.enums import TERMINAL_STATUSES


def _append_event(session: Session, run: Any, event_type: str, data: Any) -> int:
    # 两处 append_event 实现一致（seq 递增 + 列表追加 + commit），按模型复用既有入口。
    if isinstance(run, RunModel):
        from app.services import runs as runs_service

        return runs_service.append_event(session, run, event_type, data)
    from app.services import orchestrator

    return orchestrator.append_event(session, run, event_type, data)


def finalize_run(
    session: Session,
    run: Any,
    status: str,
    error: str | None = None,
    progress: int | None = None,
    notify: bool = True,
    persist: Callable[[Session, Any], None] | None = None,
) -> None:
    """收敛到终态；已终态的 run 保持不变（幂等安全）。"""
    if run.status in TERMINAL_STATUSES:
        return
    run.status = status
    run.error = error
    if progress is not None:
        run.progress = progress
    run.finished_at = utcnow()

    if isinstance(run, RunModel):
        event_type = "terminal"
        data = {"status": run.status, "error": run.error, "progress": run.progress}
        wallet_kind = "backtest" if run.kind == "strategy" else "analysis"
        label = {"strategy": "回测", "factor": "因子分析"}.get(run.kind, run.kind)
        title = {
            "succeeded": f"{label}任务完成",
            "failed": f"{label}任务失败",
            "cancelled": f"{label}任务已取消",
        }.get(status, f"{label}任务{status}")
    else:
        event_type = "run_terminal"
        data = {"status": status, "error": error}
        wallet_kind = "chat"
        title = {
            "succeeded": "对话任务完成",
            "failed": "对话任务失败",
            "cancelled": "对话任务已取消",
        }.get(status, f"对话任务{status}")

    _append_event(session, run, event_type, data)
    if persist is not None:
        persist(session, run)
    if notify:
        # 终态通知 + 失败回退算力扣减（流水可核对）
        from app.services import notify as notify_service
        from app.services import wallet as wallet_service

        notify_service.notify_task_terminal(
            session, run.user_id, "task", title,
            f"运行 {run.id} 状态 {status}" + (f"：{error}" if error else ""),
        )
        if status == "failed":
            wallet_service.refund(session, run.user_id, wallet_kind, run.id)
    session.commit()
