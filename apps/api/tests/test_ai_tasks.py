# 契约补充端点测试：ai-repair / ai-optimize（策略、因子）/ to-strategy
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"

BAD_CODE = '''STRATEGY_PARAMS = {"symbols": ["600000.SH"]}
def initialize(ctx):
    pass
# 缺少 handle_bar
'''

GOOD_STOCK = '''STRATEGY_PARAMS = {"symbols": ["600000.SH", "600036.SH"], "fast": 5, "slow": 20}

def initialize(ctx):
    pass

def handle_bar(ctx, data):
    for sym in ctx.params["symbols"]:
        bars = data.bars(sym, ctx.params["slow"] + 1)
        if len(bars) < ctx.params["slow"] + 1:
            continue
        f = sum(b["c"] for b in bars[-ctx.params["fast"]:]) / ctx.params["fast"]
        s = sum(b["c"] for b in bars[-ctx.params["slow"]:]) / ctx.params["slow"]
        pos = ctx.positions.get(sym)
        if f > s and not pos:
            qty = int(ctx.cash * 0.45 / bars[-1]["c"] / 100) * 100
            if qty > 0:
                ctx.buy(sym, qty, "金叉")
        elif f < s and pos:
            ctx.sell(sym, pos.qty, "死叉")
'''


def _new_user(client):
    r = client.post(f"{PREFIX}/auth/register", json={"username": f"ai-{uuid.uuid4().hex[:8]}", "password": "pw12345"})
    return {"Authorization": f"Bearer {r.json()['data']['token']}"}


def _wait_run(client, headers, run_id, timeout=60):
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/chat/runs/{run_id}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return d
        time.sleep(0.05)
    raise AssertionError(f"运行未到终态: {d}")


def test_ai_repair(client):
    headers = _new_user(client)
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": "待修复", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": BAD_CODE, "revision": 1})
    r = client.post(f"{PREFIX}/strategy/{sid}/ai-repair", headers=headers, json={})
    assert r.status_code == 202 and r.json()["code"] == 0
    data = r.json()["data"]
    assert {"conversation_id", "run_id"} <= set(data)
    d = _wait_run(client, headers, data["run_id"])
    assert d["status"] == "succeeded", d.get("error")
    # 修复后代码可校验通过，修订号+1
    detail = client.get(f"{PREFIX}/strategy/{sid}", headers=headers).json()["data"]
    assert detail["revision"] == 3  # 创建=1，首次保存=2，修复写入=3
    v = client.post(f"{PREFIX}/strategy/validate-code", headers=headers,
                    json={"code": detail["code"], "market": "stock"}).json()["data"]
    assert v["ok"], v
    # 会话有产物关联与消息
    msgs = client.get(f"{PREFIX}/chat/conversations/{data['conversation_id']}/messages",
                      headers=headers).json()["data"]
    assert msgs["messages"][0]["role"] == "user"


def test_ai_optimize_strategy(client):
    headers = _new_user(client)
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": "待优化", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers,
                 json={"code": GOOD_STOCK, "revision": 1,
                       "parameters": {"backtest": {"period_start": "20240102", "period_end": "20240630"}}})
    # 先跑一次成功回测作为基线上下文
    run_id = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=headers,
                         json={}).json()["data"]["run_id"]
    deadline = time.time() + 40
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(0.1)
    assert d["status"] == "succeeded"
    r = client.post(f"{PREFIX}/strategy/{sid}/ai-optimize", headers=headers, json={})
    data = r.json()["data"]
    d = _wait_run(client, headers, data["run_id"])
    assert d["status"] == "succeeded", d.get("error")
    detail = client.get(f"{PREFIX}/strategy/{sid}", headers=headers).json()["data"]
    assert detail["parameters"]["strategy"]["fast"] == 7   # 5+2
    assert detail["parameters"]["strategy"]["slow"] == 40  # 20*2
    msgs = client.get(f"{PREFIX}/chat/conversations/{data['conversation_id']}/messages",
                      headers=headers).json()["data"]
    ai = msgs["messages"][-1]
    assert "基线" in ai["content"] and "总收益" in ai["content"]


def test_ai_optimize_factor_auto_analysis(client):
    headers = _new_user(client)
    fid = client.post(f"{PREFIX}/factor", headers=headers,
                      json={"name": "动量因子", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/factor/{fid}", headers=headers,
                 json={"code": "close / delay(close, 20) - 1", "code_type": "formula", "revision": 1,
                       "parameters": {"analysis": {"period_start": "20230103", "period_end": "20241231"}}})
    r = client.post(f"{PREFIX}/factor/{fid}/ai-optimize", headers=headers, json={})
    data = r.json()["data"]
    d = _wait_run(client, headers, data["run_id"], timeout=90)
    assert d["status"] == "succeeded", d.get("error")
    # 代码已优化
    f = client.get(f"{PREFIX}/factor/{fid}", headers=headers).json()["data"]
    assert "delay(close, 10)" in f["code"]
    # 自动提交了新的因子分析（消息卡片里有 run）
    msgs = client.get(f"{PREFIX}/chat/conversations/{data['conversation_id']}/messages",
                      headers=headers).json()["data"]
    ai = msgs["messages"][-1]
    assert "IC" in ai["content"] or "分析" in ai["content"]
    runs = client.get(f"{PREFIX}/factor/runs/{fid}", headers=headers).json()["data"]["items"]
    assert any(i["status"] == "succeeded" for i in runs)


def test_to_strategy_stock_and_futures(client):
    headers = _new_user(client)
    fid = client.post(f"{PREFIX}/factor", headers=headers,
                      json={"name": "反转因子", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/factor/{fid}", headers=headers,
                 json={"code": "-(close / delay(close, 5) - 1)", "code_type": "formula", "revision": 1})
    # 选股配置
    config = {"kind": "stock", "name": "反转Top3", "stock_pool": "沪深300",
              "period_start": "20240102", "period_end": "20241231", "init_cash": 800000,
              "factor_direction": -1, "rebalance_days": 5, "top_n": 3, "weighting": "equal",
              "position_per_stock": 0.85, "buffer_ratio": 0.3, "min_hold_days": 5,
              "take_profit": 0.15, "stop_loss": 0.08, "exclude_st": True}
    r = client.post(f"{PREFIX}/factor/{fid}/to-strategy", headers=headers, json=config)
    data = r.json()["data"]
    d = _wait_run(client, headers, data["run_id"])
    assert d["status"] == "succeeded", d.get("error")
    msgs = client.get(f"{PREFIX}/chat/conversations/{data['conversation_id']}/messages",
                      headers=headers).json()["data"]
    card = next(p for p in msgs["messages"][-1]["parts"] if p["kind"] == "card")
    sid = card["data"]["strategy_id"]
    detail = client.get(f"{PREFIX}/strategy/{sid}", headers=headers).json()["data"]
    sp = detail["parameters"]["strategy"]
    assert sp["top_n"] == 3 and sp["buffer_ratio"] == 0.3 and sp["min_hold_days"] == 5
    assert sp["take_profit"] == 0.15 and sp["stop_loss"] == 0.08 and sp["exclude_st"] is True
    assert detail["parameters"]["backtest"]["init_balance"] == 800000
    # 代码真实使用参数（Top-N/缓冲/最短持有/止盈止损）
    for token in ("top_n", "buffer_ratio", "min_hold_days", "take_profit", "stop_loss", "rebalance_days"):
        assert token in detail["code"].replace('"', "").replace("STRATEGY_PARAMS = ", "") or token in detail["code"]
    assert "top_n" in detail["code"] and "take_profit" in detail["code"]
    # 校验通过
    v = client.post(f"{PREFIX}/strategy/validate-code", headers=headers,
                    json={"code": detail["code"], "market": "stock"}).json()["data"]
    assert v["ok"], v
    # 不自动回测：无运行记录
    assert client.get(f"{PREFIX}/strategy/runs/{sid}", headers=headers).json()["data"]["items"] == []
    # 期货配置
    fcfg = {"kind": "futures", "name": "期货动量", "hold_symbols": ["RB", "CU"], "lots_per_symbol": 2,
            "period_start": "20240102", "period_end": "20241231", "init_cash": 1000000,
            "factor_direction": 1, "rebalance_days": 5, "top_n": 2, "min_hold_days": 3,
            "take_profit": 0.1, "stop_loss": 0.05, "buffer_ratio": 0.2}
    r = client.post(f"{PREFIX}/factor/{fid}/to-strategy", headers=headers, json=fcfg)
    data = r.json()["data"]
    d = _wait_run(client, headers, data["run_id"])
    assert d["status"] == "succeeded", d.get("error")
    msgs = client.get(f"{PREFIX}/chat/conversations/{data['conversation_id']}/messages",
                      headers=headers).json()["data"]
    card = next(p for p in msgs["messages"][-1]["parts"] if p["kind"] == "card")
    sid2 = card["data"]["strategy_id"]
    detail2 = client.get(f"{PREFIX}/strategy/{sid2}", headers=headers).json()["data"]
    assert detail2["market"] == "futures"
    sp2 = detail2["parameters"]["strategy"]
    assert sp2["lots_per_symbol"] == 2 and sp2["symbols"] == ["RB", "CU"]
    v2 = client.post(f"{PREFIX}/strategy/validate-code", headers=headers,
                     json={"code": detail2["code"], "market": "futures"}).json()["data"]
    assert v2["ok"], v2


def test_ai_task_isolation_and_errors(client, other_headers=None):
    headers = _new_user(client)
    h2 = _new_user(client)
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": "隔离", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": GOOD_STOCK, "revision": 1})
    r = client.post(f"{PREFIX}/strategy/{sid}/ai-optimize", headers=h2, json={})
    assert r.json()["code"] == 40301
    fid = client.post(f"{PREFIX}/factor", headers=headers,
                      json={"name": "空因子", "market": "stock"}).json()["data"]["id"]
    r = client.post(f"{PREFIX}/factor/{fid}/to-strategy", headers=headers, json={"kind": "stock"})
    assert r.json()["code"] == 40902  # 无代码不可转
