"""Agent 编排器：受理对话运行、LLM 调用、意图解析、审批、事件投影、取消。

事件模式与 runs.py 保持一致：run.event_seq 递增，事件列表存 run.events。
execution_mode 支持 thread（生产）与 inline（测试确定性）。
"""
from __future__ import annotations

import json
import re
import threading
from datetime import timezone
import uuid
from typing import Any

from sqlalchemy.orm import Session

from app.models import (
    AgentRunModel,
    ApprovalModel,
    AssetModel,
    ConversationArtifactModel,
    ConversationModel,
    MessageModel,
    utcnow,
)
from app.services.validator import validate_factor_code, validate_strategy_code

TERMINAL_STATUSES = {"succeeded", "failed", "cancelled"}
ACTIVE_RUN_STATUSES = {"running", "waiting_approval"}

execution_mode = "thread"


def new_agent_run_id() -> str:
    return uuid.uuid4().hex


# ---------------------------------------------------------------------------
# 受理
# ---------------------------------------------------------------------------


def accept_run(
    session: Session,
    *,
    conversation: ConversationModel,
    user_id: int,
    input_text: str,
    model: str | None = None,
    reasoning_effort: str | None = None,
    approval_mode: str = "manual",
    run_kind: str = "chat",
    context: dict[str, Any] | None = None,
) -> tuple[AgentRunModel, MessageModel, MessageModel]:
    """原子创建：user 输入消息 + assistant 占位消息 + AgentRun(running)。"""
    run = AgentRunModel(
        id=new_agent_run_id(),
        conversation_id=conversation.id,
        user_id=user_id,
        kind=run_kind,
        status="running",
        input=input_text,
        model=model,
        reasoning_effort=reasoning_effort,
        approval_mode=approval_mode,
        context=context or {},
    )
    user_msg = MessageModel(
        conversation_id=conversation.id, user_id=user_id, role="user", content=input_text
    )
    assistant_msg = MessageModel(
        conversation_id=conversation.id,
        user_id=user_id,
        role="assistant",
        content="",
        run_id=run.id,
        status="running",
    )
    session.add_all([run, user_msg, assistant_msg])
    session.commit()
    return run, user_msg, assistant_msg


def start_agent_run(run_id: str) -> None:
    if execution_mode == "inline":
        execute_agent_run(run_id)
        return
    threading.Thread(target=execute_agent_run, args=(run_id,), daemon=True).start()


# ---------------------------------------------------------------------------
# 事件
# ---------------------------------------------------------------------------


def append_event(session: Session, run: AgentRunModel, event_type: str, data: Any) -> int:
    run.event_seq += 1
    events = list(run.events or [])
    events.append({"seq": run.event_seq, "type": event_type, "data": data})
    run.events = events
    session.commit()
    return run.event_seq


def _finish(session: Session, run: AgentRunModel, status: str, error: str | None = None) -> None:
    if run.status in TERMINAL_STATUSES:
        return
    run.status = status
    run.error = error
    run.finished_at = utcnow()
    append_event(session, run, "run_terminal", {"status": status, "error": error})
    _persist_parts(session, run)
    # 终态通知 + 失败回退对话算力扣减（流水可核对）
    from app.services import notify as notify_service
    from app.services import wallet as wallet_service

    title = {"succeeded": "对话任务完成", "failed": "对话任务失败",
             "cancelled": "对话任务已取消"}.get(status, f"对话任务{status}")
    notify_service.notify_task_terminal(
        session, run.user_id, "task", title,
        f"运行 {run.id} 状态 {status}" + (f"：{error}" if error else ""),
    )
    if status == "failed":
        wallet_service.refund(session, run.user_id, "chat", run.id)
    session.commit()


# ---------------------------------------------------------------------------
# 部件投影
# ---------------------------------------------------------------------------


def _new_part_id() -> str:
    return uuid.uuid4().hex[:12]


def emit_text_part(session: Session, run: AgentRunModel, text: str) -> str:
    part_id = _new_part_id()
    append_event(session, run, "part_created", {"part_id": part_id, "kind": "text"})
    append_event(session, run, "part_appended", {"part_id": part_id, "text": text})
    return part_id


def emit_activity_part(session: Session, run: AgentRunModel, category: str, message: str) -> str:
    part_id = _new_part_id()
    append_event(
        session,
        run,
        "part_created",
        {"part_id": part_id, "kind": "activity", "category": category, "message": message},
    )
    append_event(session, run, "part_updated", {"part_id": part_id, "status": "done"})
    return part_id


def emit_card_part(session: Session, run: AgentRunModel, category: str, data: dict) -> str:
    part_id = _new_part_id()
    append_event(
        session,
        run,
        "part_created",
        {"part_id": part_id, "kind": "card", "category": category, "status": "done"},
    )
    append_event(session, run, "part_updated", {"part_id": part_id, "data": data})
    return part_id


def parts_snapshot(events: list[dict[str, Any]], terminal_status: str | None = None) -> list[dict]:
    """由事件流构建部件快照（消息投影终态）。"""
    order: list[str] = []
    parts: dict[str, dict[str, Any]] = {}
    for ev in events or []:
        etype, data = ev["type"], ev.get("data") or {}
        if etype == "part_created":
            pid = data["part_id"]
            if pid in parts:  # 创建按 ID 去重
                continue
            order.append(pid)
            parts[pid] = {
                "id": pid,
                "kind": data.get("kind", "text"),
                "category": data.get("category"),
                "status": data.get("status", "running"),
                "message": data.get("message", ""),
                "text": "",
                "data": None,
            }
        elif etype == "part_appended":
            p = parts.get(data["part_id"])
            if p is not None:
                p["text"] += data.get("text", "")
        elif etype == "part_updated":
            p = parts.get(data["part_id"])
            if p is not None:
                if "status" in data:
                    p["status"] = data["status"]
                if "data" in data:
                    p["data"] = data["data"]
                if "message" in data:
                    p["message"] = data["message"]
    if terminal_status:
        for p in parts.values():  # 终态收敛仍在执行中的部件
            if p["status"] == "running":
                p["status"] = "done" if terminal_status == "succeeded" else terminal_status
    return [parts[pid] for pid in order]


def _persist_parts(session: Session, run: AgentRunModel) -> None:
    msg = (
        session.query(MessageModel)
        .filter(MessageModel.run_id == run.id, MessageModel.role == "assistant")
        .first()
    )
    if msg is not None:
        msg.parts = parts_snapshot(run.events, run.status)
        msg.status = run.status
        session.commit()


# ---------------------------------------------------------------------------
# 意图与草稿
# ---------------------------------------------------------------------------

_FENCE_RE = re.compile(r"```[a-zA-Z]*\n(.*?)```", re.S)


def extract_code(text: str) -> str:
    m = _FENCE_RE.search(text or "")
    return (m.group(1) if m else text or "").strip()


def parse_intent(input_text: str, run_kind: str, context: dict[str, Any]) -> str:
    if run_kind == "transcribe":
        return "transcribe"
    if context.get("pending_intent") and run_kind == "chat" and context.get("kind") == "transcribe":
        return "transcribe_confirm"
    t = input_text or ""
    if "回测" in t:
        return "backtest"
    if "修复" in t:
        return "fix"
    if "策略" in t:
        return "strategy_create"
    if "因子" in t:
        return "factor_create"
    return "text"


def _strategy_name(input_text: str) -> str:
    m = re.search(r"策略名[称字]?[：:为]?\s*([^\s，。,]+)", input_text or "")
    return m.group(1) if m else "AI 生成策略"


def _active_strategy_id(session: Session, run: AgentRunModel, conversation: ConversationModel) -> int | None:
    for ctx in (run.context or {}, conversation.context or {}):
        sid = ctx.get("active_strategy_id")
        if sid:
            return int(sid)
    return None


def _create_asset(
    session: Session, kind: str, user_id: int, *, name: str, market: str,
    description: str = "", code: str = "", code_type: str | None = None,
) -> AssetModel:
    asset = AssetModel(
        kind=kind,
        user_id=user_id,
        name=name or f"AI 生成{kind}",
        description=description,
        market=market if market in ("stock", "futures") else "stock",
        reference_market=market if market in ("stock", "futures") else None,
        code=code,
        code_type=code_type if kind == "factor" else None,
        parameters={"backtest": {}, "strategy": {}},
    )
    session.add(asset)
    session.commit()
    return asset


def _link_artifact(session: Session, conversation: ConversationModel, user_id: int, asset: AssetModel) -> None:
    session.add(
        ConversationArtifactModel(
            conversation_id=conversation.id, user_id=user_id, asset_id=asset.id, kind=asset.kind
        )
    )
    session.commit()


# ---------------------------------------------------------------------------
# 审批
# ---------------------------------------------------------------------------


def create_approval(
    session: Session,
    run: AgentRunModel,
    kind: str,
    payload: dict[str, Any],
    validation: dict[str, Any],
) -> ApprovalModel:
    approval = ApprovalModel(
        run_id=run.id, user_id=run.user_id, kind=kind, payload=payload, validation=validation
    )
    session.add(approval)
    session.commit()
    append_event(
        session,
        run,
        "approval_created",
        {
            "approval_id": approval.id,
            "kind": kind,
            "name": payload.get("name"),
            "market": payload.get("market"),
            "expires_at": approval.expires_at.isoformat(),
        },
    )
    return approval


def resolve_approval(
    session: Session, run: AgentRunModel, approval: ApprovalModel, decision: str
) -> tuple[str, ApprovalModel]:
    """返回 (结果状态, 审批)。幂等：已决定返回已记录决定；过期/运行态变更 → conflict 由路由抛出。"""
    if approval.status in ("approved", "rejected"):
        return "already_decided", approval
    if utcnow() >= _aware(approval.expires_at):
        raise TimeoutError("approval_expired")
    if run.status != "waiting_approval":
        raise ValueError("run_not_waiting")
    conversation = session.get(ConversationModel, run.conversation_id)
    approval.status = decision
    approval.decision = decision
    approval.decided_at = utcnow()
    if decision == "rejected":
        session.commit()
        _finish(session, run, "failed", "approval_rejected")
        return "rejected", approval
    # approved：执行入库
    payload = approval.payload or {}
    if approval.kind == "fix_apply":
        asset = session.get(AssetModel, int(payload["target_asset_id"]))
        asset.code = payload["code"]
        session.commit()
    else:
        asset = _create_asset(
            session,
            "strategy" if approval.kind == "strategy_create" else "factor",
            run.user_id,
            name=payload.get("name") or "AI 生成策略",
            market=payload.get("market") or "stock",
            description=payload.get("description") or "",
            code=payload.get("code") or "",
            code_type="formula" if approval.kind == "factor_create" else None,
        )
    _link_artifact(session, conversation, run.user_id, asset)
    append_event(
        session, run, "artifact_created", {"asset_id": asset.id, "kind": asset.kind, "name": asset.name}
    )
    emit_card_part(
        session, run, "artifact", {"asset_id": asset.id, "kind": asset.kind, "name": asset.name}
    )
    session.commit()
    _finish(session, run, "succeeded")
    return "approved", approval


# ---------------------------------------------------------------------------
# 执行
# ---------------------------------------------------------------------------


def _resolve_skill_id(run: AgentRunModel) -> str | None:
    from app.services.skills import find_skill

    sid = (run.context or {}).get("skill_id")
    if sid and find_skill(str(sid)):
        return str(sid)
    m = re.match(r"^/([a-z0-9-]+)", (run.input or "").strip())
    if m and find_skill(m.group(1)):
        return m.group(1)
    return None


def _handle_skill_run(
    session: Session, run: AgentRunModel, conversation: ConversationModel, skill_id: str
) -> None:
    """创建 SkillRun → 沙箱执行 → SSE 事件 + 结果卡片（文件清单与下载地址）。"""
    from app.services import skill_runner
    from app.services.skills import skill_snapshot_dict

    emit_activity_part(session, run, "skill", f"加载技能 {skill_id}")
    run_model = skill_runner.run_skill(
        session,
        skill_id,
        user_id=run.user_id,
        conversation_id=run.conversation_id,
        chat_run_id=run.id,
    )
    append_event(
        session,
        run,
        "skill_run_created",
        {"run_id": run_model.run_id, "skill_id": skill_id, "sandbox_id": run_model.sandbox_id, "status": run_model.status},
    )
    snapshot = skill_snapshot_dict(run_model)
    append_event(
        session,
        run,
        "skill_run_terminal",
        {
            "run_id": run_model.run_id,
            "status": run_model.status,
            "exit_code": run_model.exit_code,
            "validation_status": run_model.validation_status,
        },
    )
    emit_card_part(session, run, "skill_run", snapshot)
    emit_text_part(
        session,
        run,
        f"技能 {skill_id} 执行完成：status={run_model.status}, exit_code={run_model.exit_code}, validation={run_model.validation_status}。",
    )
    _ = conversation


def execute_agent_run(run_id: str) -> None:
    from app.db import get_session
    from app.llm.factory import get_llm_client

    session = get_session()
    try:
        run = session.get(AgentRunModel, run_id)
        if run is None or run.status != "running":
            return
        conversation = session.get(ConversationModel, run.conversation_id)

        emit_activity_part(session, run, "thinking", "正在理解请求")

        if run.cancel_requested:
            _finish(session, run, "cancelled")
            return

        # QuantSkill：skill_id 上下文或 /skill-name 前缀输入 → 直接执行技能
        skill_id = _resolve_skill_id(run)
        if skill_id:
            _handle_skill_run(session, run, conversation, skill_id)
            if run.status == "waiting_approval":
                return
            _finish(session, run, "succeeded")
            return

        # LLM 调用
        try:
            llm_resp = get_llm_client().complete(
                [
                    {"role": "system", "content": "你是量化研究助手。"},
                    {"role": "user", "content": run.input},
                ],
                model=run.model,
            )
        except Exception as exc:
            _finish(session, run, "failed", f"LLM 调用失败: {exc}")
            return

        if run.cancel_requested:  # 已生成内容保留，不再产生副作用
            _finish(session, run, "cancelled")
            return

        intent = parse_intent(run.input, run.kind, {**run.context, **(conversation.context or {})})
        emit_activity_part(session, run, "intent", f"识别意图: {intent}")

        try:
            if intent == "transcribe":
                _handle_transcribe(session, run, conversation, llm_resp.text)
            elif intent == "transcribe_confirm":
                _handle_transcribe_confirm(session, run, conversation, llm_resp.text)
            elif intent == "backtest":
                _handle_backtest(session, run, conversation)
            elif intent == "fix":
                _handle_generate(session, run, conversation, llm_resp.text, kind="fix_apply")
            elif intent == "strategy_create":
                _handle_generate(session, run, conversation, llm_resp.text, kind="strategy_create")
            elif intent == "factor_create":
                _handle_generate(session, run, conversation, llm_resp.text, kind="factor_create")
            else:
                emit_text_part(session, run, llm_resp.text)
        except Exception as exc:
            _finish(session, run, "failed", f"编排执行异常: {exc}")
            return
        if run.status == "waiting_approval":
            return  # 等待审批：不发终态，由 resolve/cancel 收敛
        _finish(session, run, "succeeded")
    except Exception as exc:  # 兜底
        try:
            run = session.get(AgentRunModel, run_id)
            if run is not None:
                _finish(session, run, "failed", f"执行异常: {exc}")
        finally:
            session.close()
        return
    finally:
        session.close()


def _handle_transcribe(
    session: Session, run: AgentRunModel, conversation: ConversationModel, llm_text: str
) -> None:
    """首次转写：提取意图，缺失项进追问卡片；来源记录进会话上下文。"""
    try:
        intent_data = json.loads(llm_text.split("\n")[0])
    except (ValueError, IndexError):
        intent_data = {"intent": "transcribe", "missing": ["source_platform", "symbols"]}
    ctx = dict(conversation.context or {})
    ctx.update(
        {
            "kind": "transcribe",
            "pending_intent": intent_data,
            "source_platform": (run.context or {}).get("source_platform") or intent_data.get("source_platform"),
            "source_code_hash": (run.context or {}).get("source_code_hash"),
        }
    )
    conversation.context = ctx
    session.commit()
    emit_card_part(
        session,
        run,
        "intent",
        {"intent": "transcribe", "missing": intent_data.get("missing") or [], "confirm_hint": intent_data.get("confirm_hint")},
    )
    emit_text_part(
        session,
        run,
        intent_data.get("confirm_hint") or "请补充缺失信息后回复确认，我将生成策略草稿。",
    )


def _handle_transcribe_confirm(
    session: Session, run: AgentRunModel, conversation: ConversationModel, llm_text: str
) -> None:
    """确认后：生成策略草稿，走审批/自动流程。"""
    ctx = dict(conversation.context or {})
    ctx.pop("pending_intent", None)  # 确认即消费
    conversation.context = ctx
    session.commit()
    emit_text_part(session, run, "已收到确认，正在生成策略草稿。")
    _handle_generate(session, run, conversation, llm_text, kind="strategy_create")


def _handle_backtest(
    session: Session, run: AgentRunModel, conversation: ConversationModel
) -> None:
    from app.api.routes_runs import _default_backtest_params
    from app.models import AssetModel as A
    from app.services import runs as runs_service

    sid = _active_strategy_id(session, run, conversation)
    if sid is None:
        emit_text_part(session, run, "请先指定要回测的策略（活动策略）。")
        return
    asset = session.get(A, sid)
    if asset is None or asset.kind != "strategy":
        emit_text_part(session, run, "活动策略不存在，无法回测。")
        return
    params = _default_backtest_params(asset)
    bt_run = runs_service.create_run(
        session, "strategy", asset.id, run.user_id, asset.market, asset.code or "", None, params
    )
    runs_service.start_run(bt_run.id)
    emit_card_part(
        session,
        run,
        "backtest",
        {"run_id": bt_run.id, "strategy_id": asset.id, "status": bt_run.status},
    )
    append_event(
        session,
        run,
        "run_created",
        {"run_id": bt_run.id, "kind": "backtest", "strategy_id": asset.id},
    )


def _handle_generate(
    session: Session,
    run: AgentRunModel,
    conversation: ConversationModel,
    llm_text: str,
    kind: str,
) -> None:
    """生成草稿 → 校验 → auto 直接入库；manual 创建审批并置 waiting_approval。"""
    code = extract_code(llm_text)
    if kind == "factor_create":
        validation = validate_factor_code(code, "python", "stock")
        name = "AI 生成因子"
        market = "stock"
    else:
        market = (run.context or {}).get("market") or (conversation.context or {}).get("market") or "stock"
        validation = validate_strategy_code(code, market)
        name = _strategy_name(run.input) if kind == "strategy_create" else "AI 修复策略"
    emit_activity_part(
        session, run, "validate", "校验通过" if validation.get("ok") else f"校验问题 {len(validation.get('errors') or [])} 项"
    )

    payload = {
        "code": code,
        "name": name,
        "market": market,
        "description": run.input[:200],
        "code_hash": validation.get("code_hash"),
    }
    if kind == "fix_apply":
        sid = _active_strategy_id(session, run, conversation)
        payload["target_asset_id"] = sid

    if run.approval_mode == "auto" and validation.get("ok"):
        if kind == "fix_apply":
            asset = session.get(AssetModel, int(payload["target_asset_id"]))
            asset.code = code
            session.commit()
        else:
            asset = _create_asset(
                session,
                "strategy" if kind == "strategy_create" else "factor",
                run.user_id,
                name=name, market=market, description=payload["description"],
                code=code, code_type="formula" if kind == "factor_create" else None,
            )
        _link_artifact(session, conversation, run.user_id, asset)
        append_event(
            session, run, "artifact_created", {"asset_id": asset.id, "kind": asset.kind, "name": asset.name}
        )
        emit_card_part(session, run, "artifact", {"asset_id": asset.id, "kind": asset.kind, "name": asset.name})
        return

    # manual（或校验失败也交由人工确认）
    approval = create_approval(session, run, kind, payload, validation)
    emit_card_part(
        session,
        run,
        "approval",
        {"approval_id": approval.id, "kind": kind, "name": name, "market": market,
         "validation": validation, "expires_at": approval.expires_at.isoformat()},
    )
    run.status = "waiting_approval"
    session.commit()


# ---------------------------------------------------------------------------
# 取消
# ---------------------------------------------------------------------------


def request_agent_cancel(session: Session, run: AgentRunModel) -> AgentRunModel:
    """取消请求：运行中/等待审批 → cancelled（已生成内容保留）；终态保持。"""
    if run.status in TERMINAL_STATUSES:
        return run
    run.cancel_requested = True
    run.status = "cancelled"
    run.finished_at = utcnow()
    append_event(session, run, "run_terminal", {"status": "cancelled", "error": None})
    _persist_parts(session, run)
    session.commit()
    return run


def _aware(dt: Any) -> Any:
    # SQLite 读回 naive datetime，统一为 aware 再比较
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def approval_expired(approval: ApprovalModel) -> bool:
    return utcnow() >= _aware(approval.expires_at)
