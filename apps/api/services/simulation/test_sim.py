"""Simulation service unit tests (research/market RPCs monkeypatched)."""
from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path

_tmp = tempfile.mkdtemp(prefix="qa-sim-test-")
os.environ["QA_SIM_DB"] = os.path.join(_tmp, "sim.sqlite3")
os.environ["QA_RESEARCH_DB"] = os.path.join(_tmp, "research.sqlite3")

API_ROOT = Path(__file__).resolve().parents[2]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

import pytest
from fastapi.testclient import TestClient

from services.simulation import main as sim_main
from services.simulation import service

SIM_CODE = '''STRATEGY_PARAMS = {"symbols": "600519.SH", "buy_qty": 200}


def initialize(ctx):
    ctx.log("ready")


def handle_bar(ctx, data):
    sym = ctx.params.get("symbols")
    if sym in data:
        ctx.buy(sym, ctx.params.get("buy_qty", 200), "first bars")
'''


class FakeResearch:
    def __init__(self):
        self.strategies = {}
        self.versions = {}

    def get(self, path, params=None, **kw):
        if path.startswith("/int/strategies/"):
            sid = path.rsplit("/", 1)[-1]
            return self.strategies.get(sid)
        if path.startswith("/int/strategy-versions/"):
            vid = path.rsplit("/", 1)[-1]
            return self.versions.get(vid)
        raise AssertionError(f"unexpected research call {path}")


class FakeMarket:
    def get(self, path, params=None, **kw):
        if path == "/int/last-daily":
            return {"bar": {"ts": "2026-11-13", "o": 1690.0, "h": 1710.0, "l": 1680.0,
                            "c": 1705.0, "v": 1000, "a": 1705000.0},
                    "data_source": "akshare"}
        raise AssertionError(f"unexpected market call {path}")


@pytest.fixture(scope="module")
def client():
    fr = FakeResearch()
    fr.strategies["st-1"] = {
        "id": "st-1", "name": "仿真源策略", "market": "stock", "reference_market": "stock",
        "user_id": "u1", "code": SIM_CODE, "parameters": {"strategy": {"symbols": "600519.SH"}},
    }
    fr.versions["v-1"] = {
        "id": "v-1", "strategy_id": "st-1", "version_number": 1, "name": "v1",
        "code": SIM_CODE, "parameters": {"strategy": {"symbols": "600519.SH"}},
        "market": "stock", "reference_market": "stock", "strategy_name": "仿真源策略", "user_id": "u1",
    }
    service.research = fr
    service.market = FakeMarket()
    with TestClient(sim_main.app) as c:
        yield c


@pytest.fixture(scope="module")
def h(client):
    # JWT identity directly (gateway normally injects X-User-Id + internal token)
    from qalib.jwt_auth import issue_jwt
    return {"Authorization": f"Bearer {issue_jwt('u1', 'tester')}"}


A = "/pandaApi/agent_quant/api"
T = "/pandaApi/poc/trade/simulation-accounts"


def test_account_lifecycle(client, h):
    # version ownership check
    r = client.post(f"{A}/simulation-accounts", headers=h,
                    json={"strategy_id": "st-1", "version_id": "v-nope", "init_cash": 1000})
    assert r.status_code == 404

    r = client.post(f"{A}/simulation-accounts", headers=h,
                    json={"strategy_id": "st-1", "version_id": "v-1", "name": "我的仿真",
                          "init_cash": 500000})
    assert r.status_code == 201, r.text
    aid = r.json()["data"]["id"]
    assert r.json()["data"]["status"] == "stopped"

    r = client.get(f"{A}/simulation-accounts/{aid}", headers=h)
    d = r.json()["data"]
    assert d["strategy_name"] == "仿真源策略" and d["trading_status"] == "stopped"

    r = client.get(f"{A}/simulation-accounts", headers=h)
    assert any(i["id"] == aid for i in r.json()["data"]["items"])

    # start -> ticks
    r = client.post(f"{A}/simulation-accounts/{aid}/start", headers=h)
    assert r.status_code == 200
    deadline = time.time() + 15
    n_bars = 0
    while time.time() < deadline:
        r = client.get(f"{T}/{aid}/curves/minute", headers=h)
        n_bars = len(r.json()["data"]["bars"])
        if n_bars >= 6:
            break
        time.sleep(0.5)
    assert n_bars >= 6, "sim clock did not advance"

    # trading data assembled from sim_state
    r = client.get(f"{T}/{aid}/funds", headers=h)
    assert "availableFunds" in r.json()["data"]
    r = client.get(f"{T}/{aid}/orders", headers=h)
    assert r.json()["data"]["total"] >= 1
    r = client.get(f"{T}/{aid}/positions", headers=h)
    assert r.json()["data"]["total"] >= 1
    r = client.get(f"{T}/{aid}/source", headers=h)
    assert "handle_bar" in r.json()["data"]["code"]
    r = client.get(f"{T}/{aid}/performance", headers=h, params={"range": "all"})
    assert "drawdown" in r.json()["data"]

    # stop
    r = client.post(f"{A}/simulation-accounts/{aid}/stop", headers=h)
    assert r.status_code == 200
    time.sleep(1.5)
    r = client.get(f"{A}/simulation-accounts/{aid}", headers=h)
    assert r.json()["data"]["trading_status"] == "stopped"

    # restart = stop + start
    r = client.post(f"{A}/simulation-accounts/{aid}/restart", headers=h)
    assert r.status_code == 200
    client.post(f"{A}/simulation-accounts/{aid}/stop", headers=h)

    # delete requires matching confirm_name
    r = client.delete(f"{A}/simulation-accounts/{aid}?confirm_name=wrong", headers=h)
    assert r.status_code == 400
    r = client.delete(f"{A}/simulation-accounts/{aid}?confirm_name=我的仿真", headers=h)
    assert r.status_code == 200
