"""Real-LLM tests against the Agnes OpenAI-compatible endpoint.

Run explicitly:  .venv/bin/python -m pytest tests/test_chat_llm.py --run-llm
Default: skipped (CI must not depend on external LLM availability).
"""
from __future__ import annotations

import os
import sys
import time

import pytest

from app.core import config

PREFIX = "/pandaApi/agent_quant/api"


def _run_llm_requested() -> bool:
    if os.getenv("QA_RUN_LLM") == "1":
        return True
    return "--run-llm" in sys.argv


pytestmark = [
    pytest.mark.llm,
    pytest.mark.skipif(not _run_llm_requested(), reason="real LLM test; run with --run-llm"),
]


def _uid(headers):
    from app.models.db import db
    token = headers["Authorization"].split(" ", 1)[1]
    return db.one("SELECT user_id FROM tokens WHERE token=?", (token,))["user_id"]


def _wait(predicate, timeout=240.0, interval=1.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        v = predicate()
        if v:
            return v
        time.sleep(interval)
    return None


def _load_env_llm():
    """The shared conftest blanks LLM_API_KEY; reload the real values from apps/api/.env."""
    from pathlib import Path
    env = {}
    p = Path(__file__).resolve().parents[1] / ".env"
    if p.exists():
        for line in p.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


@pytest.fixture(autouse=True)
def real_llm(monkeypatch):
    from app.core import config
    env = _load_env_llm()
    if env.get("LLM_API_KEY"):
        monkeypatch.setattr(config, "LLM_API_KEY", env["LLM_API_KEY"])
    if env.get("LLM_BASE_URL"):
        monkeypatch.setattr(config, "LLM_BASE_URL", env["LLM_BASE_URL"])
    if env.get("LLM_MODEL"):
        monkeypatch.setattr(config, "LLM_MODEL", env["LLM_MODEL"])
    yield config


def test_llm_generates_validatable_strategy(client, auth_headers, real_llm):
    assert real_llm.LLM_API_KEY, ".env must carry LLM_API_KEY for this test"
    r = client.post(f"{PREFIX}/chat/runs", headers=auth_headers, json={
        "input": "帮我写一个贵州茅台（600519.SH）的5日/20日双均线策略，直接创建策略即可。",
        "approval_mode": "auto",
        "model": config.LLM_MODEL,
    })
    assert r.status_code == 202, r.text
    data = r.json()["data"]
    cid = data["conversation_id"]

    def _done():
        r2 = client.get(f"{PREFIX}/chat/conversations/{cid}/messages", headers=auth_headers)
        msgs = r2.json()["data"]["messages"]
        if not msgs:
            return None
        last = msgs[-1]
        return last if last["status"] in ("done", "failed", "cancelled") else None

    final = _wait(_done)
    assert final is not None, "agent run did not finish in time"
    assert final["status"] == "done", final
    assert any(p["kind"] == "card" and p["data"].get("asset_type") == "strategy" for p in final["parts"]), final["parts"]
    text_part = next(p for p in final["parts"] if p["kind"] == "text")
    assert text_part["data"]["provider"] == "openai-compat", text_part

    card = next(p for p in final["parts"] if p["kind"] == "card" and p["data"].get("asset_type") == "strategy")
    from app.engine.validator import validate_strategy_code
    from app.services.assets_service import get_strategy
    strat = get_strategy(_uid(auth_headers), card["data"]["id"])
    v = validate_strategy_code(strat["code"], strat["market"], strat["reference_market"])
    assert v["ok"], f"LLM-generated code failed validation: {v['errors']}"
    assert "handle_bar" in strat["code"] and "STRATEGY_PARAMS" in strat["code"]
