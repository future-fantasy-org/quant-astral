"""Offline (deterministic) full-chain tests: run -> approval -> strategy created -> SSE events."""
from __future__ import annotations

import json
import time

import pytest

from app.core import config

PREFIX = "/pandaApi/agent_quant/api"


@pytest.fixture(autouse=True)
def force_offline(monkeypatch):
    monkeypatch.setattr(config, "LLM_API_KEY", "")
    yield


def _wait(predicate, timeout=60.0, interval=0.4):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(interval)
    return None


def _messages(client, headers, conversation_id):
    r = client.get(f"{PREFIX}/chat/conversations/{conversation_id}/messages", headers=headers)
    assert r.status_code == 200 and r.json()["code"] == 0, r.text
    return r.json()["data"]


def test_conversations_crud(client, auth_headers):
    r = client.post(f"{PREFIX}/chat/conversations", headers=auth_headers, json={"title": "测试会话"})
    assert r.status_code == 201 and r.json()["code"] == 0
    cid = r.json()["data"]["id"]

    r = client.get(f"{PREFIX}/chat/conversations", headers=auth_headers)
    data = r.json()["data"]
    assert any(c["id"] == cid for c in data["items"])
    item = next(c for c in data["items"] if c["id"] == cid)
    assert set(item) >= {"id", "title", "last_message_at", "pinned", "archived", "active", "unread"}

    r = client.patch(f"{PREFIX}/chat/conversations/{cid}", headers=auth_headers, json={"pinned": True})
    assert r.json()["data"]["pinned"] is True

    r = client.delete(f"{PREFIX}/chat/conversations/{cid}", headers=auth_headers)
    assert r.json()["code"] == 0
    r = client.get(f"{PREFIX}/chat/conversations", headers=auth_headers)
    assert not any(c["id"] == cid for c in r.json()["data"]["items"])


def test_offline_strategy_flow_with_approval(client, auth_headers):
    r = client.post(f"{PREFIX}/chat/runs", headers=auth_headers,
                    json={"input": "帮我写一个贵州茅台的均线策略", "approval_mode": "ask"})
    assert r.status_code == 202, r.text
    payload = r.json()["data"]
    assert payload["status"] == "queued"
    assert payload["events_url"].endswith(f"/chat/runs/{payload['run_id']}/events")
    cid, run_id = payload["conversation_id"], payload["run_id"]

    # wait until approval part appears
    approval = _wait(lambda: _find_part(client, auth_headers, cid, "approval"))
    assert approval, "approval part never appeared"
    approval_id = approval["data"]["approval_id"]

    # draft endpoint
    r = client.get(f"{PREFIX}/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/draft", headers=auth_headers)
    assert r.status_code == 200 and r.json()["code"] == 0, r.text
    draft = r.json()["data"]["draft"]
    assert draft["code"] and "STRATEGY_PARAMS" in draft["code"]

    # resolve approve
    r = client.post(f"{PREFIX}/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve",
                    headers=auth_headers, json={"decision": "approve"})
    assert r.status_code == 200 and r.json()["data"]["status"] == "approved"

    # wait for run to finish
    def _finished():
        data = _messages(client, auth_headers, cid)
        last = data["messages"][-1]
        return last if last["status"] in ("done", "failed", "cancelled") else None
    final = _wait(_finished, timeout=90)
    assert final is not None and final["status"] == "done", final

    parts = final["parts"]
    kinds = {p["kind"] for p in parts}
    assert "text" in kinds and "activity" in kinds and "card" in kinds and "approval" in kinds
    card = next(p for p in parts if p["kind"] == "card")
    assert card["data"]["asset_type"] == "strategy"
    assert final["content"]  # assistant replied with text
    text_part = next(p for p in parts if p["kind"] == "text")
    assert text_part["data"]["provider"] == "offline"

    # strategy really persisted and validates
    from app.engine.validator import validate_strategy_code
    from app.services.assets_service import get_strategy
    sid = card["data"]["id"]
    strat = get_strategy(_uid(auth_headers), sid)
    v = validate_strategy_code(strat["code"], strat["market"], strat["reference_market"])
    assert v["ok"], v["errors"]
    assert "600519.SH" in strat["code"]

    # conversation artifact linked
    from app.models.db import db
    assert db.one("SELECT 1 FROM conversation_artifacts WHERE conversation_id=? AND asset_type='strategy' AND asset_id=?", (cid, sid))

    # SSE events replay contains run_finished + earlier events with increasing seq
    events = _stream_events(client, auth_headers, run_id)
    types = [e["event"] for e in events]
    assert types[0] == "run_started"
    assert "part_created" in types and "tool_call" in types and "approval_required" in types
    assert types[-1] == "run_finished"
    seqs = [e["id"] for e in events]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
    finished = json.loads(events[-1]["data"])
    assert finished["status"] == "succeeded"


def test_offline_market_query_and_feedback(client, auth_headers):
    r = client.post(f"{PREFIX}/chat/runs", headers=auth_headers,
                    json={"input": "查一下贵州茅台行情", "approval_mode": "auto"})
    payload = r.json()["data"]
    cid = payload["conversation_id"]

    def _done():
        data = _messages(client, auth_headers, cid)
        last = data["messages"][-1]
        return last if last["status"] in ("done", "failed", "cancelled") else None
    final = _wait(_done)
    assert final and final["status"] == "done"
    assert "600519" in final["content"] or "贵州茅台" in final["content"]

    # feedback mutual exclusion
    mid = final["id"]
    r = client.put(f"{PREFIX}/chat/messages/{mid}/feedback", headers=auth_headers, json={"feedback": "like"})
    assert r.json()["data"]["feedback"] == "like"
    r = client.put(f"{PREFIX}/chat/messages/{mid}/feedback", headers=auth_headers, json={"feedback": "dislike"})
    assert r.json()["data"]["feedback"] == "dislike"
    r = client.put(f"{PREFIX}/chat/messages/{mid}/feedback", headers=auth_headers, json={"feedback": None})
    assert r.json()["data"]["feedback"] is None


def test_models_templates_translate(client, auth_headers):
    r = client.get(f"{PREFIX}/chat/models", headers=auth_headers)
    models = r.json()["data"]
    assert models and models[0]["reasoning_efforts"] == ["low", "medium", "high"]

    r = client.get(f"{PREFIX}/chat/templates", headers=auth_headers)
    templates = r.json()["data"]
    groups = {t["group"] for t in templates}
    assert any(g.startswith("策略-股票") for g in groups)
    assert any(g == "因子" for g in groups) and any(g == "QuantSkill" for g in groups)
    assert any(t.get("auto_backtest") for t in templates)

    code = "BUY: MA5 > MA20 AND CLOSE > MA20 FOR 600519.SH; SELL: MA5 < MA20;"
    r = client.post(f"{PREFIX}/chat/translate", headers=auth_headers,
                    json={"source_platform": "tbqy", "code": code})
    assert r.status_code == 202, r.text
    data = r.json()["data"]
    assert data["run_id"] and data["conversation_id"]
    # default approval_mode=ask: settle the approval first, then expect terminal
    approval = _wait(lambda: _find_part(client, auth_headers, data["conversation_id"], "approval"), timeout=60)
    assert approval, "translate flow never produced an approval"
    rr = client.post(f"{PREFIX}/chat/runs/{data['run_id']}/strategy-create-approvals/{approval['data']['approval_id']}/resolve",
                     headers=auth_headers, json={"decision": "approve"})
    assert rr.json()["code"] == 0, rr.text
    final = _wait(lambda: _last_if_done(client, auth_headers, data["conversation_id"]), timeout=90)
    assert final and final["status"] == "done", final
    assert any(p["kind"] == "card" and p["data"].get("asset_type") == "strategy" for p in final["parts"]), final["parts"]


def test_skill_flow(client, auth_headers):
    r = client.get(f"{PREFIX}/quant-skills", headers=auth_headers)
    skills = r.json()["data"]["items"]
    assert {s["id"] for s in skills} >= {"market_risk_radar", "ma_cross_scan", "rolling_beta", "pair_correlation", "crowding_monitor"}
    assert skills[0]["inputs"] is not None

    r = client.post(f"{PREFIX}/chat/runs", headers=auth_headers,
                    json={"input": "运行市场风险雷达技能", "skill_ids": ["market_risk_radar"], "approval_mode": "auto"})
    payload = r.json()["data"]
    final = _wait(lambda: _last_if_done(client, auth_headers, payload["conversation_id"]), timeout=120)
    assert final and final["status"] == "done", final
    card = next((p for p in final["parts"] if p["kind"] == "card" and p["type"] == "card/skill_run"), None)
    assert card, final["parts"]

    r = client.get(f"{PREFIX}/quant-skill-runs/page", headers=auth_headers,
                   params={"conversation_id": payload["conversation_id"]})
    items = r.json()["data"]["items"]
    assert items and items[0]["status"] == "succeeded"
    assert items[0]["validation_status"] == "passed"
    art = [a for a in items[0]["artifacts"] if a["kind"] == "generated"]
    assert any(a["path"] == "report.md" for a in art)
    # download artifact (path safety)
    dl = client.get(items[0]["artifacts"][0]["download_url"], headers=auth_headers)
    assert dl.status_code == 200
    # path traversal rejected
    srun = items[0]
    r = client.get(f"{PREFIX}/quant-skill-runs/{srun['skill_id']}/{srun['run_id']}/files/../../app/models/db.py", headers=auth_headers)
    assert r.status_code == 404 or r.status_code == 400


# ---------------------------------------------------------------- helpers

def _uid(headers):
    from app.models.db import db
    token = headers["Authorization"].split(" ", 1)[1]
    return db.one("SELECT user_id FROM tokens WHERE token=?", (token,))["user_id"]


def _find_part(client, headers, cid, kind, _status_ok=False):
    data = _messages(client, headers, cid)
    if not data["messages"]:
        return None
    last = data["messages"][-1]
    for p in last.get("parts") or []:
        if p.get("kind") == kind:
            return p
    return None


def _last_if_done(client, headers, cid):
    data = _messages(client, headers, cid)
    if not data["messages"]:
        return None
    last = data["messages"][-1]
    return last if last["status"] in ("done", "failed", "cancelled") else None


def _stream_events(client, headers, run_id):
    events = []
    with client.stream("GET", f"{PREFIX}/chat/runs/{run_id}/events", headers=headers) as resp:
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("text/event-stream")
        current = {}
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
