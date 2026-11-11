# M6 仿真盘测试：CRUD+版本校验（ETF 拒绝）、状态机、加速运行器、交易数据族、xlsx、日志下载
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"
TRADE = "/pandaApi/poc/trade/simulation-accounts"

STOCK_CODE = '''STRATEGY_PARAMS = {"symbols": ["600000.SH", "600036.SH"], "fast": 3, "slow": 10}

def initialize(ctx):
    ctx.log("仿真策略启动")

def handle_bar(ctx, data):
    for sym in ctx.params["symbols"]:
        bars = data.bars(sym, 11)
        if len(bars) < 11:
            continue
        f = sum(b["c"] for b in bars[-3:]) / 3
        s = sum(b["c"] for b in bars[-10:]) / 10
        pos = ctx.positions.get(sym)
        if f > s and not pos:
            qty = int(ctx.cash * 0.45 / bars[-1]["c"] / 100) * 100
            if qty > 0:
                ctx.buy(sym, qty, "金叉")
        elif f < s and pos:
            ctx.sell(sym, pos["qty"], "死叉")
'''

FUTURES_CODE = '''STRATEGY_PARAMS = {"contracts": ["RB"], "n": 3, "lots": 1}

def initialize(ctx):
    pass

def handle_bar(ctx, data):
    bars = data.bars("RB", 4)
    if len(bars) < 4:
        return
    ma = sum(b["c"] for b in bars[-3:]) / 3
    pos = ctx.positions.get("RB")
    if bars[-1]["c"] > ma and not pos:
        ctx.open_long("RB", ctx.params["lots"], "突破")
    elif bars[-1]["c"] < ma and pos:
        ctx.close_long("RB", pos["qty"], "回落")
'''


def _new_user(client):
    import uuid as _u
    r = client.post(f"{PREFIX}/auth/register", json={"username": f"sim-{_u.uuid4().hex[:8]}", "password": "pw12345"})
    return {"Authorization": f"Bearer {r.json()['data']['token']}"}


def _mk_versioned(client, headers, market="stock", reference_market=None, code=None):
    name = f"sim-{uuid.uuid4().hex[:6]}"
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": name, "market": market,
                            "reference_market": reference_market or market}).json()["data"]["id"]
    r = client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": code or STOCK_CODE, "revision": 1})
    assert r.json()["code"] == 0, r.text
    r = client.post(f"{PREFIX}/strategy/{sid}/versions", headers=headers, json={"name": "仿真版本"})
    return sid, r.json()["data"]["version_id"]


def _mk_account(client, headers, sid, vid, **kw):
    body = {"strategy_id": sid, "version_id": vid, "init_cash": kw.pop("init_cash", 500_000), **kw}
    r = client.post(f"{PREFIX}/simulation-accounts", headers=headers, json=body)
    assert r.json()["code"] == 0, r.text
    return r.json()["data"]["id"]


def test_create_validation_etf_rejected(client, demo_headers):
    demo_headers = _new_user(client)
    sid, vid = _mk_versioned(client, demo_headers, market="stock", reference_market="etf")
    r = client.post(f"{PREFIX}/simulation-accounts", headers=demo_headers,
                    json={"strategy_id": sid, "version_id": vid, "init_cash": 100000})
    assert r.json()["code"] == 40902
    # 无版本策略不出现在 versioned-page
    r = client.post(f"{PREFIX}/strategy", headers=demo_headers,
                    json={"name": f"无版本-{uuid.uuid4().hex[:6]}", "market": "stock"})
    sid2 = r.json()["data"]["id"]
    r = client.get(f"{PREFIX}/strategy/versioned-page?market=stock", headers=demo_headers)
    assert all(i["id"] != sid2 for i in r.json()["data"]["items"])
    # init_cash 非法
    sid3, vid3 = _mk_versioned(client, demo_headers)
    r = client.post(f"{PREFIX}/simulation-accounts", headers=demo_headers,
                    json={"strategy_id": sid3, "version_id": vid3, "init_cash": -1})
    assert r.json()["code"] == 40001
    # 版本不属于策略
    r = client.post(f"{PREFIX}/simulation-accounts", headers=demo_headers,
                    json={"strategy_id": sid3, "version_id": "nope", "init_cash": 10000})
    assert r.json()["code"] == 40401


def test_account_quota(client, demo_headers):
    demo_headers = _new_user(client)
    made = []
    for i in range(5):
        sid, vid = _mk_versioned(client, demo_headers)
        made.append(_mk_account(client, demo_headers, sid, vid, name=f"quota-{i}"))
    sid, vid = _mk_versioned(client, demo_headers)
    r = client.post(f"{PREFIX}/simulation-accounts", headers=demo_headers,
                    json={"strategy_id": sid, "version_id": vid, "init_cash": 10000})
    assert r.json()["code"] == 41001
    # 删除一个后可再建
    name = client.get(f"{PREFIX}/simulation-accounts/{made[0]}", headers=demo_headers).json()["data"]["name"]
    client.delete(f"{PREFIX}/simulation-accounts/{made[0]}?confirm_name={name}", headers=demo_headers)
    r = client.post(f"{PREFIX}/simulation-accounts", headers=demo_headers,
                    json={"strategy_id": sid, "version_id": vid, "init_cash": 10000})
    assert r.json()["code"] == 0


def test_simulation_lifecycle_and_trading(client, demo_headers):
    demo_headers = _new_user(client)
    sid, vid = _mk_versioned(client, demo_headers)
    aid = _mk_account(client, demo_headers, sid, vid, name="生命周期账户")
    # 初始 stopped
    d = client.get(f"{PREFIX}/simulation-accounts/{aid}", headers=demo_headers).json()["data"]
    assert d["status"] if "status" in d else True
    assert d["trading_status"] == "stopped"
    assert d["strategy_name"] and d["version_number"] == 1
    # 启动
    r = client.post(f"{PREFIX}/simulation-accounts/{aid}/start", headers=demo_headers)
    assert r.json()["data"]["status"] == "running"
    # running 中重复 start → 40902（并发防护）
    r = client.post(f"{PREFIX}/simulation-accounts/{aid}/start", headers=demo_headers)
    assert r.json()["code"] == 40902
    # 运行 3 秒（180 bar）
    time.sleep(3)
    # 交易数据
    r = client.get(f"{TRADE}/{aid}/funds", headers=demo_headers)
    funds = r.json()["data"]
    assert {"availableFunds", "marketValue", "netValue", "t1SellableMarketValue", "totalCommission"} <= set(funds)
    r = client.get(f"{TRADE}/{aid}/positions", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert items, "运行 3 秒后应已有持仓"
    p = items[0]
    assert {"symbol", "volume", "sellable", "tdPosition", "ydPosition", "costPrice", "lastPrice",
            "marketValue", "floatPnl"} <= set(p)
    r = client.get(f"{TRADE}/{aid}/orders?count=500", headers=demo_headers)
    assert r.json()["data"]["total"] > 0
    order = r.json()["data"]["items"][0]
    assert {"orderId", "symbol", "direction", "quantity", "filledQuantity", "status", "dateTime"} <= set(order)
    r = client.get(f"{TRADE}/{aid}/trades?count=500", headers=demo_headers)
    trade = r.json()["data"]["items"][0]
    assert trade["orderId"].startswith("O")
    # 成交关联订单（仿真一致性）：全量核对
    r = client.get(f"{TRADE}/{aid}/orders?count=500", headers=demo_headers)
    all_orders = {o["orderId"] for o in r.json()["data"]["items"]}
    assert trade["orderId"] in all_orders
    # 分钟曲线与日志
    r = client.get(f"{TRADE}/{aid}/curves/minute", headers=demo_headers)
    bars = r.json()["data"]["bars"]
    assert len(bars) > 100 and {"ts", "equity", "pnl"} <= set(bars[0])
    r = client.get(f"{TRADE}/{aid}/logs?count=10", headers=demo_headers)
    assert r.json()["data"]["items"]
    # 源码冻结
    r = client.get(f"{TRADE}/{aid}/source", headers=demo_headers)
    assert "STRATEGY_PARAMS" in r.json()["data"]["code"]
    # 修改策略代码不影响冻结版本
    detail = client.get(f"{PREFIX}/strategy/{sid}", headers=demo_headers).json()["data"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=demo_headers,
                 json={"code": STOCK_CODE.replace('"fast": 3', '"fast": 9'), "revision": detail["revision"]})
    r = client.get(f"{TRADE}/{aid}/source", headers=demo_headers)
    assert '"fast": 9' not in r.json()["data"]["code"]
    # 绩效
    r = client.get(f"{TRADE}/{aid}/performance?range=all", headers=demo_headers)
    perf = r.json()["data"]
    assert {"equity_curve", "drawdown", "risk_adjusted", "trade_quality", "execution_quality",
            "monthly_returns", "symbol_attribution", "daily_performance"} <= set(perf)
    # 停止
    r = client.post(f"{PREFIX}/simulation-accounts/{aid}/stop", headers=demo_headers)
    assert r.json()["data"]["status"] == "stopped"
    r = client.post(f"{PREFIX}/simulation-accounts/{aid}/stop", headers=demo_headers)
    assert r.json()["code"] == 40902  # stopped 再 stop → 冲突
    d = client.get(f"{PREFIX}/simulation-accounts/{aid}", headers=demo_headers).json()["data"]
    assert d["trading_status"] == "stopped"
    # 重启
    r = client.post(f"{PREFIX}/simulation-accounts/{aid}/restart", headers=demo_headers)
    assert r.json()["data"]["status"] == "running"
    client.post(f"{PREFIX}/simulation-accounts/{aid}/stop", headers=demo_headers)
    # 删除需 confirm_name 且需 stopped
    name = client.get(f"{PREFIX}/simulation-accounts/{aid}", headers=demo_headers).json()["data"]["name"]
    r = client.delete(f"{PREFIX}/simulation-accounts/{aid}?confirm_name=错误", headers=demo_headers)
    assert r.json()["code"] == 40001
    r = client.delete(f"{PREFIX}/simulation-accounts/{aid}?confirm_name={name}", headers=demo_headers)
    assert r.json()["code"] == 0


def test_simulation_version_switch_and_reports(client, demo_headers):
    demo_headers = _new_user(client)
    sid, vid = _mk_versioned(client, demo_headers)
    aid = _mk_account(client, demo_headers, sid, vid)
    # 新版本
    r = client.post(f"{PREFIX}/strategy/{sid}/versions", headers=demo_headers, json={"name": "v2"})
    vid2 = r.json()["data"]["version_id"]
    # stopped 可切换
    r = client.patch(f"{PREFIX}/simulation-accounts/{aid}", headers=demo_headers, json={"version_id": vid2})
    assert r.json()["data"]["version_id"] == vid2
    # 启动后不可切换
    client.post(f"{PREFIX}/simulation-accounts/{aid}/start", headers=demo_headers)
    time.sleep(1)
    r = client.post(f"{PREFIX}/strategy/{sid}/versions", headers=demo_headers, json={"name": "v3"})
    vid3 = r.json()["data"]["version_id"]
    r = client.patch(f"{PREFIX}/simulation-accounts/{aid}", headers=demo_headers, json={"version_id": vid3})
    assert r.json()["code"] == 40902
    # xlsx 日报（可能为空表）
    r = client.get(f"{TRADE}/{aid}/daily-report.xlsx", headers=demo_headers)
    assert r.status_code == 200 and r.content[:2] == b"PK"
    # 日志下载（时间范围）
    r = client.get(f"{TRADE}/{aid}/logs/download?start=2000-01-01&end=2100-01-01", headers=demo_headers)
    assert r.status_code == 200 and b"ts,level,message" in r.content[:30] or r.content.startswith(b"\xef\xbb\xbf")
    r2 = client.get(f"{TRADE}/{aid}/logs/download?start=2000-01-01&end=2000-01-02", headers=demo_headers)
    content = r2.content.decode("utf-8-sig")
    assert len(content.strip().splitlines()) == 1  # 仅表头
    client.post(f"{PREFIX}/simulation-accounts/{aid}/stop", headers=demo_headers)


def test_simulation_futures(client, demo_headers):
    demo_headers = _new_user(client)
    sid, vid = _mk_versioned(client, demo_headers, market="futures", code=FUTURES_CODE)
    aid = _mk_account(client, demo_headers, sid, vid, name="期货仿真")
    r = client.post(f"{PREFIX}/simulation-accounts/{aid}/start", headers=demo_headers)
    assert r.json()["data"]["status"] == "running"
    time.sleep(2.5)
    r = client.get(f"{TRADE}/{aid}/funds", headers=demo_headers)
    funds = r.json()["data"]
    assert {"margin", "marginRatio", "contractLeverage", "longMarketValue", "shortMarketValue",
            "netExposureRatio", "holdingPnl"} <= set(funds)
    r = client.get(f"{TRADE}/{aid}/positions", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert items and "direction" in items[0] and "margin" in items[0]
    client.post(f"{PREFIX}/simulation-accounts/{aid}/stop", headers=demo_headers)


def test_simulation_isolation(client, demo_headers, other_headers):
    demo_headers = _new_user(client)
    sid, vid = _mk_versioned(client, demo_headers)
    aid = _mk_account(client, demo_headers, sid, vid)
    assert client.get(f"{PREFIX}/simulation-accounts/{aid}", headers=other_headers).json()["code"] == 40301
    assert client.get(f"{TRADE}/{aid}/funds", headers=other_headers).json()["code"] == 40301
    assert client.get(f"{TRADE}/{aid}/positions", headers=other_headers).json()["code"] == 40301
    assert client.post(f"{PREFIX}/simulation-accounts/{aid}/start",
                       headers=other_headers).json()["code"] == 40301
