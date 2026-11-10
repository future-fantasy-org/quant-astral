"""对话域 API 契约测试：会话、运行受理、审批、SSE、反馈、重发、转写、产物、跨用户隔离。"""
import hashlib
import json
import os
import tempfile

import pytest

_TMPDIR = tempfile.mkdtemp(prefix="qa-chat-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.db import get_session, reset_db  # noqa: E402
from app.llm.factory import set_llm_client  # noqa: E402
from app.llm.mock import MockLLMClient  # noqa: E402
from app.models import AgentRunModel  # noqa: E402
from app.services import orchestrator  # noqa: E402

P = "/pandaApi/agent_quant/api"


@pytest.fixture()
def client():
    from app.main import create_app

    db_file = os.environ["QUANT_ASTRAL_DB"]
    if os.path.exists(db_file):
        os.remove(db_file)
    reset_db()
    set_llm_client(None)  # 恢复默认 mock
    orchestrator.execution_mode = "inline"
    with TestClient(create_app()) as c:
        yield c
    orchestrator.execution_mode = "thread"
    set_llm_client(None)


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


@pytest.fixture()
def u2():
    return {"Authorization": f"Bearer {issue_token(2)}"}


def wait_run_terminal(client, headers, run_id, timeout=10):
    import time

    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(f"{P}/chat/runs/{run_id}/events", headers=headers)
        body = r.text
        # 通过消息快照查询状态更直接
        with get_session() as s:
            run = s.get(AgentRunModel, run_id)
            if run is not None and run.status in (*orchestrator.TERMINAL_STATUSES, "waiting_approval"):
                return run.status
        time.sleep(0.05)
    raise TimeoutError(run_id)


# ---------------------------------------------------------------------------
# 会话 CRUD
# ---------------------------------------------------------------------------


def test_conversation_crud_and_pinned_order(client, u1):
    r = client.post(f"{P}/chat/conversations", json={"title": "第一个"}, headers=u1)
    assert r.status_code == 201
    c1 = r.json()["data"]
    c2 = client.post(f"{P}/chat/conversations", json={}, headers=u1).json()["data"]
    # 重命名 + 置顶
    client.patch(f"{P}/chat/conversations/{c2['id']}", json={"title": "置顶会话", "pinned": True}, headers=u1)
    page = client.get(f"{P}/chat/conversations", headers=u1).json()["data"]
    assert page["items"][0]["id"] == c2["id"]
    assert page["items"][0]["pinned"] is True
    # 归档过滤
    client.patch(f"{P}/chat/conversations/{c1['id']}", json={"archived": True}, headers=u1)
    page = client.get(f"{P}/chat/conversations", headers=u1).json()["data"]
    assert all(i["id"] != c1["id"] for i in page["items"])
    # 删除
    r = client.delete(f"{P}/chat/conversations/{c2['id']}", headers=u1)
    assert r.status_code == 200
    assert client.get(f"{P}/chat/conversations/{c2['id']}/messages", headers=u1).status_code == 404


def test_conversation_cross_user_404(client, u1, u2):
    cid = client.post(f"{P}/chat/conversations", json={"title": "x"}, headers=u1).json()["data"]["id"]
    assert client.get(f"{P}/chat/conversations/{cid}/messages", headers=u2).status_code == 404
    assert client.patch(f"{P}/chat/conversations/{cid}", json={"title": "y"}, headers=u2).status_code == 404
    assert client.delete(f"{P}/chat/conversations/{cid}", headers=u2).status_code == 404


# ---------------------------------------------------------------------------
# 运行受理与投影
# ---------------------------------------------------------------------------


def test_submit_run_creates_messages_and_run(client, u1):
    r = client.post(f"{P}/chat/runs", json={"input": "你好，介绍一下功能"}, headers=u1)
    assert r.status_code == 202
    d = r.json()["data"]
    assert d["run_id"] and d["input_message_id"] and d["output_message_id"]
    assert d["events_url"] == f"/chat/runs/{d['run_id']}/events"
    cid = d["conversation_id"]
    snap = client.get(f"{P}/chat/conversations/{cid}/messages", headers=u1).json()["data"]
    assert snap["conversation_id"] == cid
    assert len(snap["messages"]) == 2
    assert snap["messages"][0]["role"] == "assistant"  # 倒序
    assert snap["messages"][1]["content"] == "你好，介绍一下功能"
    assert snap["active_run"] is None  # inline 已终态


def test_submit_run_invalid(client, u1):
    assert client.post(f"{P}/chat/runs", json={"input": ""}, headers=u1).status_code == 400
    assert (
        client.post(f"{P}/chat/runs", json={"input": "x", "approval_mode": "no"}, headers=u1).status_code
        == 400
    )


def test_text_run_events_and_parts_snapshot(client, u1):
    d = client.post(f"{P}/chat/runs", json={"input": "随便聊聊"}, headers=u1).json()["data"]
    r = client.get(f"{P}/chat/runs/{d['run_id']}/events", headers=u1)
    assert r.status_code == 200
    assert "text/event-stream" in r.headers["content-type"]
    assert "part_created" in r.text and "run_terminal" in r.text
    seqs = [int(line[4:]) for line in r.text.splitlines() if line.startswith("id: ")]
    assert seqs == sorted(seqs) and len(seqs) > 1
    # 快照 parts 已落库
    snap = client.get(f"{P}/chat/conversations/{d['conversation_id']}/messages", headers=u1).json()["data"]
    assistant = next(m for m in snap["messages"] if m["role"] == "assistant")
    assert any(p["kind"] == "text" and p["text"] for p in assistant["parts"])
    assert assistant["status"] == "succeeded"


def test_sse_resume_after_seq_dedup(client, u1):
    d = client.post(f"{P}/chat/runs", json={"input": "聊聊"}, headers=u1).json()["data"]
    full = client.get(f"{P}/chat/runs/{d['run_id']}/events", headers=u1).text
    last_id = max(int(l[4:]) for l in full.splitlines() if l.startswith("id: "))
    resumed = client.get(
        f"{P}/chat/runs/{d['run_id']}/events", headers={**u1, "Last-Event-ID": str(last_id)}
    ).text
    assert "part_created" not in resumed  # 无重复事件
    resumed2 = client.get(f"{P}/chat/runs/{d['run_id']}/events?after_seq={last_id}", headers=u1).text
    assert "part_created" not in resumed2


# ---------------------------------------------------------------------------
# 策略生成：manual 审批 / auto 直接入库
# ---------------------------------------------------------------------------


def test_manual_approval_flow_approve(client, u1):
    d = client.post(
        f"{P}/chat/runs", json={"input": "帮我生成一个策略，策略名称：双均线", "approval_mode": "manual"},
        headers=u1,
    ).json()["data"]
    assert wait_run_terminal(client, u1, d["run_id"]) == "waiting_approval"
    run = _run(client, u1, d["run_id"])
    assert run["status"] == "waiting_approval"
    approval_id = _approval_id(client, u1, d["run_id"])
    # draft 查看
    draft = client.get(
        f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/draft", headers=u1
    ).json()["data"]
    assert draft["code"] and "initialize" in draft["code"]
    assert draft["name"] == "双均线" and draft["code_hash"]
    assert draft["validation"]["ok"] is True
    # 批准
    r = client.post(
        f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/resolve",
        json={"decision": "approved"}, headers=u1,
    )
    assert r.status_code == 200
    body = r.json()["data"]
    assert body["status"] == "approved" and body["run_status"] == "succeeded"
    # 策略入库 + artifact 关联
    with get_session() as s:
        from app.models import AssetModel, ConversationArtifactModel

        asset = s.query(AssetModel).filter(AssetModel.kind == "strategy").first()
        assert asset is not None and asset.name == "双均线"
        link = (
            s.query(ConversationArtifactModel)
            .filter(ConversationArtifactModel.conversation_id == d["conversation_id"])
            .first()
        )
        assert link is not None and link.asset_id == asset.id


def _run(client, headers, run_id):
    with get_session() as s:
        run = s.get(AgentRunModel, run_id)
        return {"status": run.status, "error": run.error}


def _approval_id(client, headers, run_id):
    with get_session() as s:
        from app.models import ApprovalModel

        a = s.query(ApprovalModel).filter(ApprovalModel.run_id == run_id).first()
        return a.id


def test_manual_approval_flow_reject(client, u1):
    d = client.post(
        f"{P}/chat/runs", json={"input": "生成一个策略", "approval_mode": "manual"}, headers=u1
    ).json()["data"]
    wait_run_terminal(client, u1, d["run_id"])
    approval_id = _approval_id(client, u1, d["run_id"])
    r = client.post(
        f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/resolve",
        json={"decision": "rejected"}, headers=u1,
    ).json()["data"]
    assert r["status"] == "rejected" and r["run_status"] == "failed"
    with get_session() as s:
        from app.models import AssetModel

        assert s.query(AssetModel).filter(AssetModel.kind == "strategy").count() == 0
        run = s.get(AgentRunModel, d["run_id"])
        assert run.error == "approval_rejected"


def test_approval_expired_conflict(client, u1):
    d = client.post(
        f"{P}/chat/runs", json={"input": "生成一个策略", "approval_mode": "manual"}, headers=u1
    ).json()["data"]
    wait_run_terminal(client, u1, d["run_id"])
    approval_id = _approval_id(client, u1, d["run_id"])
    with get_session() as s:
        from app.models import ApprovalModel

        a = s.get(ApprovalModel, approval_id)
        a.expires_at = a.created_at  # 置为已过期
        s.commit()
    r = client.post(
        f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/resolve",
        json={"decision": "approved"}, headers=u1,
    )
    assert r.status_code == 409
    with get_session() as s:
        from app.models import AssetModel

        assert s.query(AssetModel).filter(AssetModel.kind == "strategy").count() == 0


def test_resolve_idempotent_and_cross_user(client, u1, u2):
    d = client.post(
        f"{P}/chat/runs", json={"input": "生成一个策略", "approval_mode": "manual"}, headers=u1
    ).json()["data"]
    wait_run_terminal(client, u1, d["run_id"])
    approval_id = _approval_id(client, u1, d["run_id"])
    url = f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/resolve"
    first = client.post(url, json={"decision": "approved"}, headers=u1).json()["data"]
    assert first["idempotent"] is False
    second = client.post(url, json={"decision": "rejected"}, headers=u1).json()["data"]
    assert second["idempotent"] is True and second["status"] == "approved"  # 保留已记录决定
    # 跨用户
    assert client.post(url, json={"decision": "approved"}, headers=u2).status_code == 404
    assert (
        client.get(
            f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/draft", headers=u2
        ).status_code
        == 404
    )


def test_auto_mode_creates_strategy_directly(client, u1):
    d = client.post(
        f"{P}/chat/runs", json={"input": "生成一个策略", "approval_mode": "auto"}, headers=u1
    ).json()["data"]
    assert wait_run_terminal(client, u1, d["run_id"]) == "succeeded"
    with get_session() as s:
        from app.models import AssetModel, ConversationArtifactModel

        asset = s.query(AssetModel).filter(AssetModel.kind == "strategy").first()
        assert asset is not None
        assert (
            s.query(ConversationArtifactModel)
            .filter(ConversationArtifactModel.asset_id == asset.id)
            .count()
            == 1
        )
    events = client.get(f"{P}/chat/runs/{d['run_id']}/events", headers=u1).text
    assert "artifact_created" in events


# ---------------------------------------------------------------------------
# 回测联动 / 取消
# ---------------------------------------------------------------------------


def test_backtest_intent_links_run_created(client, u1):
    from app.models import AssetModel

    with get_session() as s:
        s.add(
            AssetModel(kind="strategy", user_id=1, name="已有策略", market="stock",
                       reference_market="stock", code="def initialize(ctx):\n    pass\ndef handle_bar(ctx):\n    pass")
        )
        s.commit()
        sid = s.query(AssetModel).filter(AssetModel.name == "已有策略").first().id
    d = client.post(
        f"{P}/chat/runs",
        json={"input": "帮我回测这个策略", "approval_mode": "auto", "active_strategy_id": sid},
        headers=u1,
    ).json()["data"]
    assert wait_run_terminal(client, u1, d["run_id"]) == "succeeded"
    events = client.get(f"{P}/chat/runs/{d['run_id']}/events", headers=u1).text
    assert "run_created" in events
    seqs = [json.loads(l[6:]) for l in events.splitlines() if l.startswith("data: ")]
    run_created = next(e for e in seqs if e.get("run_id"))
    assert run_created["kind"] == "backtest"


def test_cancel_returns_202_and_terminal(client, u1, u2):
    d = client.post(f"{P}/chat/runs", json={"input": "聊聊"}, headers=u1).json()["data"]
    r = client.post(f"{P}/chat/runs/{d['run_id']}/cancel", headers=u1)
    assert r.status_code == 202
    # 终态可查询：inline 模式下运行已终态，取消保持终态
    status = _run(client, u1, d["run_id"])["status"]
    assert status in ("cancelled", "succeeded")
    assert client.post(f"{P}/chat/runs/{d['run_id']}/cancel", headers=u2).status_code == 404


def test_cancel_waiting_approval_run(client, u1):
    d = client.post(
        f"{P}/chat/runs", json={"input": "生成一个策略", "approval_mode": "manual"}, headers=u1
    ).json()["data"]
    wait_run_terminal(client, u1, d["run_id"])
    r = client.post(f"{P}/chat/runs/{d['run_id']}/cancel", headers=u1)
    assert r.status_code == 202
    assert r.json()["data"]["status"] == "cancelled"
    # 取消后审批不可再执行
    approval_id = _approval_id(client, u1, d["run_id"])
    res = client.post(
        f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/resolve",
        json={"decision": "approved"}, headers=u1,
    )
    assert res.status_code == 409


# ---------------------------------------------------------------------------
# 重试
# ---------------------------------------------------------------------------


def test_retry_terminal_run_links_original(client, u1):
    d = client.post(f"{P}/chat/runs", json={"input": "聊聊", "model": "gpt-x", "approval_mode": "auto"},
                    headers=u1).json()["data"]
    wait_run_terminal(client, u1, d["run_id"])
    r = client.post(f"{P}/chat/runs/{d['run_id']}/retry", headers=u1)
    assert r.status_code == 202, r.text
    data = r.json()["data"]
    assert data["retried_from_run_id"] == d["run_id"]
    assert data["run_id"] != d["run_id"]
    assert data["conversation_id"] == d["conversation_id"]
    assert data["events_url"] == f"/chat/runs/{data['run_id']}/events"
    wait_run_terminal(client, u1, data["run_id"])
    from app.db import get_session

    session = get_session()
    try:
        new_run = session.get(AgentRunModel, data["run_id"])
        assert new_run.retried_from_run_id == d["run_id"]
        # 原 run 的输入/模型/审批模式被继承
        assert new_run.input == "聊聊"
        assert new_run.model == "gpt-x"
        assert new_run.approval_mode == "auto"
    finally:
        session.close()


def test_retry_non_terminal_run_conflict(client, u1):
    # 直接构造 running 状态（不启动执行线程，避免 mock LLM 过快收敛到终态）
    from app.db import get_session
    from app.models import ConversationModel

    session = get_session()
    try:
        conv = ConversationModel(user_id=1, title="重试冲突")
        session.add(conv)
        session.commit()
        run, _u, _a = orchestrator.accept_run(session, conversation=conv, user_id=1, input_text="聊聊")
        run_id = run.id
    finally:
        session.close()
    r = client.post(f"{P}/chat/runs/{run_id}/retry", headers=u1)
    assert r.status_code == 409
    assert r.json()["code"] == "conflict"


# ---------------------------------------------------------------------------
# 反馈与重发
# ---------------------------------------------------------------------------


def test_feedback_mutex_and_idempotent(client, u1, u2):
    d = client.post(f"{P}/chat/runs", json={"input": "聊聊"}, headers=u1).json()["data"]
    snap = client.get(f"{P}/chat/conversations/{d['conversation_id']}/messages", headers=u1).json()["data"]
    mid = snap["messages"][0]["id"]
    url = f"{P}/chat/messages/{mid}/feedback"
    assert client.put(url, json={"feedback": "like"}, headers=u1).json()["data"]["feedback"] == "like"
    # 互斥：切到 dislike
    assert client.put(url, json={"feedback": "dislike"}, headers=u1).json()["data"]["feedback"] == "dislike"
    # 幂等：重复相同值
    assert client.put(url, json={"feedback": "dislike"}, headers=u1).json()["data"]["feedback"] == "dislike"
    # null 撤销
    assert client.put(url, json={"feedback": None}, headers=u1).json()["data"]["feedback"] is None
    assert client.put(url, json={"feedback": None}, headers=u1).status_code == 200
    assert client.put(url, json={"feedback": "bad"}, headers=u1).status_code == 400
    assert client.put(url, json={"feedback": "like"}, headers=u2).status_code == 404


def test_resend_creates_branch_and_supersedes(client, u1):
    d = client.post(f"{P}/chat/runs", json={"input": "生成一个策略", "approval_mode": "auto"}, headers=u1).json()["data"]
    snap = client.get(f"{P}/chat/conversations/{d['conversation_id']}/messages", headers=u1).json()["data"]
    user_msg = next(m for m in snap["messages"] if m["role"] == "user")
    r = client.post(
        f"{P}/chat/messages/{user_msg['id']}/resend",
        json={"input": "重新生成一个策略", "approval_mode": "auto"}, headers=u1,
    )
    assert r.status_code == 202
    rd = r.json()["data"]
    assert rd["run_id"] != d["run_id"] and rd["events_url"]
    snap2 = client.get(f"{P}/chat/conversations/{d['conversation_id']}/messages", headers=u1).json()["data"]
    # 旧分支被隐藏：只剩新消息对
    assert len(snap2["messages"]) == 2
    assert snap2["messages"][1]["content"] == "重新生成一个策略"
    assert all(m["superseded_by"] is None for m in snap2["messages"])
    # 仅 user 消息可重发
    assistant = next(m for m in snap2["messages"] if m["role"] == "assistant")
    assert (
        client.post(f"{P}/chat/messages/{assistant['id']}/resend", json={}, headers=u1).status_code
        == 400
    )


def test_resend_conflict_while_active(client, u1):
    # thread 模式下制造活动运行
    orchestrator.execution_mode = "thread"
    try:
        d = client.post(f"{P}/chat/runs", json={"input": "聊聊"}, headers=u1).json()["data"]
        # inline 立即终态后取消——改为直接在数据库造一个 running run
        with get_session() as s:
            from app.models import ConversationModel, MessageModel

            conv = s.get(ConversationModel, d["conversation_id"])
            run = AgentRunModel(
                id="fake-running", conversation_id=conv.id, user_id=1, status="running", input="x"
            )
            s.add(run)
            s.add(MessageModel(conversation_id=conv.id, user_id=1, role="user", content="x", run_id="fake-running"))
            s.commit()
            from app.models import MessageModel as M

            m = s.query(M).filter(M.run_id == "fake-running").first()
            mid = m.id
        r = client.post(f"{P}/chat/messages/{mid}/resend", json={"input": "y"}, headers=u1)
        assert r.status_code == 409
    finally:
        orchestrator.execution_mode = "inline"


# ---------------------------------------------------------------------------
# 外部转写
# ---------------------------------------------------------------------------


def test_transcribe_creates_intent_card_then_confirm(client, u1):
    source = "strategy A { int fast = 5; }"
    r = client.post(
        f"{P}/chat/transcribe", json={"source_platform": "auto", "source_code": source}, headers=u1
    )
    assert r.status_code == 202
    d = r.json()["data"]
    assert wait_run_terminal(client, u1, d["run_id"]) == "succeeded"
    snap = client.get(f"{P}/chat/conversations/{d['conversation_id']}/messages", headers=u1).json()["data"]
    assistant = next(m for m in snap["messages"] if m["role"] == "assistant")
    intent_part = next(p for p in assistant["parts"] if p["kind"] == "card" and p["category"] == "intent")
    assert intent_part["data"]["missing"]
    with get_session() as s:
        from app.models import ConversationModel

        conv = s.get(ConversationModel, d["conversation_id"])
        assert conv.context["kind"] == "transcribe"
        assert conv.context["source_platform"] == "auto"
        assert conv.context["source_code_hash"] == hashlib.sha256(source.encode()).hexdigest()[:16]
    # 用户回复确认 → 生成策略草稿（manual → waiting_approval）
    d2 = client.post(
        f"{P}/chat/runs",
        json={"input": "确认，来源平台是文华，标的螺纹钢", "conversation_id": d["conversation_id"]},
        headers=u1,
    ).json()["data"]
    assert wait_run_terminal(client, u1, d2["run_id"]) == "waiting_approval"
    approval_id = _approval_id(client, u1, d2["run_id"])
    assert client.post(
        f"{P}/chat/runs/{d2['run_id']}/strategy-create-approvals/{approval_id}/resolve",
        json={"decision": "approved"}, headers=u1,
    ).status_code == 200
    with get_session() as s:
        from app.models import AssetModel

        assert s.query(AssetModel).filter(AssetModel.kind == "strategy").count() == 1


# ---------------------------------------------------------------------------
# 产物
# ---------------------------------------------------------------------------


def test_artifact_ownership_strict(client, u1, u2):
    cid = client.post(f"{P}/chat/conversations", json={"title": "产物"}, headers=u1).json()["data"]["id"]
    with get_session() as s:
        from app.models import AssetModel

        a = AssetModel(kind="strategy", user_id=2, name="他人策略", market="stock", reference_market="stock", code="x")
        s.add(a)
        s.commit()
        aid = a.id
    # u2 关联自己的资产到 u1 的会话 → 404（会话归属）
    assert (
        client.post(f"{P}/chat/conversations/{cid}/artifacts", json={"asset_id": aid}, headers=u2).status_code
        == 404
    )
    # u1 关联 u2 的资产 → 404（资产归属）
    assert (
        client.post(f"{P}/chat/conversations/{cid}/artifacts", json={"asset_id": aid}, headers=u1).status_code
        == 404
    )
    # u1 关联自己的资产
    with get_session() as s:
        from app.models import AssetModel

        b = AssetModel(kind="strategy", user_id=1, name="我的策略", market="stock", reference_market="stock", code="y")
        s.add(b)
        s.commit()
        bid = b.id
    r = client.post(f"{P}/chat/conversations/{cid}/artifacts", json={"asset_id": bid}, headers=u1)
    assert r.status_code == 201
    page = client.get(f"{P}/chat/conversations/{cid}/artifacts", headers=u1).json()["data"]
    assert page["total"] == 1 and page["items"][0]["asset_id"] == bid


# ---------------------------------------------------------------------------
# 编排全流程（mock LLM，auto 模式）
# ---------------------------------------------------------------------------


def test_mock_llm_full_pipeline(client, u1):
    d = client.post(
        f"{P}/chat/runs", json={"input": "生成策略", "approval_mode": "auto"}, headers=u1
    ).json()["data"]
    assert wait_run_terminal(client, u1, d["run_id"]) == "succeeded"
    events = client.get(f"{P}/chat/runs/{d['run_id']}/events", headers=u1).text
    assert "artifact_created" in events
    # 回测意图联动
    with get_session() as s:
        from app.models import AssetModel, ConversationArtifactModel

        asset = s.query(AssetModel).filter(AssetModel.kind == "strategy").first()
        aid = asset.id
    d2 = client.post(
        f"{P}/chat/runs",
        json={"input": "回测", "approval_mode": "auto", "conversation_id": d["conversation_id"],
              "active_strategy_id": aid},
        headers=u1,
    ).json()["data"]
    assert wait_run_terminal(client, u1, d2["run_id"]) == "succeeded"
    events2 = client.get(f"{P}/chat/runs/{d2['run_id']}/events", headers=u1).text
    assert "run_created" in events2


def test_factor_generation_auto(client, u1):
    d = client.post(
        f"{P}/chat/runs", json={"input": "生成一个动量因子", "approval_mode": "auto"}, headers=u1
    ).json()["data"]
    assert wait_run_terminal(client, u1, d["run_id"]) == "succeeded"
    with get_session() as s:
        from app.models import AssetModel

        factor = s.query(AssetModel).filter(AssetModel.kind == "factor").first()
        assert factor is not None and "Factor" in factor.code


def test_ai_fix_flow_with_approval(client, u1):
    with get_session() as s:
        from app.models import AssetModel

        a = AssetModel(kind="strategy", user_id=1, name="坏策略", market="stock", reference_market="stock", code="")
        s.add(a)
        s.commit()
        sid = a.id
    d = client.post(
        f"{P}/chat/runs",
        json={"input": "AI 修复这个策略", "active_strategy_id": sid},
        headers=u1,
    ).json()["data"]
    assert wait_run_terminal(client, u1, d["run_id"]) == "waiting_approval"
    approval_id = _approval_id(client, u1, d["run_id"])
    draft = client.get(
        f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/draft", headers=u1
    ).json()["data"]
    assert draft["kind"] == "fix_apply"
    client.post(
        f"{P}/chat/runs/{d['run_id']}/strategy-create-approvals/{approval_id}/resolve",
        json={"decision": "approved"}, headers=u1,
    )
    with get_session() as s:
        from app.models import AssetModel

        a = s.get(AssetModel, sid)
        assert "initialize" in (a.code or "")


def test_llm_scripted_injection_used_by_orchestrator(client, u1):
    set_llm_client(MockLLMClient(script=["脚本回复内容"]))
    d = client.post(f"{P}/chat/runs", json={"input": "随便"}, headers=u1).json()["data"]
    assert wait_run_terminal(client, u1, d["run_id"]) == "succeeded"
    snap = client.get(f"{P}/chat/conversations/{d['conversation_id']}/messages", headers=u1).json()["data"]
    assistant = next(m for m in snap["messages"] if m["role"] == "assistant")
    assert any(p["text"] == "脚本回复内容" for p in assistant["parts"])
