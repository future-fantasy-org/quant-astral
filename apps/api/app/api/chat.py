# 对话路由：会话/消息/反馈/重发/运行/事件 SSE/审批/模型/模板/转写
import asyncio
import json

from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.responses import StreamingResponse

from ..core.auth import require_user
from ..core.errors import ApiError
from ..core.pagination import parse_page
from ..llm import client as llm_client
from ..services import chat as chat_svc
from ..services import orchestrator as orch
from ..services.runs import events_after

router = APIRouter(prefix="/chat", tags=["chat"])

# ---------- 模板目录（契约 §2.4） ----------

TEMPLATES = [
    {"id": "tpl-stock-ma", "group": "策略/股票", "name": "股票双均线", "market": "stock",
     "description": "生成沪深300成分双均线交叉股票策略", "auto_backtest": True,
     "prompt": "帮我生成一个基于均线交叉的股票策略，标的用沪深300成分股，fast=5、slow=20，并回测 2024-2025 年表现"},
    {"id": "tpl-stock-momentum", "group": "策略/股票", "name": "股票动量", "market": "stock",
     "description": "20日动量选股、周度调仓", "prompt": "生成一个动量选股策略：持有 20 日涨幅最高的股票"},
    {"id": "tpl-futures-ma", "group": "策略/期货", "name": "期货均线突破", "market": "futures",
     "description": "螺纹钢主连均线突破多头策略", "auto_backtest": True,
     "prompt": "帮我生成一个期货策略：RB 螺纹钢主连，5 日均线上穿做多、下穿平仓，并回测"},
    {"id": "tpl-etf-rotation", "group": "策略/ETF", "name": "ETF 轮动", "market": "stock",
     "description": "三只 ETF 动量轮动", "prompt": "生成一个 ETF 轮动策略，标的 510300.SH/510050.SH/159915.SZ，持有动量最强的一只"},
    {"id": "tpl-factor-momentum", "group": "因子/A股", "name": "A股动量因子", "prompt": "创建一个 20 日动量因子并做 IC 分组分析"},
    {"id": "tpl-factor-volume", "group": "因子/A股", "name": "量价因子", "prompt": "创建成交量排名因子并分析"},
    {"id": "tpl-factor-futures", "group": "因子/期货", "name": "期货时序因子", "prompt": "为期货主力连续合约创建一个时序动量因子"},
    {"id": "tpl-market-query", "group": "数据查询", "name": "行情快照", "prompt": "查询贵州茅台最新行情"},
    {"id": "tpl-skill-risk", "group": "QuantSkill", "name": "市场风险雷达", "prompt": "/market_risk_radar 跑一下当前市场风险"},
    {"id": "tpl-tool-translate", "group": "常用工具", "name": "策略转写", "prompt": "我要转写一个 vnpy 策略"},
]


@router.get("/templates")
def list_templates():
    return {"items": TEMPLATES}


@router.get("/models")
def list_models():
    return {"items": llm_client.available_models(),
            "reasoning_efforts": ["low", "medium", "high"],
            "approval_modes": ["ask", "auto"]}


# ---------- 会话 ----------

@router.get("/conversations")
def conversations(archived: bool = False, offset: int = 0, limit: int = 20,
                  user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items = chat_svc.list_conversations(user["id"], archived, offset, limit)
    return {"items": items, "total": len(items), "has_more": False, "next_offset": None}


@router.post("/conversations")
def create_conversation(body: dict, user: dict = Depends(require_user)):
    return chat_svc.create_conversation(user["id"], body.get("title"))


@router.patch("/conversations/{conv_id}")
def patch_conversation(conv_id: str, body: dict, user: dict = Depends(require_user)):
    return chat_svc.patch_conversation(conv_id, user["id"], body)


@router.delete("/conversations/{conv_id}")
def delete_conversation(conv_id: str, user: dict = Depends(require_user)):
    return chat_svc.delete_conversation(conv_id, user["id"])


@router.get("/conversations/{conv_id}/messages")
def messages(conv_id: str, offset: int = 0, limit: int = 50, user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    return chat_svc.list_messages(conv_id, user["id"], offset, limit)


@router.put("/messages/{message_id}/feedback")
def feedback(message_id: str, body: dict, user: dict = Depends(require_user)):
    return chat_svc.set_feedback(message_id, user["id"], body.get("feedback"))


@router.post("/messages/{message_id}/resend", status_code=202)
def resend(message_id: str, body: dict, user: dict = Depends(require_user)):
    return chat_svc.resend_message(message_id, user["id"], body.get("input") or "", body)


# ---------- 运行 ----------

@router.post("/runs", status_code=202)
def create_run(body: dict, user: dict = Depends(require_user)):
    return orch.start_chat_run(
        user["id"], body.get("conversation_id"), body.get("input") or "",
        model=body.get("model"), reasoning_effort=body.get("reasoning_effort"),
        approval_mode=body.get("approval_mode", "auto"),
        active_strategy_id=body.get("active_strategy_id"),
        active_factor_id=body.get("active_factor_id"),
        skill_ids=body.get("skill_ids"), template_id=body.get("template_id"))


@router.post("/runs/{run_id}/cancel", status_code=204)
def cancel_run(run_id: str, user: dict = Depends(require_user)):
    orch.cancel_chat_run(run_id, user["id"])
    return Response(status_code=204)


@router.get("/runs/{run_id}/events")
async def run_events(request: Request, run_id: str, user: dict = Depends(require_user)):
    orch.get_chat_run(run_id, user["id"])
    last_event_id = request.headers.get("last-event-id")

    async def gen():
        last = int(last_event_id) if last_event_id else 0
        idle_deadline = 60.0
        import time as _t
        start = _t.time()
        while True:
            for ev in events_after(run_id, last):
                last = ev["seq"]
                yield f"id: {ev['seq']}\nevent: {ev['type']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n"
            run = orch.get_chat_run(run_id, user["id"])
            if run["status"] in ("succeeded", "failed", "cancelled"):
                for ev in events_after(run_id, last):
                    yield f"id: {ev['seq']}\nevent: {ev['type']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n"
                yield "event: done\ndata: {}\n\n"
                return
            if _t.time() - start > idle_deadline:
                return
            await asyncio.sleep(0.1)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/runs/{run_id}")
def get_run(run_id: str, user: dict = Depends(require_user)):
    run = orch.get_chat_run(run_id, user["id"])
    return {"run_id": run["run_id"], "conversation_id": run["conversation_id"],
            "status": run["status"], "provider": run["provider"], "error": run["error"],
            "approval_mode": run["approval_mode"]}


# ---------- 审批 ----------

@router.get("/runs/{run_id}/strategy-create-approvals/{approval_id}/draft")
def approval_draft(run_id: str, approval_id: str, user: dict = Depends(require_user)):
    a = orch.get_approval(run_id, approval_id, user["id"])
    return {"approval_id": a["id"], "action": a["action"], "target": a["target"],
            "summary": a["summary"], "draft": json.loads(a["draft"]), "status": a["status"]}


@router.post("/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve")
def approval_resolve(run_id: str, approval_id: str, body: dict, user: dict = Depends(require_user)):
    return orch.resolve_approval(run_id, approval_id, user["id"], body.get("decision", ""))


# ---------- 外部策略转写 ----------

@router.post("/translate", status_code=202)
def translate(body: dict, user: dict = Depends(require_user)):
    platform = body.get("source_platform", "auto")
    if platform not in ("auto", "tbqy", "vnpy", "mt5"):
        raise ApiError(40001, "source_platform 必须为 auto/tbqy/vnpy/mt5")
    code = body.get("code") or ""
    if not code.strip():
        raise ApiError(40001, "code 不能为空")
    title = f"策略转写（{platform}）"
    conv = chat_svc.create_conversation(user["id"], title)
    result = orch.start_chat_run(
        user["id"], conv["id"],
        f"请将以下 {platform} 策略源码转写为 QuantAstral 策略：\n{code[:2000]}",
        approval_mode=body.get("approval_mode", "auto"),
        translate_ctx={"source_platform": platform, "code": code})
    return result
