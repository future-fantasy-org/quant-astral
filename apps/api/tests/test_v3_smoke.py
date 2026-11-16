"""v3 integration smoke test — runs only when the gateway (:8000) is up with all services.

Usage: start services first (apps/api/scripts/dev.py), then
    pytest tests/test_v3_smoke.py -q
"""
from __future__ import annotations

import time
import uuid

import httpx
import pytest

GATEWAY = "http://127.0.0.1:8000"
API = GATEWAY + "/pandaApi/agent_quant/api"

STRATEGY_CODE = '''STRATEGY_PARAMS = {"fast": 5, "slow": 20, "symbols": ["600519.SH"]}

def initialize(ctx):
    ctx.state = {}

def handle_bar(ctx, data):
    p = ctx.params
    for sym in p["symbols"]:
        hist = ctx.history(sym, p["slow"] + 1)
        if len(hist) < p["slow"] + 1:
            continue
        fast = sum(b["c"] for b in hist[-p["fast"]:]) / p["fast"]
        slow = sum(b["c"] for b in hist[-p["slow"]:]) / p["slow"]
        pos = ctx.positions.get(sym)
        if fast > slow and not pos:
            qty = int(ctx.cash // (hist[-1]["c"] * 100)) * 100
            if qty > 0:
                ctx.buy(sym, qty, "金叉")
        elif fast < slow and pos:
            ctx.sell(sym, pos["qty"], "死叉")
'''


def gateway_up() -> bool:
    try:
        with httpx.Client(timeout=2.0) as c:
            return c.get(GATEWAY + "/healthz").status_code == 200
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not gateway_up(), reason="v3 services not running on :8000")


@pytest.fixture(scope="module")
def client():
    with httpx.Client(timeout=120.0, base_url=GATEWAY) as c:
        r = c.post(API + "/auth/register", json={"username": f"smoke_{uuid.uuid4().hex[:8]}", "password": "pass123456"})
        token = r.json()["data"]["token"]
        c.headers["Authorization"] = f"Bearer {token}"
        yield c


def _poll_run(client: httpx.Client, kind: str, run_id: str, timeout: float = 120.0) -> dict:
    path = f"{API}/{'strategy-runs' if kind == 'backtest' else 'factor-runs'}/{run_id}"
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(path).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return d
        time.sleep(2)
    pytest.fail(f"run {run_id} did not finish in {timeout}s")


def test_health_all_services(client):
    data = client.get("/healthz").json()
    assert data["status"] == "ok"
    assert set(data["services"].values()) == {"ok"}


def test_market_real_or_fallback(client):
    d = client.get(API + "/market/klines", params={"market": "futures", "symbol": "RB", "period": "1d", "limit": 30}).json()["data"]
    assert d["bars"]
    assert d["data_source"] in ("akshare", "synthetic")
    assert d["data_version"] in ("AKSHARE-v1", "SYNTHETIC-v2")


def test_backtest_chain_with_data_source(client):
    sid = client.post(API + "/strategy", json={"name": "冒烟双均线", "description": "v3 smoke",
                                               "market": "stock", "reference_market": "stock"}).json()["data"]["id"]
    rev = client.get(API + f"/strategy/{sid}").json()["data"]["revision"]
    r = client.patch(API + f"/strategy/{sid}", json={"code": STRATEGY_CODE, "revision": rev})
    assert r.json()["code"] == 0
    v = client.post(API + "/strategy/validate-code",
                    json={"code": STRATEGY_CODE, "market": "stock", "reference_market": "stock"}).json()["data"]
    assert v["ok"] is True
    run_id = client.post(API + f"/strategy/run-backtest/{sid}", json={},
                         headers={"Idempotency-Key": uuid.uuid4().hex}).json()["data"]["run_id"]
    d = _poll_run(client, "backtest", run_id)
    assert d["status"] == "succeeded", d.get("error")
    assert d["metrics"]["trade_count"] > 0
    assert d["data_source"] in ("akshare", "synthetic")
    assert d["equity"]
    csv = client.get(API + f"/strategy-runs/{run_id}/trades.csv")
    assert csv.status_code == 200 and csv.text.startswith("\ufeff")


def test_factor_analysis_chain(client):
    fid = client.post(API + "/factor", json={"name": "冒烟动量", "description": "v3 smoke", "market": "stock"}).json()["data"]["id"]
    client.patch(API + f"/factor/{fid}", json={"revision": 1, "code": "close / delay(close, 20) - 1", "code_type": "formula"})
    run_id = client.post(API + f"/factor/run-analysis/{fid}",
                         json={"period_start": "2024-06-01", "period_end": "2025-11-01"}).json()["data"]["run_id"]
    d = _poll_run(client, "factor", run_id)
    assert d["status"] == "succeeded", d.get("error")
    assert d["factor_data"]["ic_mean"] is not None
    assert len(d["group_return"]) == 5


def test_chat_agent_run(client):
    r = client.post(API + "/chat/runs", json={"input": "查看螺纹钢主连RB的最新行情",
                                              "approval_mode": "auto", "model": "agnes-3.0-flash",
                                              "reasoning_effort": "low"})
    assert r.status_code == 202 and r.json()["code"] == 0
    run_id = r.json()["data"]["run_id"]
    deadline = time.time() + 90
    finished = False
    while time.time() < deadline:
        with client.stream("GET", API + f"/chat/runs/{run_id}/events", timeout=10.0) as resp:
            body = "".join(chunk.decode() for chunk in resp.iter_raw())
        if "run_finished" in body:
            finished = True
            break
        time.sleep(3)
    assert finished, "chat run did not finish"


def test_simulation_chain(client):
    sid = client.post(API + "/strategy", json={"name": "冒烟仿真策略", "description": "", "market": "stock",
                                               "reference_market": "stock"}).json()["data"]["id"]
    client.patch(API + f"/strategy/{sid}", json={"code": STRATEGY_CODE, "revision": 1})
    run_id = client.post(API + f"/strategy/run-backtest/{sid}", json={},
                         headers={"Idempotency-Key": uuid.uuid4().hex}).json()["data"]["run_id"]
    d = _poll_run(client, "backtest", run_id)
    assert d["status"] == "succeeded"
    vid = client.post(API + f"/strategy/{sid}/versions", json={"run_id": run_id, "name": "smoke"}).json()["data"]["version_id"]
    aid = client.post(API + "/simulation-accounts", json={"strategy_id": sid, "version_id": vid,
                                                          "name": "冒烟仿真", "init_cash": 200000}).json()["data"]["id"]
    assert client.post(API + f"/simulation-accounts/{aid}/start").json()["code"] == 0
    time.sleep(12)
    funds = client.get(f"/pandaApi/poc/trade/simulation-accounts/{aid}/funds").json()["data"]
    assert funds["netValue"] >= 0.99
    assert client.post(API + f"/simulation-accounts/{aid}/stop").json()["code"] == 0
