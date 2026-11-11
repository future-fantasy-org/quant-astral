# M8 全局能力测试：通知、钱包+算力扣减、审计
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"
SYS = "/pandaApi/systemMessage"
WALLET = "/pandaApi/userWallet/myWallet"


def _new_user(client):
    r = client.post(f"{PREFIX}/auth/register", json={"username": f"m8-{uuid.uuid4().hex[:8]}", "password": "pw12345"})
    return {"Authorization": f"Bearer {r.json()['data']['token']}"}


CODE = '''STRATEGY_PARAMS = {"symbols": ["600000.SH"], "n": 3}

def initialize(ctx):
    pass

def handle_bar(ctx, data):
    bars = data.bars("600000.SH", 4)
    if len(bars) < 4:
        return
    ma = sum(b["c"] for b in bars[-3:]) / 3
    pos = ctx.positions.get("600000.SH")
    if bars[-1]["c"] > ma and not pos:
        ctx.buy("600000.SH", 800, "上穿")
    elif bars[-1]["c"] < ma and pos:
        ctx.sell("600000.SH", pos.qty, "下穿")
'''


def test_wallet_shape_and_deduction(client):
    h = _new_user(client)
    r = client.get(WALLET, headers=h)
    w = r.json()["data"]
    assert w["computingPower"] == 10000
    assert {"computingPower", "freeBalance", "rechargeBalance", "giftBalance",
            "subscriptionBalance", "debt", "updated_at"} <= set(w)
    # 回测扣 50
    sid = client.post(f"{PREFIX}/strategy", headers=h,
                      json={"name": "w1", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=h,
                 json={"code": CODE, "revision": 1,
                       "parameters": {"backtest": {"period_start": "20240102", "period_end": "20241231"}}})
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h, json={})
    run_id = r.json()["data"]["run_id"]
    deadline = time.time() + 30
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=h).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(0.1)
    w2 = client.get(WALLET, headers=h).json()["data"]
    assert w2["computingPower"] == 10000 - 50
    # 对话运行扣 5
    client.post(f"{PREFIX}/chat/runs", headers=h,
                json={"input": "你好", "approval_mode": "auto"})
    w3 = client.get(WALLET, headers=h).json()["data"]
    assert w3["computingPower"] == 10000 - 55
    # 信封 + request_id
    body = client.get(WALLET, headers=h).json()
    assert body["code"] == 0 and body["request_id"]


def test_wallet_insufficient(client):
    h = _new_user(client)
    from app.models.db import db
    # 直接把钱包改小
    token = h["Authorization"][7:]
    uid = db.one("SELECT user_id FROM tokens WHERE token=?", (token,))["user_id"]
    db.execute("UPDATE wallets SET computing_power=10 WHERE user_id=?", (uid,))
    sid = client.post(f"{PREFIX}/strategy", headers=h,
                      json={"name": "w2", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=h, json={"code": CODE, "revision": 1})
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h, json={})
    assert r.status_code == 402 and r.json()["code"] == 41001
    assert "算力" in r.json()["message"]


def test_notifications(client):
    h = _new_user(client)
    # 触发一次任务完成通知
    sid = client.post(f"{PREFIX}/strategy", headers=h,
                      json={"name": "n1", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=h,
                 json={"code": CODE, "revision": 1,
                       "parameters": {"backtest": {"period_start": "20240102", "period_end": "20241231"}}})
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h, json={})
    run_id = r.json()["data"]["run_id"]
    deadline = time.time() + 30
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=h).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(0.1)
    r = client.get(f"{SYS}/summary", headers=h)
    assert r.json()["data"]["unreadCount"] >= 1  # 任务完成 + 算力扣费
    r = client.get(f"{SYS}/getMessages?pageNo=1&pageSize=10", headers=h)
    items = r.json()["data"]["items"]
    assert items and {"id", "title", "content", "type", "status", "createdAt"} <= set(items[0])
    # 部分已读
    r = client.post(f"{SYS}/markRead", headers=h, json={"ids": [items[0]["id"]]})
    assert r.json()["data"]["unreadCount"] == len(items) - 1
    # 全部已读（幂等）
    client.post(f"{SYS}/markRead", headers=h, json={"ids": "all"})
    client.post(f"{SYS}/markRead", headers=h, json={"ids": "all"})
    assert client.get(f"{SYS}/summary", headers=h).json()["data"]["unreadCount"] == 0
    # 隔离
    h2 = _new_user(client)
    assert client.get(f"{SYS}/summary", headers=h2).json()["data"]["unreadCount"] == 0


def test_audit_log_written():
    from app.models.db import db
    rows = db.query("SELECT * FROM audit_log ORDER BY id DESC LIMIT 3")
    assert rows  # 仿真控制等操作已写入审计
    assert {"user_id", "action", "target", "created_at"} <= set(rows[0])
