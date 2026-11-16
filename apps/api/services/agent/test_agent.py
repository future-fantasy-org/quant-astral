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

PREFIX = "/pandaApi/agent_quant/api"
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
            return {"id": path.split("/")[-1], "revision": 2}
        if method == "PATCH" and "/factor/" in path:
            return {"id": path.split("/")[-1], "revision": 2}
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
