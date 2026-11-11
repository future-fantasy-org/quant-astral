# M5 运行历史测试：四个分页接口 + 排序键
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"

CODE = '''STRATEGY_PARAMS = {"symbols": ["600000.SH"], "fast": 5, "slow": 20}

def initialize(ctx):
    pass

def handle_bar(ctx, data):
    bars = data.bars("600000.SH", 21)
    if len(bars) < 21:
        return
    pos = ctx.positions.get("600000.SH")
    f = sum(b["c"] for b in bars[-5:]) / 5
    s = sum(b["c"] for b in bars[-20:]) / 20
    if f > s and not pos:
        ctx.buy("600000.SH", 1000, "金叉")
    elif f < s and pos:
        ctx.sell("600000.SH", pos.qty, "死叉")
'''


def _mk(client, headers, asset):
    name = f"hist-{asset}-{uuid.uuid4().hex[:6]}"
    body = {"name": name, "market": "stock"}
    if asset == "strategy":
        body["reference_market"] = "stock"
    aid = client.post(f"{PREFIX}/{asset}", headers=headers, json=body).json()["data"]["id"]
    return aid


def _wait(client, headers, path, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(f"{PREFIX}{path}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return d
        time.sleep(0.1)
    raise AssertionError("未到终态")


def test_run_history_pages(client, demo_headers):
    sid = _mk(client, demo_headers, "strategy")
    client.patch(f"{PREFIX}/strategy/{sid}", headers=demo_headers,
                 json={"code": CODE, "revision": 1,
                       "parameters": {"backtest": {"period_start": "20240102", "period_end": "20241231"}}})
    fid = _mk(client, demo_headers, "factor")
    client.patch(f"{PREFIX}/factor/{fid}", headers=demo_headers,
                 json={"code": "close / delay(close, 20) - 1", "code_type": "formula", "revision": 1,
                       "parameters": {"analysis": {"period_start": "20230103", "period_end": "20241231"}}})
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers, json={})
    _wait(client, demo_headers, f"/strategy-runs/{r.json()['data']['run_id']}")
    r = client.post(f"{PREFIX}/factor/run-analysis/{fid}", headers=demo_headers, json={})
    _wait(client, demo_headers, f"/factor-runs/{r.json()['data']['run_id']}")

    # 策略历史分页
    r = client.get(f"{PREFIX}/run-history/strategies/page?market=stock", headers=demo_headers)
    items = r.json()["data"]["items"]
    entry = next(i for i in items if i["id"] == sid)
    assert entry["run_count"] >= 1 and entry["last_run_at"]
    # 策略运行分页 + 排序
    r = client.get(f"{PREFIX}/run-history/strategy-runs/page?strategy_id={sid}&sort_by=total_return&sort_order=desc",
                   headers=demo_headers)
    data = r.json()["data"]
    assert len(data["items"]) >= 1
    vals = [i["metrics"]["total_return"] for i in data["items"] if i["metrics"]]
    assert vals == sorted(vals, reverse=True)
    # created_at 排序 + asc
    r = client.get(f"{PREFIX}/run-history/strategy-runs/page?strategy_id={sid}&sort_by=created_at&sort_order=asc",
                   headers=demo_headers)
    ts = [i["created_at"] for i in r.json()["data"]["items"]]
    assert ts == sorted(ts)
    # 因子历史分页
    r = client.get(f"{PREFIX}/run-history/factors/page", headers=demo_headers)
    assert any(i["id"] == fid for i in r.json()["data"]["items"])
    r = client.get(f"{PREFIX}/run-history/factor-runs/page?factor_id={fid}&sort_by=created_at", headers=demo_headers)
    assert len(r.json()["data"]["items"]) >= 1
    # 非法排序键
    r = client.get(f"{PREFIX}/run-history/strategy-runs/page?strategy_id={sid}&sort_by=foo", headers=demo_headers)
    assert r.json()["code"] == 40001
    # 分页字段
    d = r.json()  # noqa


def test_run_history_isolation(client, demo_headers, other_headers):
    r = client.get(f"{PREFIX}/run-history/strategy-runs/page?strategy_id=nonexistent", headers=other_headers)
    assert r.json()["code"] == 40401
