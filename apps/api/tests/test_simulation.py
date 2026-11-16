import time

from tests.conftest import P

T = "/pandaApi/poc/trade/simulation-accounts"

SIM_CODE = '''STRATEGY_PARAMS = {"symbols": "600519.SH", "buy_qty": 200}


def initialize(ctx):
    ctx.state["bought"] = False


def handle_bar(ctx, data):
    sym = ctx.params.get("symbols")
    if not ctx.state.get("bought") and sym in data:
        ctx.buy(sym, ctx.params.get("buy_qty", 200), "first bar buy")
        ctx.state["bought"] = True
'''


def _prepare_versioned_strategy(client, h):
    r = client.post(f"{P}/strategy", headers=h, json={
        "name": "仿真策略C", "market": "stock", "reference_market": "stock"})
    sid = r.json()["data"]["id"]
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    rev = r.json()["data"]["revision"]
    client.patch(f"{P}/strategy/{sid}", headers=h, json={"code": SIM_CODE, "revision": rev})
    r = client.post(f"{P}/strategy/{sid}/versions", headers=h, json={"name": "仿真v1"})
    vid = r.json()["data"]["version_id"]
    return sid, vid


def test_simulation_lifecycle(client, user_headers):
    h = user_headers
    sid, vid = _prepare_versioned_strategy(client, h)

    # create
    r = client.post(f"{P}/simulation-accounts", headers=h,
                    json={"strategy_id": sid, "version_id": vid, "name": "我的仿真", "init_cash": 500000})
    assert r.status_code == 201, r.text
    aid = r.json()["data"]["id"]
    assert r.json()["data"]["status"] == "stopped"

    # version ownership check
    r = client.post(f"{P}/simulation-accounts", headers=h,
                    json={"strategy_id": sid, "version_id": "nonexistent", "init_cash": 1000})
    assert r.status_code == 404

    # detail
    r = client.get(f"{P}/simulation-accounts/{aid}", headers=h)
    d = r.json()["data"]
    assert d["strategy_name"] == "仿真策略C" and d["trading_status"] == "stopped"

    # list
    r = client.get(f"{P}/simulation-accounts", headers=h)
    assert any(i["id"] == aid for i in r.json()["data"]["items"])

    # start
    r = client.post(f"{P}/simulation-accounts/{aid}/start", headers=h)
    assert r.status_code == 200
    # wait for ticks (0.5s per bar)
    deadline = time.time() + 15
    orders_seen = False
    while time.time() < deadline:
        r = client.get(f"{T}/{aid}/curves/minute", headers=h)
        bars = r.json()["data"]["bars"]
        if len(bars) >= 6:
            r = client.get(f"{T}/{aid}/orders", headers=h)
            if r.json()["data"]["total"] > 0:
                orders_seen = True
                break
        time.sleep(0.5)
    assert len(bars) >= 6, "sim clock did not advance"
    assert orders_seen, "strategy did not trade within the window"

    # funds / positions / logs / source
    r = client.get(f"{T}/{aid}/funds", headers=h)
    funds = r.json()["data"]
    assert "availableFunds" in funds and "t1SellableMarketValue" in funds
    r = client.get(f"{T}/{aid}/positions", headers=h)
    assert r.json()["data"]["total"] >= 1
    r = client.get(f"{T}/{aid}/logs", headers=h)
    assert r.json()["data"]["items"]
    r = client.get(f"{T}/{aid}/source", headers=h)
    assert "handle_bar" in r.json()["data"]["code"]

    # performance
    r = client.get(f"{T}/{aid}/performance", headers=h, params={"range": "all"})
    perf = r.json()["data"]
    assert "drawdown" in perf and "equity_curve" in perf

    # xlsx report
    r = client.get(f"{T}/{aid}/daily-report.xlsx", headers=h)
    assert r.status_code == 200 and r.content[:2] == b"PK"

    # stop
    r = client.post(f"{P}/simulation-accounts/{aid}/stop", headers=h)
    assert r.status_code == 200
    time.sleep(1.5)
    r = client.get(f"{P}/simulation-accounts/{aid}", headers=h)
    assert r.json()["data"]["trading_status"] == "stopped"

    # patch version switch requires stopped (ok now), then delete with confirm
    r = client.patch(f"{P}/simulation-accounts/{aid}", headers=h, json={"name": "改名仿真"})
    assert r.status_code == 200 and r.json()["data"]["name"] == "改名仿真"
    r = client.delete(f"{P}/simulation-accounts/{aid}?confirm_name=改名仿真", headers=h)
    assert r.status_code == 200
    r = client.get(f"{P}/simulation-accounts/{aid}", headers=h)
    assert r.status_code == 404
