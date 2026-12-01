"""Research service unit tests (execution/market RPCs monkeypatched)."""
from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path

_tmp = tempfile.mkdtemp(prefix="qa-research-test-")
os.environ["QA_RESEARCH_DB"] = os.path.join(_tmp, "research.sqlite3")
os.environ["QA_SIM_DB"] = os.path.join(_tmp, "sim.sqlite3")

API_ROOT = Path(__file__).resolve().parents[2]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

import pytest
from fastapi.testclient import TestClient

from services.research import main as research_main
from services.research import runs_service


P = "/quantApi/agent_quant/api"  # research mounts contract routes under the gateway prefix
INTERNAL = {"X-Internal-Token": os.getenv("QA_INTERNAL_TOKEN", "dev-internal")}

STRATEGY_CODE = '''STRATEGY_PARAMS = {
    "symbols": "600519.SH",
    "buy_amount": 200000,
    "ma_window": 5,
}


def initialize(ctx):
    ctx.log("strategy ready")


def handle_bar(ctx, data):
    sym = ctx.params.get("symbols", "600519.SH")
    hist = ctx.history(sym, int(ctx.params.get("ma_window", 5)) + 1)
    if len(hist) < 2:
        return
    ma = sum(b["c"] for b in hist) / len(hist)
    if hist[-1]["c"] > ma and sym not in ctx.positions:
        ctx.buy(sym, 100, "above MA")
'''


class FakeMarket:
    def __init__(self, hs300_symbols=None):
        self.hs300_symbols = hs300_symbols  # None => RPC-failure simulation

    def get(self, path, params=None, **kw):
        if path == "/int/trading-days":
            days = _trading_days(params.get("start"), params.get("end"))
            return days
        if path == "/int/universe":
            if self.hs300_symbols is None:
                raise runs_service.RpcError("market down")
            if not self.hs300_symbols:
                return {"items": []}
            return {"items": [{"symbol": s} for s in self.hs300_symbols]}
        if path == "/int/instruments":
            return {"items": [{"symbol": "600519.SH", "asset_type": "stock"},
                              {"symbol": "600036.SH", "asset_type": "stock"}]}
        raise AssertionError(f"unexpected market call {path}")


class FakeExecution:
    def __init__(self):
        self.jobs = []

    def post(self, path, body=None, **kw):
        assert path == "/int/execute"
        self.jobs.append(body)
        return {"run_id": body["run_id"], "status": "accepted"}


def _trading_days(start, end):
    from datetime import date, timedelta
    s = date.fromisoformat(str(start)[:10])
    e = date.fromisoformat(str(end)[:10])
    out = []
    while s <= e:
        if s.weekday() < 5:
            out.append(s.isoformat())
        s += timedelta(days=1)
    return out


@pytest.fixture(scope="module")
def client():
    runs_service.market = FakeMarket()
    runs_service.execution = FakeExecution()
    with TestClient(research_main.app) as c:
        yield c


@pytest.fixture(scope="module")
def h(client):
    r = client.post(f"{P}/auth/register", json={"username": "res1", "password": "pass123456"})
    if r.status_code != 201:
        r = client.post(f"{P}/auth/login", json={"username": "res1", "password": "pass123456"})
        assert r.status_code == 200, r.text
    else:
        assert r.json()["data"]["token"].count(".") == 2
    return {"Authorization": f"Bearer {r.json()['data']['token']}"}


def _detail_metrics():
    return {"total_return": 0.12, "sharpe": 1.3, "max_drawdown": -0.05, "trade_count": 3}


def test_register_login_jwt(client):
    client.post(f"{P}/auth/register", json={"username": "res1", "password": "pass123456"})
    r = client.post(f"{P}/auth/login", json={"username": "res1", "password": "pass123456"})
    assert r.status_code == 200 and r.json()["data"]["token"].count(".") == 2
    r = client.get(f"{P}/strategy/page")  # no auth
    assert r.status_code == 401 and r.json()["code"] == 40101


def test_strategy_crud_and_revision_conflict(client, h):
    r = client.post(f"{P}/strategy", headers=h,
                    json={"name": "res策略", "market": "stock", "reference_market": "stock"})
    assert r.status_code == 201
    sid = r.json()["data"]["id"]
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    rev = r.json()["data"]["revision"]
    r = client.patch(f"{P}/strategy/{sid}", headers=h, json={"name": "x", "revision": rev + 99})
    assert r.status_code == 409 and r.json()["code"] == 40901
    r = client.patch(f"{P}/strategy/{sid}", headers=h, json={"code": STRATEGY_CODE, "revision": rev})
    assert r.status_code == 200


def test_validate_code(client, h):
    r = client.post(f"{P}/strategy/validate-code", headers=h,
                    json={"code": STRATEGY_CODE, "market": "stock", "reference_market": "stock"})
    assert r.status_code == 200 and r.json()["data"]["ok"] is True


def test_backtest_via_execution_callback(client, h):
    exec_fake = FakeExecution()
    runs_service.execution = exec_fake
    runs_service.market = FakeMarket()

    r = client.post(f"{P}/strategy", headers=h,
                    json={"name": "回测策略", "market": "stock", "reference_market": "stock"})
    sid = r.json()["data"]["id"]
    rev = client.get(f"{P}/strategy/{sid}", headers=h).json()["data"]["revision"]
    client.patch(f"{P}/strategy/{sid}", headers=h, json={"code": STRATEGY_CODE, "revision": rev})

    r = client.post(f"{P}/strategy/run-backtest/{sid}", headers=h,
                    json={"backtest": {"period_start": "20240102", "period_end": "20240329"}})
    assert r.status_code == 201, r.text
    run_id = r.json()["data"]["run_id"]
    assert exec_fake.jobs and exec_fake.jobs[-1]["run_id"] == run_id
    job = exec_fake.jobs[-1]
    assert job["kind"] == "backtest" and job["dates"] and "600519.SH" in job["symbols"]

    # internal callbacks (from execution)
    r = client.post(f"{P}/int/runs/{run_id}/progress", headers=INTERNAL,
                    json={"stage": "running", "percent": 45, "message": "回放"})
    assert r.status_code == 200
    r = client.get(f"{P}/int/runs/{run_id}/cancel-requested", headers=INTERNAL)
    assert r.json()["data"] is False
    r = client.post(f"{P}/int/runs/{run_id}/result", headers=INTERNAL, json={
        "status": "succeeded",
        "result": {"equity": [{"ts": "2024-01-02", "equity": 1000000},
                              {"ts": "2024-03-29", "equity": 1120000}],
                   "trades": [{"ts": "2024-01-03", "symbol": "600519.SH", "side": "buy",
                               "offset": "open", "price": 1700.0, "qty": 100, "fee": 42.5, "reason": "above MA"}],
                   "account_summary": {"init_cash": 1000000, "final_equity": 1120000,
                                       "total_fee": 42.5, "total_pnl": 120000},
                   "symbol_performance": [], "log": []},
        "metrics": _detail_metrics(),
        "data_version": "AKSHARE-v1", "data_source": "akshare",
    })
    assert r.status_code == 200

    # detail reflects callback, incl. data_source transparency
    d = client.get(f"{P}/strategy-runs/{run_id}", headers=h).json()["data"]
    assert d["status"] == "succeeded"
    assert d["metrics"]["total_return"] == 0.12
    assert d["data_version"] == "AKSHARE-v1" and d["data_source"] == "akshare"
    equity_before = d["equity"]

    # notification produced
    n = client.get("/quantApi/systemMessage/summary", headers=h).json()["data"]
    assert n["unreadCount"] >= 1

    # wallet was charged for the backtest
    w = client.get("/quantApi/userWallet/myWallet", headers=h).json()["data"]
    assert w["computingPower"] < 10000

    # snapshot invariant: change code, old run unchanged
    rev2 = client.get(f"{P}/strategy/{sid}", headers=h).json()["data"]["revision"]
    client.patch(f"{P}/strategy/{sid}", headers=h,
                 json={"code": STRATEGY_CODE.replace("200000", "10000"), "revision": rev2})
    d2 = client.get(f"{P}/strategy-runs/{run_id}", headers=h).json()["data"]
    assert d2["equity"] == equity_before and d2["code"] == STRATEGY_CODE

    # SSE emits progress then run_finished and closes
    with client.stream("GET", f"{P}/strategy-runs/{run_id}/stream", headers=h) as resp:
        assert resp.headers["content-type"].startswith("text/event-stream")
        events = []
        for line in resp.iter_lines():
            if line.startswith("event: "):
                events.append(line[7:])
        assert "progress" in events and events[-1] == "run_finished"

    # internal read models for simulation/agent
    r = client.post(f"{P}/strategy/{sid}/versions", headers=h, json={"name": "v1"})
    vid = r.json()["data"]["version_id"]
    r = client.get(f"{P}/int/strategy-versions/{vid}", headers=INTERNAL)
    assert r.json()["data"]["code"] == STRATEGY_CODE.replace("200000", "10000")
    r = client.get(f"{P}/int/strategies/{sid}", headers=INTERNAL)
    assert r.json()["data"]["id"] == sid

    # internal auth enforced
    r = client.post(f"{P}/int/runs/{run_id}/progress", json={"stage": "x", "percent": 1})
    assert r.status_code == 401

    # internal wallet-charge / notify (agent orchestrator)
    uid = client.get(f"{P}/auth/me", headers=h).json()["data"]["user"]["id"]
    r = client.post(f"{P}/int/wallet-charge", headers=INTERNAL,
                    json={"user_id": uid, "amount": 5, "reason": "LLM 调用"})
    assert r.status_code == 200 and r.json()["data"]["charged"] == 5
    r = client.post(f"{P}/int/wallet-charge", headers=INTERNAL,
                    json={"user_id": uid, "amount": 10**9, "reason": "超额"})
    assert r.status_code == 402 and r.json()["code"] == 41001
    r = client.post(f"{P}/int/notify", headers=INTERNAL,
                    json={"user_id": uid, "title": "t", "content": "c", "type": "task"})
    assert r.status_code == 200


def test_factor_analysis_hs300_pool(client, h):
    """stock_pool=沪深300 pulls a 50-symbol universe from market /int/universe."""
    exec_fake = FakeExecution()
    saved_market = runs_service.market
    runs_service.execution = exec_fake
    runs_service.market = FakeMarket(hs300_symbols=[f"6{i:05d}.SH" for i in range(80)])
    try:
        r = client.post(f"{P}/factor", headers=h,
                        json={"name": "池因子", "market": "stock", "code_type": "formula",
                              "code": "rank(close / delay(close, 5))"})
        assert r.status_code == 201, r.text
        fid = r.json()["data"]["id"]
        r = client.post(f"{P}/factor/run-analysis/{fid}", headers=h,
                        json={"stock_pool": "沪深300"})
        assert r.status_code == 201, r.text
        job = exec_fake.jobs[-1]
        assert job["kind"] == "factor"
        assert len(job["symbols"]) == 50 and job["symbols"][0] == "600000.SH"

        # RPC failure / empty universe falls back to the demo pool, no error
        runs_service.market = FakeMarket(hs300_symbols=None)
        r = client.post(f"{P}/factor/run-analysis/{fid}", headers=h,
                        json={"stock_pool": "沪深300"})
        assert r.status_code == 201
        assert len(exec_fake.jobs[-1]["symbols"]) == 9
    finally:
        runs_service.market = saved_market


def test_tuning_counts_baseline_in_finished_100_percent(client, h):
    import time
    saved_exec, saved_market = runs_service.execution, runs_service.market

    class AutoSuccessExec:
        def post(self, path, json_body=None, **kw):
            rid = json_body["run_id"]
            client.post(f"{P}/int/runs/{rid}/result", headers=INTERNAL, json={
                "status": "succeeded",
                "result": {"equity": [{"ts": "2024-01-02", "equity": 1000000}, {"ts": "2024-03-29", "equity": 1080000}], "trades": [], "log": []},
                "metrics": _detail_metrics(),
                "data_version": "SYNTH-v1", "data_source": "synthetic",
            })
            return {"accepted": True}

    runs_service.execution = AutoSuccessExec()
    runs_service.market = FakeMarket()
    try:
        sid = client.post(f"{P}/strategy", headers=h,
                          json={"name": "调优计数测试", "market": "stock", "reference_market": "stock"}).json()["data"]["id"]
        rev = client.get(f"{P}/strategy/{sid}", headers=h).json()["data"]["revision"]
        client.patch(f"{P}/strategy/{sid}", headers=h, json={"code": STRATEGY_CODE, "revision": rev})
        res = client.post(f"{P}/strategy/{sid}/parameter-tunings", headers=h,
                          json={"objective": "sharpe", "param_space": {"window": [5, 10, 15, 20]}}).json()["data"]
        tid = res["tuning_id"]
        detail = None
        for _ in range(30):
            detail = client.get(f"{P}/strategy-parameter-tunings/{tid}", headers=h).json()["data"]
            if detail["status"] == "succeeded":
                break
            time.sleep(0.15)
        assert detail and detail["status"] == "succeeded"
        # 4 candidates + 1 baseline = 5 total AND 5 finished (100%)
        assert detail["total"] == 5 and detail["finished"] == 5
        assert detail["candidates"][0]["run_id"] == detail["baseline_run_id"]
        cand_id = detail["candidates"][1]["run_id"]
        ap = client.post(f"{P}/strategy-parameter-tunings/{tid}/runs/{cand_id}/apply", headers=h)
        assert ap.status_code == 200
        detail2 = client.get(f"{P}/strategy-parameter-tunings/{tid}", headers=h).json()["data"]
        applied_row = next(c for c in detail2["candidates"] if c["run_id"] == cand_id)
        assert applied_row["applied_at"] is not None
    finally:
        runs_service.execution, runs_service.market = saved_exec, saved_market
