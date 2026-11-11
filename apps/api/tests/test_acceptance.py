# M8 验收测试：覆盖系统设计 §11 可自动化场景
# 快照不变量 / 修订冲突 / 幂等 / 数据不足 / 指标一致 / 版本与仿真 / 权限隔离 / 事件恢复
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"

CODE = '''STRATEGY_PARAMS = {"symbols": ["600000.SH", "600036.SH"], "fast": 4, "slow": 15}

def initialize(ctx):
    ctx.log("启动")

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
    r = client.post(f"{PREFIX}/auth/register", json={"username": f"acc-{uuid.uuid4().hex[:8]}", "password": "pw12345"})
    return {"Authorization": f"Bearer {r.json()['data']['token']}"}


def _backtest(client, headers, code=CODE, params=None):
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": f"验收-{uuid.uuid4().hex[:6]}", "market": "stock"}).json()["data"]["id"]
    r = client.patch(f"{PREFIX}/strategy/{sid}", headers=headers,
                     json={"code": code, "revision": 1,
                           "parameters": {"backtest": params or {"period_start": "20240102",
                                                                 "period_end": "20241231"}}})
    assert r.json()["code"] == 0, r.text
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=headers, json={})
    assert r.status_code == 201, r.text
    run_id = r.json()["data"]["run_id"]
    deadline = time.time() + 40
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return sid, run_id, d
        time.sleep(0.1)
    raise AssertionError("运行未到终态")


def test_acceptance_snapshot_invariant(client):
    """§11 历史快照：修改当前参数后，历史结果与参数快照不变。"""
    headers = _new_user(client)
    sid, run_id, d1 = _backtest(client, headers)
    assert d1["status"] == "succeeded"
    # 修改代码与参数
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers,
                 json={"code": CODE.replace('"fast": 4', '"fast": 12'), "revision": 2,
                       "parameters": {"backtest": {"period_end": "20250630", "init_balance": 200000}}})
    d2 = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=headers).json()["data"]
    assert d2["code"] == CODE
    assert d2["parameters"]["period_end"] == "20241231"
    assert d2["parameters"]["init_balance"] == 1_000_000
    assert d2["metrics"] == d1["metrics"]
    assert d2["trades"] == d1["trades"]


def test_acceptance_revision_conflict(client):
    """§11 草稿冲突：并发编辑基于相同修订时后到者不静默覆盖。"""
    headers = _new_user(client)
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": "冲突", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": CODE, "revision": 1})
    # 两个并发 PATCH 都带 revision=2
    r1 = client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"name": "A 改", "revision": 2})
    r2 = client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"name": "B 改", "revision": 2})
    codes = sorted([r1.json()["code"], r2.json()["code"]])
    assert codes == [0, 40901]  # 先到成功，后到 40901
    d = client.get(f"{PREFIX}/strategy/{sid}", headers=headers).json()["data"]
    assert d["revision"] == 3  # 只成功了一次


def test_acceptance_idempotency(client):
    """§11 幂等提交：同 key 同内容 → 同一任务；不同内容 → 冲突。"""
    headers = _new_user(client)
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": "幂等", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers,
                 json={"code": CODE, "revision": 1,
                       "parameters": {"backtest": {"period_start": "20240102", "period_end": "20240630"}}})
    h = {**headers, "Idempotency-Key": f"acc-idem-{uuid.uuid4().hex[:6]}"}
    body = {}
    r1 = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h, json=body)
    r2 = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h, json=body)
    r3 = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h, json={"period_end": "20250630"})
    assert r1.json()["data"]["run_id"] == r2.json()["data"]["run_id"]
    assert r3.json()["code"] == 40901
    # 只扣一次费
    w = client.get("/pandaApi/userWallet/myWallet", headers=headers).json()["data"]
    assert w["computingPower"] == 10000 - 50


def test_acceptance_data_insufficient(client):
    """§11 数据不足：可定位错误，不产生误导性成功指标。"""
    headers = _new_user(client)
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": "样本不足", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": CODE, "revision": 1})
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=headers,
                    json={"period_start": "20250101", "period_end": "20250120"})
    assert r.json()["code"] == 42001 and "交易日" in r.json()["message"]


def test_acceptance_metric_consistency(client):
    """§11 指标一致：详情/历史列表/CSV 的指标与交易笔数口径一致。"""
    headers = _new_user(client)
    sid, run_id, d = _backtest(client, headers)
    assert d["status"] == "succeeded"
    # 历史列表摘要
    items = client.get(f"{PREFIX}/run-history/strategy-runs/page?strategy_id={sid}",
                       headers=headers).json()["data"]["items"]
    item = next(i for i in items if i["id"] == run_id)
    assert item["metrics"] == d["metrics"]
    # 指标内部一致
    m = d["metrics"]
    assert m["trade_count"] == len(d["trades"])
    assert m["total_return"] is not None and d["account_summary"]["final_equity"] == d["equity"][-1]["equity"]
    assert d["account_summary"]["total_pnl"] == round(d["equity"][-1]["equity"] - d["account_summary"]["init_cash"], 2)
    # CSV 全量一致（不受分页影响）
    csv_text = client.get(f"{PREFIX}/strategy-runs/{run_id}/trades.csv", headers=headers).content.decode("utf-8-sig")
    assert len(csv_text.strip().splitlines()) - 1 == m["trade_count"]
    # 卡片摘要
    page = client.get(f"{PREFIX}/strategy/page", headers=headers).json()["data"]["items"]
    card = next(c for c in page if c["id"] == sid)
    assert card["last_run_summary"]["total_return"] == m["total_return"]


def test_acceptance_version_and_simulation(client):
    """§11 版本与仿真：无版本禁止创建；绑定正确版本；停止/重启状态可追踪。"""
    headers = _new_user(client)
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": "版本仿真", "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": CODE, "revision": 1})
    # 无版本 → 不可创建仿真
    r = client.post(f"{PREFIX}/simulation-accounts", headers=headers,
                    json={"strategy_id": sid, "version_id": "none", "init_cash": 100000})
    assert r.json()["code"] == 40401
    vid = client.post(f"{PREFIX}/strategy/{sid}/versions", headers=headers, json={}).json()["data"]["version_id"]
    r = client.post(f"{PREFIX}/simulation-accounts", headers=headers,
                    json={"strategy_id": sid, "version_id": vid, "init_cash": 100000})
    aid = r.json()["data"]["id"]
    d = client.get(f"{PREFIX}/simulation-accounts/{aid}", headers=headers).json()["data"]
    assert d["version_id"] == vid and d["version_number"] == 1
    # 启动 → 停止 → 重启（状态收敛）
    assert client.post(f"{PREFIX}/simulation-accounts/{aid}/start", headers=headers).json()["data"]["status"] == "running"
    assert client.post(f"{PREFIX}/simulation-accounts/{aid}/stop", headers=headers).json()["data"]["status"] == "stopped"
    assert client.post(f"{PREFIX}/simulation-accounts/{aid}/restart", headers=headers).json()["data"]["status"] == "running"
    client.post(f"{PREFIX}/simulation-accounts/{aid}/stop", headers=headers)
    # 运行绑定冻结版本
    src = client.get(f"/pandaApi/poc/trade/simulation-accounts/{aid}/source", headers=headers).json()["data"]
    assert src["code"] == CODE and src["frozen"] is True
    # 审计记录
    from app.models.db import db
    audits = db.query("SELECT * FROM audit_log WHERE target=? ORDER BY id", (aid,))
    actions = [a["action"] for a in audits]
    assert "simulation.create" in actions and "simulation.start" in actions and "simulation.stop" in actions


def test_acceptance_permission_isolation(client):
    """§11 权限隔离：无权用户不能读取/运行/修改/导出他人资产。"""
    h1, h2 = _new_user(client), _new_user(client)
    sid, run_id, d = _backtest(client, h1)
    # 读取
    assert client.get(f"{PREFIX}/strategy/{sid}", headers=h2).json()["code"] == 40301
    assert client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=h2).json()["code"] == 40301
    # 修改
    assert client.patch(f"{PREFIX}/strategy/{sid}", headers=h2,
                        json={"name": "x", "revision": d["parameters"] and 99}).json()["code"] == 40301
    # 运行
    assert client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h2,
                       json={}).json()["code"] == 40301
    # 导出
    assert client.get(f"{PREFIX}/strategy-runs/{run_id}/trades.csv", headers=h2).json()["code"] == 40301
    assert client.get(f"{PREFIX}/strategy-runs/{run_id}/report.pdf", headers=h2).json()["code"] == 40301
    # 版本
    vid = client.post(f"{PREFIX}/strategy/{sid}/versions", headers=h1, json={}).json()["data"]["version_id"]
    assert client.post(f"{PREFIX}/strategy/{sid}/versions/{vid}/restore", headers=h2).json()["code"] == 40301


def test_acceptance_event_recovery(client):
    """§11 事件恢复：事件持久化、Last-Event-ID 续传、终态收敛。"""
    headers = _new_user(client)
    sid, run_id, d = _backtest(client, headers)
    from app.models.db import db
    events = db.query("SELECT * FROM run_events WHERE run_id=? ORDER BY seq", (run_id,))
    seqs = [e["seq"] for e in events]
    assert seqs == sorted(set(seqs)) and len(seqs) >= 3  # 严格递增无重复
    types = [e["type"] for e in events]
    assert types[0] == "run_started" and types[-1] == "run_finished"
    # 中断续传：从 seq//2 继续
    mid = seqs[len(seqs) // 2]
    with client.stream("GET", f"{PREFIX}/strategy-runs/{run_id}/stream?after_seq={mid}", headers=headers) as resp:
        got = []
        for line in resp.iter_lines():
            if line.startswith("event: "):
                got.append(line[7:])
        assert "run_finished" in got  # 终态事件仍在续传流中
        assert got[-1] == "done"
    # 运行详情 event_seq 与库一致
    d2 = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=headers).json()["data"]
    assert d2["event_seq"] == max(seqs)


def test_acceptance_cancel_semantics(client):
    """取消是请求：cancel_requested 与终态分开表达。"""
    headers = _new_user(client)
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": "取消", "market": "stock"}).json()["data"]["id"]
    busy = ("STRATEGY_PARAMS = {'symbols': ['600000.SH'], 'n': 1}\n"
            "def initialize(ctx):\n    pass\n"
            "def handle_bar(ctx, data):\n    x = 0\n    while True:\n        x = x + 1\n")
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": busy, "revision": 1})
    run_id = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=headers,
                         json={"period_start": "20240102", "period_end": "20251231"}).json()["data"]["run_id"]
    r = client.post(f"{PREFIX}/strategy-runs/{run_id}/cancel", headers=headers)
    assert r.status_code == 204
    # 请求后立即查询：cancel_requested 已置位（状态可能尚未终态）
    d = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=headers).json()["data"]
    assert d["cancel_requested"] is True
    deadline = time.time() + 40
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=headers).json()["data"]
        if d["status"] in ("cancelled", "succeeded", "failed"):
            break
        time.sleep(0.1)
    assert d["status"] == "cancelled"  # 协作取消收敛终态
