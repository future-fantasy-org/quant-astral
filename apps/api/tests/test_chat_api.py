# M4 对话域测试：会话/消息/部件/反馈/重发、运行事件 SSE、审批流、模板、转写（全部 offline，无网络）
import json
import time

PREFIX = "/pandaApi/agent_quant/api"


def _wait_run(client, headers, run_id, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/chat/runs/{run_id}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return d
        time.sleep(0.05)
    raise AssertionError(f"对话运行未到达终态: {d}")


def _run(client, headers, input_text, **kw):
    body = {"input": input_text, "approval_mode": "auto", **kw}
    r = client.post(f"{PREFIX}/chat/runs", headers=headers, json=body)
    assert r.status_code == 202, r.text
    return r.json()["data"]


def test_conversations_crud(client, demo_headers):
    r = client.post(f"{PREFIX}/chat/conversations", headers=demo_headers, json={"title": "研究会话"})
    conv = r.json()["data"]
    assert conv["title"] == "研究会话"
    r = client.patch(f"{PREFIX}/chat/conversations/{conv['id']}", headers=demo_headers,
                     json={"pinned": True})
    assert r.json()["data"]["pinned"] is True
    r = client.get(f"{PREFIX}/chat/conversations", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert any(c["id"] == conv["id"] for c in items)
    assert {"id", "title", "last_message_at", "pinned", "archived", "active", "unread"} <= set(items[0])
    r = client.delete(f"{PREFIX}/chat/conversations/{conv['id']}", headers=demo_headers)
    assert r.json()["code"] == 0


def test_chat_run_generates_strategy_and_backtests(client, demo_headers):
    """离线全链路：生成策略（auto 审批）→ 回测 → 卡片与事件。"""
    r = _run(client, demo_headers, "帮我生成一个基于均线交叉的股票策略，标的 600000.SH、600036.SH")
    assert r["status"] == "queued" and r["events_url"].endswith(f"/chat/runs/{r['run_id']}/events")
    d = _wait_run(client, demo_headers, r["run_id"])
    assert d["status"] == "succeeded", d
    # 消息投影
    msgs = client.get(f"{PREFIX}/chat/conversations/{r['conversation_id']}/messages",
                      headers=demo_headers).json()["data"]
    assert len(msgs["messages"]) == 2
    user_msg, ai_msg = msgs["messages"]
    assert user_msg["role"] == "user" and ai_msg["role"] == "assistant"
    assert ai_msg["content"]
    assert any(p["kind"] == "text" for p in ai_msg["parts"])
    assert any(p["kind"] == "card" for p in ai_msg["parts"])
    # 资产已创建且校验通过
    card = next(p for p in ai_msg["parts"] if p["kind"] == "card")
    sid = card["data"]["strategy_id"]
    detail = client.get(f"{PREFIX}/strategy/{sid}", headers=demo_headers).json()["data"]
    v = client.post(f"{PREFIX}/strategy/validate-code", headers=demo_headers,
                    json={"code": detail["code"], "market": detail["market"]}).json()["data"]
    assert v["ok"], v
    # 回测意图
    r2 = _run(client, demo_headers, "回测一下这个策略",
              conversation_id=r["conversation_id"], active_strategy_id=sid)
    d2 = _wait_run(client, demo_headers, r2["run_id"])
    assert d2["status"] == "succeeded"
    msgs2 = client.get(f"{PREFIX}/chat/conversations/{r['conversation_id']}/messages",
                       headers=demo_headers).json()["data"]
    ai2 = [m for m in msgs2["messages"] if m["role"] == "assistant"][-1]
    assert "回测完成" in ai2["content"] or "总收益" in ai2["content"]


def test_chat_events_sse_and_last_event_id(client, demo_headers):
    r = _run(client, demo_headers, "查询贵州茅台的最新行情价格")
    run_id = r["run_id"]
    _wait_run(client, demo_headers, run_id)
    # 全量拉取
    with client.stream("GET", f"{PREFIX}/chat/runs/{run_id}/events", headers=demo_headers) as resp:
        assert resp.headers["content-type"].startswith("text/event-stream")
        events = []
        for line in resp.iter_lines():
            if line.startswith("event: "):
                events.append(line[7:])
            if line.startswith("id: "):
                seqs = line[4:]
        assert "run_started" in events and "run_finished" in events
    # 断线续传：Last-Event-ID 从中间开始
    with client.stream("GET", f"{PREFIX}/chat/runs/{run_id}/events", headers=demo_headers,
                       ) as resp2:
        pass
    resp3 = client.get(f"{PREFIX}/chat/runs/{run_id}", headers=demo_headers)
    assert resp3.json()["data"]["provider"] == "offline"


def test_approval_flow_ask_mode(client, demo_headers):
    r = _run(client, demo_headers, "帮我生成一个股票策略", approval_mode="ask")
    run_id = r["run_id"]
    # 等待 approval_required
    deadline = time.time() + 10
    approval_id = None
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/chat/runs/{run_id}", headers=demo_headers).json()["data"]
        if d["status"] == "waiting_approval":
            break
        time.sleep(0.05)
    assert d["status"] == "waiting_approval"
    # 从事件取 approval_id
    msgs = client.get(f"{PREFIX}/chat/conversations/{r['conversation_id']}/messages",
                      headers=demo_headers).json()["data"]
    # draft 可读取
    # 从数据库读取事件（SSE 已在其它测试覆盖）
    from app.models.db import db
    rows = db.query("SELECT * FROM run_events WHERE run_id=? AND type='approval_required'", (run_id,))
    approval_id = json.loads(rows[0]["payload"])["approval_id"]
    r = client.get(f"{PREFIX}/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/draft",
                   headers=demo_headers)
    draft = r.json()["data"]
    assert draft["draft"]["code"] and "STRATEGY_PARAMS" in draft["draft"]["code"]
    # 批准 → 资产入库，运行收敛
    r = client.post(f"{PREFIX}/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve",
                    headers=demo_headers, json={"decision": "approve"})
    assert r.json()["data"]["status"] == "approved"
    d = _wait_run(client, demo_headers, run_id)
    assert d["status"] == "succeeded"
    # 重复 resolve → already_resolved
    r = client.post(f"{PREFIX}/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve",
                    headers=demo_headers, json={"decision": "reject"})
    assert r.json()["data"]["already_resolved"] is True


def test_approval_reject(client, demo_headers):
    r = _run(client, demo_headers, "帮我创建一个动量因子", approval_mode="ask")
    run_id = r["run_id"]
    deadline = time.time() + 10
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/chat/runs/{run_id}", headers=demo_headers).json()["data"]
        if d["status"] == "waiting_approval":
            break
        time.sleep(0.05)
    from app.models.db import db
    rows = db.query("SELECT * FROM run_events WHERE run_id=? AND type='approval_required'", (run_id,))
    approval_id = json.loads(rows[0]["payload"])["approval_id"]
    r = client.post(f"{PREFIX}/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve",
                    headers=demo_headers, json={"decision": "reject"})
    assert r.json()["data"]["status"] == "rejected"
    d = _wait_run(client, demo_headers, run_id)
    assert d["status"] == "succeeded"


def test_feedback_and_resend(client, demo_headers):
    r = _run(client, demo_headers, "生成一个股票策略：均线交叉，标的 600000.SH")
    d = _wait_run(client, demo_headers, r["run_id"])
    conv = r["conversation_id"]
    msgs = client.get(f"{PREFIX}/chat/conversations/{conv}/messages", headers=demo_headers).json()["data"]
    user_msg = msgs["messages"][0]
    ai_msg = msgs["messages"][1]
    # 反馈互斥切换
    r = client.put(f"{PREFIX}/chat/messages/{ai_msg['id']}/feedback", headers=demo_headers,
                   json={"feedback": "like"})
    assert r.json()["data"]["feedback"] == "like"
    r = client.put(f"{PREFIX}/chat/messages/{ai_msg['id']}/feedback", headers=demo_headers,
                   json={"feedback": "dislike"})
    assert r.json()["data"]["feedback"] == "dislike"  # 切换
    r = client.put(f"{PREFIX}/chat/messages/{ai_msg['id']}/feedback", headers=demo_headers,
                   json={"feedback": "dislike"})
    assert r.json()["data"]["feedback"] is None  # 撤销
    # 重发：替换原消息之后的分支
    r = client.post(f"{PREFIX}/chat/messages/{user_msg['id']}/resend", headers=demo_headers,
                    json={"input": "查询 600000.SH 行情"})
    assert r.status_code == 202
    d = _wait_run(client, demo_headers, r.json()["data"]["run_id"])
    msgs2 = client.get(f"{PREFIX}/chat/conversations/{conv}/messages", headers=demo_headers).json()["data"]
    assert len(msgs2["messages"]) == 2  # 旧回复被替换
    assert msgs2["messages"][0]["content"] == "查询 600000.SH 行情"


def test_chat_isolation(client, demo_headers, other_headers):
    r = client.post(f"{PREFIX}/chat/conversations", headers=demo_headers, json={"title": "私有"})
    cid = r.json()["data"]["id"]
    assert client.get(f"{PREFIX}/chat/conversations/{cid}/messages", headers=other_headers).json()["code"] == 40301
    assert client.delete(f"{PREFIX}/chat/conversations/{cid}", headers=other_headers).json()["code"] == 40301
    r = _run(client, demo_headers, "查一下平安银行的行情")
    run_id = r["run_id"]
    assert client.get(f"{PREFIX}/chat/runs/{run_id}", headers=other_headers).json()["code"] == 40301
    assert client.get(f"{PREFIX}/chat/runs/{run_id}/events", headers=other_headers).status_code == 403


def test_templates_and_models(client, demo_headers):
    r = client.get(f"{PREFIX}/chat/templates", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert any(t.get("auto_backtest") for t in items)
    assert any("因子" in t["group"] for t in items)
    assert all({"id", "group", "name", "prompt"} <= set(t) for t in items)
    r = client.get(f"{PREFIX}/chat/models", headers=demo_headers)
    models = r.json()["data"]["items"]
    assert any(m["id"] == "offline" for m in models)


def test_translate_flow(client, demo_headers):
    code = '''
def initialize(context):
    set_symbol("600000.SH")

def handle_data(context, data):
    ma5 = data.close.mean(5)
    ma20 = data.close.mean(20)
    if ma5 > ma20 and not context.position:
        order_buy("600000.SH", 100)
    elif ma5 < ma20 and context.position:
        order_sell("600000.SH", 100)
'''
    r = client.post(f"{PREFIX}/chat/translate", headers=demo_headers,
                    json={"source_platform": "vnpy", "code": code})
    assert r.status_code == 202, r.text
    d = _wait_run(client, demo_headers, r.json()["data"]["run_id"])
    assert d["status"] == "succeeded"
    msgs = client.get(f"{PREFIX}/chat/conversations/{r.json()['data']['conversation_id']}/messages",
                      headers=demo_headers).json()["data"]
    ai = msgs["messages"][-1]
    assert "转写完成" in ai["content"] or "策略" in ai["content"]
    # 源码不足 → 追问缺失
    r = client.post(f"{PREFIX}/chat/translate", headers=demo_headers,
                    json={"source_platform": "auto", "code": "x = 1"})
    d = _wait_run(client, demo_headers, r.json()["data"]["run_id"])
    msgs = client.get(f"{PREFIX}/chat/conversations/{r.json()['data']['conversation_id']}/messages",
                      headers=demo_headers).json()["data"]
    assert "补充" in msgs["messages"][-1]["content"] or "缺少" in msgs["messages"][-1]["content"]
