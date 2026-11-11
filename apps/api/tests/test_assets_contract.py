# M2 资产域契约测试：策略/因子 CRUD + 修订冲突 + 版本族 + 40301 隔离
import uuid

PREFIX = "/pandaApi/agent_quant/api"

VALID_STOCK_CODE = '''
STRATEGY_PARAMS = {"symbols": ["600000.SH", "600036.SH"], "fast": 5, "slow": 20, "max_position_pct": 0.8}

def initialize(ctx):
    ctx.log("初始化均线交叉策略")

def handle_bar(ctx, data):
    fast = ctx.params["fast"]
    slow = ctx.params["slow"]
    for sym in ctx.params["symbols"]:
        bars = data.bars(sym, slow + 1)
        if len(bars) < slow + 1:
            continue
        f = sum(b["c"] for b in bars[-fast:]) / fast
        s = sum(b["c"] for b in bars[-slow:]) / slow
        pos = ctx.positions.get(sym)
        if f > s and not pos:
            qty = int(ctx.cash * ctx.params["max_position_pct"] / len(ctx.params["symbols"]) / bars[-1]["c"] / 100) * 100
            if qty > 0:
                ctx.buy(sym, qty, "金叉")
        elif f < s and pos:
            ctx.sell(sym, pos["qty"], "死叉")
'''


def _mk_strategy(client, headers, name=None, market="stock", reference_market="stock"):
    r = client.post(f"{PREFIX}/strategy", headers=headers,
                    json={"name": name or f"策略-{uuid.uuid4().hex[:6]}", "description": "测试策略",
                          "market": market, "reference_market": reference_market})
    assert r.status_code == 200 and r.json()["code"] == 0, r.text
    return r.json()["data"]["id"]


def test_strategy_crud_and_revision(client, demo_headers, other_headers):
    sid = _mk_strategy(client, demo_headers)
    # 详情
    r = client.get(f"{PREFIX}/strategy/{sid}", headers=demo_headers)
    d = r.json()["data"]
    assert d["code"] == "" and d["revision"] == 1
    assert d["parameters"]["backtest"]["init_balance"] == 1_000_000
    assert d["parameters"]["strategy"] == {}
    # 更新代码（带修订号）
    r = client.patch(f"{PREFIX}/strategy/{sid}", headers=demo_headers,
                     json={"code": VALID_STOCK_CODE, "revision": 1})
    assert r.json()["code"] == 0
    d = r.json()["data"]
    assert d["revision"] == 2
    assert d["parameters"]["strategy"]["fast"] == 5
    # 修订冲突
    r = client.patch(f"{PREFIX}/strategy/{sid}", headers=demo_headers,
                     json={"name": "改名", "revision": 1})
    assert r.status_code == 409 and r.json()["code"] == 40901
    # 隔离：其他用户 → 40301
    r = client.get(f"{PREFIX}/strategy/{sid}", headers=other_headers)
    assert r.status_code == 403 and r.json()["code"] == 40301
    r = client.patch(f"{PREFIX}/strategy/{sid}", headers=other_headers,
                     json={"name": "x", "revision": 2})
    assert r.json()["code"] == 40301
    # 删除需 confirm_name
    r = client.delete(f"{PREFIX}/strategy/{sid}?confirm_name=错误名字", headers=demo_headers)
    assert r.json()["code"] == 40001
    d = client.get(f"{PREFIX}/strategy/{sid}", headers=demo_headers).json()["data"]
    r = client.delete(f"{PREFIX}/strategy/{sid}?confirm_name={d['name']}", headers=demo_headers)
    assert r.json()["code"] == 0
    assert client.get(f"{PREFIX}/strategy/{sid}", headers=demo_headers).json()["code"] == 40401


def test_strategy_page_filters(client, demo_headers):
    _mk_strategy(client, demo_headers, market="futures", reference_market="futures")
    _mk_strategy(client, demo_headers, market="stock", reference_market="etf")
    r = client.get(f"{PREFIX}/strategy/page?market=futures", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert items and all(i["market"] == "futures" for i in items)
    r = client.get(f"{PREFIX}/strategy/page?reference_market=etf", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert items and all(i["reference_market"] == "etf" for i in items)


def test_versions_flow(client, demo_headers):
    sid = _mk_strategy(client, demo_headers)
    client.patch(f"{PREFIX}/strategy/{sid}", headers=demo_headers,
                 json={"code": VALID_STOCK_CODE, "revision": 1})
    r = client.post(f"{PREFIX}/strategy/{sid}/versions", headers=demo_headers, json={"name": "基线"})
    assert r.json()["code"] == 0
    v1 = r.json()["data"]
    assert v1["version_number"] == 1
    # 修改代码后保存 v2
    client.patch(f"{PREFIX}/strategy/{sid}", headers=demo_headers,
                 json={"code": VALID_STOCK_CODE.replace('"fast": 5', '"fast": 10'), "revision": 2})
    r = client.post(f"{PREFIX}/strategy/{sid}/versions", headers=demo_headers, json={})
    v2 = r.json()["data"]
    assert v2["version_number"] == 2
    # 列表
    r = client.get(f"{PREFIX}/strategy/{sid}/versions", headers=demo_headers)
    assert len(r.json()["data"]["items"]) == 2
    # 恢复 v1：代码回到 fast=5
    client.post(f"{PREFIX}/strategy/{sid}/versions/{v1['version_id']}/restore", headers=demo_headers)
    d = client.get(f"{PREFIX}/strategy/{sid}", headers=demo_headers).json()["data"]
    assert d["parameters"]["strategy"]["fast"] == 5
    # 重命名 + 删除
    r = client.patch(f"{PREFIX}/strategy/{sid}/versions/{v2['version_id']}", headers=demo_headers,
                     json={"name": "新名字"})
    assert r.json()["data"]["name"] == "新名字"
    r = client.delete(f"{PREFIX}/strategy/{sid}/versions/{v2['version_id']}", headers=demo_headers)
    assert r.json()["code"] == 0
    assert len(client.get(f"{PREFIX}/strategy/{sid}/versions", headers=demo_headers).json()["data"]["items"]) == 1


def test_factor_crud(client, demo_headers):
    r = client.post(f"{PREFIX}/factor", headers=demo_headers,
                    json={"name": "动量因子", "description": "20日动量", "market": "stock"})
    fid = r.json()["data"]["id"]
    r = client.patch(f"{PREFIX}/factor/{fid}", headers=demo_headers,
                     json={"code": "close / delay(close, 20) - 1", "code_type": "formula", "revision": 1})
    d = r.json()["data"]
    assert d["code_type"] == "formula" and d["revision"] == 2
    assert d["parameters"]["analysis"]["adjustment_cycle"] == 5
    # code_type 切换保留 code 文本
    r = client.patch(f"{PREFIX}/factor/{fid}", headers=demo_headers,
                     json={"code_type": "python", "revision": 2})
    d = r.json()["data"]
    assert d["code_type"] == "python" and "delay(close, 20)" in d["code"]
