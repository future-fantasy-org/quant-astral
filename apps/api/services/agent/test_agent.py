"""agent-service unit tests: offline full chain with mocked research/market RPC."""
from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path

# isolate the agent DB *before* importing qalib.config / services.agent
os.environ["QA_CHAT_DB"] = os.path.join(tempfile.mkdtemp(prefix="qa-agent-svc-"), "chat.sqlite3")
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from qalib import config as qconfig  # noqa: E402

PREFIX = "/quantApi/agent_quant/api"
AUTH = {"X-Internal-Token": "dev-internal", "X-User-Id": "u_agent_test", "X-Username": "agenttester"}


# ---------------------------------------------------------------- fake RPCs

class FakeResearch:
    def __init__(self):
        self.calls: list[tuple] = []
        self.strategy_seq = 0

    def call(self, method, path, user=None, json_body=None, params=None, timeout=None):
        self.calls.append((method, path, json_body))
        if path == "/int/wallet-charge":
            return {"computing_power": 9995}
        if path == "/int/notify":
            return {}
        if method == "POST" and path.endswith("/strategy/validate-code"):
            return {"ok": True, "errors": [], "code_hash": "hash123"}
        if method == "POST" and path.endswith("/factor/validate-code"):
            return {"ok": True, "errors": [], "code_hash": "hashf1"}
        if method == "POST" and path.endswith("/strategy"):
            self.strategy_seq += 1
            return {"id": f"stfake{self.strategy_seq}"}
        if method == "POST" and path.endswith("/factor"):
            self.strategy_seq += 1
            return {"id": f"fcfake{self.strategy_seq}"}
        if method == "PATCH" and "/strategy/" in path:
            return {"revision": 2}
        if method == "PATCH" and "/factor/" in path:
            return {"revision": 2}
        if method == "GET" and "/strategy-runs/" in path:
            return {"id": path.split("/")[-1], "status": "succeeded",
                    "metrics": {"total_return": 0.12, "max_drawdown": -0.2, "trade_count": 30}}
        if method == "GET" and "/factor-runs/" in path:
            return {"id": path.split("/")[-1], "status": "succeeded", "factor_data": {"ic_mean": 0.05}}
        if method == "GET" and "/strategy/" in path:
            return {"id": path.split("/")[-1], "name": "测试策略", "revision": 1, "code": "", "market": "stock"}
        if method == "GET" and "/factor/" in path:
            return {"id": path.split("/")[-1], "name": "测试因子", "revision": 1, "code": ""}
        if method == "POST" and "/run-backtest/" in path:
            return {"run_id": "btfake1", "status": "queued", "params": {}}
        if method == "POST" and "/run-analysis/" in path:
            return {"run_id": "fafake1", "status": "queued", "params": {}}
        raise AssertionError(f"unexpected research call {method} {path}")

    def get(self, path, **kw):
        return self.call("GET", path, **kw)

    def post(self, path, json_body=None, **kw):
        return self.call("POST", path, json_body=json_body, **kw)


class FakeMarket:
    def __init__(self):
        self.calls = []

    def call(self, method, path, user=None, json_body=None, params=None, timeout=None):
        self.calls.append((method, path, params))
        if path.endswith("/market/snapshot"):
            return {"symbol": params.get("symbol"), "name": "贵州茅台", "last": 1500.0,
                    "change": 10.0, "change_pct": 0.67, "open": 1490.0}
        if path.endswith("/market/instruments"):
            q = (params or {}).get("q") or ""
            if q == "中际旭创":
                items = [{"symbol": "300308.SZ", "name": "中际旭创", "market": "stock", "asset_type": "stock"}]
            elif q:
                items = []
            else:
                items = [
                    {"symbol": "600519.SH", "name": "贵州茅台", "market": "stock", "asset_type": "stock"},
                    {"symbol": "RB", "name": "螺纹钢", "market": "futures", "asset_type": "futures"},
                ]
            return {"items": items, "total": len(items), "has_more": False, "next_offset": None}
        raise AssertionError(f"unexpected market call {method} {path}")

    def get(self, path, **kw):
        return self.call("GET", path, **kw)

    def post(self, path, json_body=None, **kw):
        return self.call("POST", path, json_body=json_body, **kw)


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(qconfig, "LLM_API_KEY", "")  # force offline
    from services.agent.llm import orchestrator
    fake_research, fake_market = FakeResearch(), FakeMarket()
    monkeypatch.setattr(orchestrator, "research_rpc", fake_research)
    monkeypatch.setattr(orchestrator, "market_rpc", fake_market)
    from services.agent.main import app
    with TestClient(app) as tc:
        yield tc, fake_research, fake_market


def _wait(predicate, timeout=60.0, interval=0.3):
    deadline = time.time() + timeout
    while time.time() < deadline:
        v = predicate()
        if v:
            return v
        time.sleep(interval)
    return None


def _messages(client, cid):
    r = client.get(f"{PREFIX}/chat/conversations/{cid}/messages", headers=AUTH)
    assert r.status_code == 200 and r.json()["code"] == 0, r.text
    return r.json()["data"]


def _last(data):
    return data["messages"][-1] if data["messages"] else None


def test_healthz(client):
    tc, _, _ = client
    r = tc.get("/healthz")
    assert r.status_code == 200 and r.json()["data"]["status"] == "up"


def test_offline_strategy_backtest_full_chain(client):
    tc, research, _ = client
    r = tc.post(f"{PREFIX}/chat/runs", headers=AUTH,
                json={"input": "帮我写一个贵州茅台的均线策略并回测", "approval_mode": "ask"})
    assert r.status_code == 202, r.text
    data = r.json()["data"]
    cid = data["conversation_id"]

    # approval part appears (ask mode gates create_strategy)
    approval = _wait(lambda: next(
        (p for p in (_last(_messages(tc, cid)) or {"parts": []})["parts"] if p["kind"] == "approval"), None))
    assert approval, "approval part never appeared"
    r = tc.post(f"{PREFIX}/chat/runs/{data['run_id']}/strategy-create-approvals/{approval['data']['approval_id']}/resolve",
                headers=AUTH, json={"decision": "approve"})
    assert r.json()["data"]["status"] == "approved"

    # a second approval gates the automatic backtest after creation
    approval2 = _wait(lambda: next(
        (p for p in (_last(_messages(tc, cid)) or {"parts": []})["parts"]
         if p["kind"] == "approval" and p["status"] == "pending" and p["data"]["action"] == "run_backtest"), None),
        timeout=30)
    if approval2:
        r = tc.post(f"{PREFIX}/chat/runs/{data['run_id']}/strategy-create-approvals/{approval2['data']['approval_id']}/resolve",
                    headers=AUTH, json={"decision": "approve"})
        assert r.json()["code"] == 0

    final = _wait(lambda: (lambda m: m if m["status"] in ("done", "failed", "cancelled") else None)(_last(_messages(tc, cid))),
                  timeout=90)
    assert final and final["status"] == "done", final
    kinds = [p["kind"] for p in final["parts"]]
    assert "text" in kinds and "card" in kinds and "activity" in kinds
    cards = [p["data"] for p in final["parts"] if p["kind"] == "card"]
    assert any(c.get("asset_type") == "strategy" for c in cards)
    assert any(c.get("run_type") == "backtest" and c.get("status") == "succeeded" for c in cards)

    # research was driven through its public HTTP surface
    paths = [(m, p) for m, p, _ in research.calls]
    assert any(m == "POST" and p.endswith("/strategy") for m, p in paths)
    assert any(m == "POST" and "/run-backtest/" in p for m, p in paths)
    assert any(m == "GET" and "/strategy-runs/" in p for m, p in paths)
    # code was uploaded via PATCH
    patch = next(b for m, p, b in research.calls if m == "PATCH" and "/strategy/" in p)
    assert "STRATEGY_PARAMS" in patch["code"] and "handle_bar" in patch["code"]
    # conversation artifact linked in agent DB
    from services.agent.db import db
    assert db.one("SELECT 1 FROM conversation_artifacts WHERE conversation_id=? AND asset_type='strategy'", (cid,))
    # end-of-run notification sent to research
    assert any(p == "/int/notify" for _, p, _ in research.calls)
    # provider offline
    text_part = next(p for p in final["parts"] if p["kind"] == "text")
    assert text_part["data"]["provider"] == "offline"

    # SSE replay ends with run_finished, monotonic seq
    events = _stream(tc, data["run_id"])
    types = [e["event"] for e in events]
    assert types[0] == "run_started" and types[-1] == "run_finished"
    assert "approval_required" in types and "tool_call" in types
    seqs = [e["id"] for e in events]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)


def test_market_query_and_feedback(client):
    tc, _, market = client
    r = tc.post(f"{PREFIX}/chat/runs", headers=AUTH,
                json={"input": "查一下贵州茅台行情", "approval_mode": "auto"})
    cid = r.json()["data"]["conversation_id"]
    final = _wait(lambda: (lambda m: m if m["status"] in ("done", "failed", "cancelled") else None)(_last(_messages(tc, cid))))
    assert final and final["status"] == "done"
    assert "600519" in final["content"] or "贵州茅台" in final["content"]
    assert any(p["kind"] == "activity" and p["data"]["tool"] == "query_market" for p in final["parts"])

    mid = final["id"]
    r = tc.put(f"{PREFIX}/chat/messages/{mid}/feedback", headers=AUTH, json={"feedback": "like"})
    assert r.json()["data"]["feedback"] == "like"
    r = tc.put(f"{PREFIX}/chat/messages/{mid}/feedback", headers=AUTH, json={"feedback": None})
    assert r.json()["data"]["feedback"] is None


def test_models_templates_and_skills_catalog(client):
    tc, _, _ = client
    r = tc.get(f"{PREFIX}/chat/models", headers=AUTH)
    assert r.json()["data"][0]["reasoning_efforts"] == ["low", "medium", "high"]
    r = tc.get(f"{PREFIX}/chat/templates", headers=AUTH)
    assert any(t.get("auto_backtest") for t in r.json()["data"])
    r = tc.get(f"{PREFIX}/quant-skills", headers=AUTH)
    ids = {s["id"] for s in r.json()["data"]["items"]}
    assert {"market_risk_radar", "ma_cross_scan", "rolling_beta", "pair_correlation", "crowding_monitor"} <= ids


# ------------------------------------------------------- full A-share symbol support

def _run_offline_until_done(tc, input_text, extra=None):
    body = {"input": input_text, "approval_mode": "auto"}
    body.update(extra or {})
    r = tc.post(f"{PREFIX}/chat/runs", headers=AUTH, json=body)
    assert r.status_code == 202, r.text
    cid = r.json()["data"]["conversation_id"]
    final = _wait(lambda: (lambda m: m if m["status"] in ("done", "failed", "cancelled") else None)(_last(_messages(tc, cid))))
    assert final and final["status"] == "done", final
    return final


def _strategy_patch_payload(research):
    return [b for m, p_, b in research.calls if m == "PATCH" and "/strategy/" in p_][-1]


def test_offline_resolves_chinese_name_to_full_ashare(client):
    tc, research, _ = client
    final = _run_offline_until_done(tc, "帮我写一个中际旭创 双均线策略")
    patch = _strategy_patch_payload(research)
    assert "300308.SZ" in patch["code"], patch["code"][:200]
    card = next(p for p in final["parts"] if p["kind"] == "card" and p["data"].get("asset_type") == "strategy")
    assert "中际旭创" in card["data"]["name"]


def test_offline_accepts_bare_and_suffixed_codes(client):
    tc, research, _ = client
    final = _run_offline_until_done(tc, "帮我写一个 300308 双均线策略")
    assert "300308.SZ" in _strategy_patch_payload(research)["code"]
    final2 = _run_offline_until_done(tc, "帮我写一个 600036.SH 的均线策略")
    assert "600036.SH" in _strategy_patch_payload(research)["code"]


def test_offline_fallback_when_resolver_fails(client, monkeypatch):
    tc, research, _ = client
    from services.agent.llm import templates
    monkeypatch.setattr(templates, "_RESOLVER", lambda q: (_ for _ in ()).throw(RuntimeError("market down")))
    final = _run_offline_until_done(tc, "帮我写一个 中际旭创 双均线策略")
    patch = _strategy_patch_payload(research)
    assert "600519.SH" in patch["code"]  # fallback default
    assert "未能解析" in final["content"]  # annotated for the user


def test_llm_multiturn_carries_conversation_history(client, monkeypatch):
    tc, research, _ = client
    import json as _json
    import services.agent.llm.client as llmclient
    from services.agent.llm import templates as tpl

    captured_msgs: list[list[dict]] = []
    turn2_step = {"n": 0}

    def fake_chat(messages, **kwargs):
        captured_msgs.append([dict(m) for m in messages])
        last_user = messages[-1]["content"]
        # Turn 1: user asks to analyze 601318.SH
        if "请帮我分析 中国平安（601318.SH）" in last_user:
            return _json.dumps({"action": "tool", "tool": "query_market", "args": {"symbol": "601318.SH"}}, ensure_ascii=False)
        if '"tool": "query_market"' in last_user and not any("①创建该策略并回测" in m["content"] for m in messages):
            return _json.dumps({
                "action": "reply",
                "text": "中国平安（601318.SH）短期温和上行。可回测思路：双均线策略 symbols=[601318.SH], fast=5, slow=20, lots=1000。下一步：①创建该策略并回测；②滚动beta分析。",
            }, ensure_ascii=False)
        # Turn 2: user only sends "①创建该策略并回测" — history MUST contain Turn 1's 601318.SH context
        history_dump = "\n".join(m["content"] for m in messages[:-1])
        assert "601318.SH" in history_dump, f"Turn 1 context missing from Turn 2 messages: {messages}"
        assert '"action": "reply"' in history_dump, "Prior assistant turn must stay in JSON format"
        turn2_step["n"] += 1
        if turn2_step["n"] == 1:
            return _json.dumps({
                "action": "tool",
                "tool": "create_strategy",
                "args": {
                    "draft": {
                        "name": "中国平安双均线策略",
                        "description": "5/20双均线",
                        "market": "stock",
                        "reference_market": "stock",
                        "code": tpl.ma_strategy_code("601318.SH", "中国平安双均线策略"),
                    }
                },
            }, ensure_ascii=False)
        if turn2_step["n"] == 2:
            return _json.dumps({"action": "tool", "tool": "run_backtest", "args": {"strategy_id": "stfake1"}}, ensure_ascii=False)
        return _json.dumps({"action": "reply", "text": "已基于上文方案创建中国平安双均线策略并完成回测。"}, ensure_ascii=False)

    monkeypatch.setattr(llmclient, "llm_available", lambda: True)
    monkeypatch.setattr(llmclient, "chat", fake_chat)

    r1 = tc.post(f"{PREFIX}/chat/runs", headers=AUTH, json={
        "input": "请帮我分析 中国平安（601318.SH）（最新价 55.01） 近期的走势、波动特征与量化策略机会，并给出可回测思路。",
        "approval_mode": "auto",
    })
    cid = r1.json()["data"]["conversation_id"]
    m1 = _wait(lambda: (lambda m: m if m["status"] == "done" else None)(_last(_messages(tc, cid))))
    assert m1 and "601318.SH" in m1["content"]

    r2 = tc.post(f"{PREFIX}/chat/runs", headers=AUTH, json={
        "conversation_id": cid,
        "input": "①创建该策略并回测",
        "approval_mode": "auto",
    })
    assert r2.json()["data"]["conversation_id"] == cid
    m2 = _wait(lambda: (lambda m: m if m["id"] != m1["id"] and m["status"] == "done" else None)(_last(_messages(tc, cid))))
    assert m2 and "中国平安双均线策略" in m2["content"]
    patch = _strategy_patch_payload(research)
    assert "601318.SH" in patch["code"]


def test_offline_multiturn_inherits_symbol_and_resend_replaces(client):
    tc, research, _ = client
    r1 = tc.post(f"{PREFIX}/chat/runs", headers=AUTH, json={
        "input": "查一下 601318.SH 行情",
        "approval_mode": "auto",
    })
    cid = r1.json()["data"]["conversation_id"]
    m1 = _wait(lambda: (lambda m: m if m["status"] == "done" else None)(_last(_messages(tc, cid))))
    assert m1

    r2 = tc.post(f"{PREFIX}/chat/runs", headers=AUTH, json={
        "conversation_id": cid,
        "input": "①创建该策略并回测",
        "approval_mode": "auto",
    })
    m2 = _wait(lambda: (lambda m: m if m["id"] != m1["id"] and m["status"] == "done" else None)(_last(_messages(tc, cid))))
    assert m2
    assert "601318.SH" in _strategy_patch_payload(research)["code"]

    # Resending the second user message replaces it cleanly without duplicating user rows
    msgs_before = _messages(tc, cid)["messages"]
    assert len(msgs_before) == 4
    second_user_msg_id = msgs_before[2]["id"]
    r3 = tc.post(f"{PREFIX}/chat/messages/{second_user_msg_id}/resend", headers=AUTH, json={
        "input": "①创建该策略并回测",
        "approval_mode": "auto",
    })
    assert r3.status_code == 202
    _wait(lambda: (lambda d: d if not d["active_runs"] and d["messages"][-1]["status"] == "done" else None)(_messages(tc, cid)))
    msgs_after = _messages(tc, cid)["messages"]
    assert len(msgs_after) == 4
    assert [m["role"] for m in msgs_after] == ["user", "assistant", "user", "assistant"]


def test_edit_strategy_and_factor_with_code_preview_and_card(client):
    tc, research, _ = client
    r = tc.post(f"{PREFIX}/chat/runs", headers=AUTH, json={
        "input": "请帮我修复策略「测试策略」（id=st_existing），在 601318.SH 上修复代码错误。",
        "active_strategy_id": "st_existing",
        "approval_mode": "ask",
    })
    assert r.status_code == 202
    data = r.json()["data"]
    cid = data["conversation_id"]
    approval = _wait(lambda: next(
        (p for p in (_last(_messages(tc, cid)) or {"parts": []})["parts"] if p["kind"] == "approval"), None))
    assert approval and approval["data"]["action"] == "strategy_edit"
    assert "STRATEGY_PARAMS" in (approval["data"].get("code_preview") or "")
    tc.post(f"{PREFIX}/chat/runs/{data['run_id']}/strategy-create-approvals/{approval['data']['approval_id']}/resolve",
            headers=AUTH, json={"decision": "approve"})
    final = _wait(lambda: (lambda m: m if m["status"] == "done" else None)(_last(_messages(tc, cid))))
    assert final and "已更新" in final["content"]
    cards = [p["data"] for p in final["parts"] if p["kind"] == "card"]
    assert any(c.get("strategy_id") == "st_existing" for c in cards)


def _stream(tc, run_id):
    events, current = [], {}
    with tc.stream("GET", f"{PREFIX}/chat/runs/{run_id}/events", headers=AUTH) as resp:
        assert resp.headers["content-type"].startswith("text/event-stream")
        for line in resp.iter_lines():
            if line.startswith("id: "):
                current["id"] = int(line[4:])
            elif line.startswith("event: "):
                current["event"] = line[7:]
            elif line.startswith("data: "):
                current["data"] = line[6:]
            elif not line and current.get("event"):
                events.append(dict(current))
                current = {}
    return events


# ---------------------------------------------------------------- optional real-LLM case

def _run_llm_requested() -> bool:
    return os.getenv("QA_RUN_LLM") == "1" or "--run-llm" in sys.argv


@pytest.mark.llm
@pytest.mark.skipif(not _run_llm_requested(), reason="real LLM test; run with --run-llm")
def test_real_llm_strategy(client, monkeypatch):
    tc, research, market = client  # RPCs still mocked: research must accept the created strategy
    from services.agent.llm import orchestrator
    import services.agent.main  # ensure import happened with real key from .env

    from pathlib import Path as _P
    env = {}
    p = _P(__file__).resolve().parents[2] / ".env"
    if p.exists():
        for line in p.read_text().splitlines():
            if line.strip() and not line.strip().startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    assert env.get("LLM_API_KEY"), ".env must carry LLM_API_KEY"
    monkeypatch.setattr(qconfig, "LLM_API_KEY", env["LLM_API_KEY"])
    if env.get("LLM_BASE_URL"):
        monkeypatch.setattr(qconfig, "LLM_BASE_URL", env["LLM_BASE_URL"])

    import services.agent.llm.client as llmclient
    orig = llmclient.llm_available
    llmclient.llm_available = lambda: True
    try:
        r = tc.post(f"{PREFIX}/chat/runs", headers=AUTH,
                    json={"input": "帮我写一个贵州茅台（600519.SH）的5日/20日双均线策略。必须调用 create_strategy 工具创建策略（approval_mode 已是 auto），禁止只用文字回复。",
                          "approval_mode": "auto"})
        cid = r.json()["data"]["conversation_id"]
        final = _wait(lambda: (lambda m: m if m["status"] in ("done", "failed", "cancelled") else None)(_last(_messages(tc, cid))),
                      timeout=240)
        assert final and final["status"] == "done", final
        text_part = next(p for p in final["parts"] if p["kind"] == "text")
        assert text_part["data"]["provider"] == "openai-compat", text_part
        assert any(p["kind"] == "card" and p["data"].get("asset_type") == "strategy" for p in final["parts"])
        # per-call LLM charging via research internal endpoint
        charges = [b for m, p_, b in research.calls if p_ == "/int/wallet-charge"]
        assert charges and all(b.get("amount") == 5 for b in charges)
        patch = next(b for m, p_, b in research.calls if m == "PATCH" and "/strategy/" in p_)
        assert "STRATEGY_PARAMS" in patch["code"] and "handle_bar" in patch["code"]
    finally:
        llmclient.llm_available = orig


def test_dynamic_models_admin_and_rbac(client, monkeypatch):
    tc, _, _ = client
    from qalib.config import INTERNAL_TOKEN
    from services.agent import models_admin

    admin_headers = {"X-Internal-Token": INTERNAL_TOKEN, "X-User-Id": "u-admin", "X-Username": "admin", "X-User-Role": "admin"}
    user_headers = {"X-Internal-Token": INTERNAL_TOKEN, "X-User-Id": "u-user", "X-Username": "demo", "X-User-Role": "user"}

    # Non-admin blocked from /chat/admin/models
    assert tc.get(f"{PREFIX}/chat/admin/models", headers=user_headers).status_code == 403

    # By default demo only sees public models (not restricted agnes-3.0-pro)
    m_user = tc.get(f"{PREFIX}/chat/models", headers=user_headers).json()["data"]
    assert any(m["id"] == "agnes-3.0-flash" for m in m_user)
    assert not any(m["id"] == "agnes-3.0-pro" for m in m_user)

    # Admin sees both public and restricted models
    m_admin = tc.get(f"{PREFIX}/chat/models", headers=admin_headers).json()["data"]
    assert any(m["id"] == "agnes-3.0-pro" for m in m_admin)

    # Unauthorized user cannot run restricted model
    r_deny = tc.post(f"{PREFIX}/chat/runs", headers=user_headers, json={"input": "hello", "model": "agnes-3.0-pro"})
    assert r_deny.status_code == 403

    # Admin creates a new restricted model with custom API key and checks masking
    cr = tc.post(
        f"{PREFIX}/chat/admin/models",
        headers=admin_headers,
        json={
            "id": "custom-quant-1",
            "name": "Custom Quant 1",
            "base_url": "https://api.example.com/v1",
            "api_key": "sk-secret-key-9999",
            "cost_per_call": 20,
            "access_level": "restricted",
            "reasoning_efforts": ["medium", "high"],
        },
    )
    assert cr.status_code == 200, cr.text
    created = cr.json()["data"]
    assert "api_key" not in created
    assert created["has_custom_api_key"] is True
    assert created["api_key_masked"].startswith("sk-") and created["api_key_masked"].endswith("9999")

    # Grant demo access via IAM principal mock
    monkeypatch.setattr(
        models_admin.iam_rpc,
        "get",
        lambda path, **_kw: (
            {"id": "u-admin", "role": "admin", "status": "active", "allowed_models": []}
            if "u-admin" in path
            else {"id": "u-user", "role": "user", "status": "active", "allowed_models": ["custom-quant-1"]}
        ),
    )
    m_user2 = tc.get(f"{PREFIX}/chat/models", headers=user_headers).json()["data"]
    assert any(m["id"] == "custom-quant-1" for m in m_user2)

    # Clean up custom model (non-default can be deleted)
    assert tc.delete(f"{PREFIX}/chat/admin/models/custom-quant-1", headers=admin_headers).status_code == 200
    # Default model cannot be deleted
    assert tc.delete(f"{PREFIX}/chat/admin/models/agnes-3.0-flash", headers=admin_headers).status_code == 400
