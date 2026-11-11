# M3 执行域测试：回测引擎（整手/T+1/费率/期货保证金/快照不变量）、取消、导出
import json
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"

STOCK_CODE = '''
STRATEGY_PARAMS = {"symbols": ["600000.SH", "600036.SH"], "fast": 3, "slow": 10, "max_position_pct": 0.9}

def initialize(ctx):
    ctx.log("init")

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
            ctx.sell(sym, pos.qty, "死叉")
'''

FUTURES_CODE = '''
STRATEGY_PARAMS = {"contracts": ["RB"], "n": 5}

def initialize(ctx):
    pass

def handle_bar(ctx, data):
    bars = data.bars("RB", ctx.params["n"] + 1)
    if len(bars) < ctx.params["n"] + 1:
        return
    ma = sum(b["c"] for b in bars[-ctx.params["n"]:]) / ctx.params["n"]
    pos = ctx.positions.get("RB")
    if bars[-1]["c"] > ma and not pos:
        ctx.open_long("RB", 2, "突破")
    elif bars[-1]["c"] < ma and pos:
        ctx.close_long("RB", pos.qty, "回落")
'''


def _wait_terminal(client, headers, path, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(f"{PREFIX}{path}", headers=headers)
        d = r.json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return d
        time.sleep(0.1)
    raise AssertionError(f"运行未在 {timeout}s 内到达终态: {d}")


def _mk(client, headers, asset, **kw):
    name = f"{asset}-{uuid.uuid4().hex[:6]}"
    r = client.post(f"{PREFIX}/{asset}", headers=headers, json={"name": name, "market": kw.get("market", "stock"),
                                                                "reference_market": kw.get("reference_market", "stock")})
    aid = r.json()["data"]["id"]
    return aid


def _set_code(client, headers, asset, aid, code, revision=1, **extra):
    body = {"code": code, "revision": revision}
    body.update(extra)
    r = client.patch(f"{PREFIX}/{asset}/{aid}", headers=headers, json=body)
    assert r.json()["code"] == 0, r.text
    return r.json()["data"]


def test_backtest_engine_stock(client, demo_headers):
    sid = _mk(client, demo_headers, "strategy")
    _set_code(client, demo_headers, "strategy", sid, STOCK_CODE)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20250630", "init_balance": 1_000_000})
    assert r.status_code == 201, r.text
    run_id = r.json()["data"]["run_id"]
    d = _wait_terminal(client, demo_headers, f"/strategy-runs/{run_id}")
    assert d["status"] == "succeeded", d.get("error")
    m = d["metrics"]
    assert m["total_return"] is not None
    assert m["max_drawdown"] is None or m["max_drawdown"] <= 0
    assert m["trade_count"] == len(d["trades"])
    # 整手与费率
    for t in d["trades"]:
        if t["side"] == "buy":
            assert t["qty"] % 100 == 0
        assert t["fee"] >= 5.0
    # 账户汇总一致
    s = d["account_summary"]
    assert s["final_equity"] == d["equity"][-1]["equity"]
    assert d["data_version"] == "SYNTHETIC-v2"
    # 净值点字段
    p = d["equity"][0]
    assert {"ts", "equity", "benchmark", "return_pct"} <= set(p)


def test_backtest_snapshot_invariant(client, demo_headers):
    """修改资产代码/参数后，历史运行详情不变（系统设计 §11）。"""
    sid = _mk(client, demo_headers, "strategy")
    _set_code(client, demo_headers, "strategy", sid, STOCK_CODE)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20241231"})
    run_id = r.json()["data"]["run_id"]
    d1 = _wait_terminal(client, demo_headers, f"/strategy-runs/{run_id}")
    assert d1["status"] == "succeeded"
    # 修改代码（换参数）与资产参数
    _set_code(client, demo_headers, "strategy", sid, STOCK_CODE.replace('"fast": 3', '"fast": 6'),
              revision=d1["parameters"] and 2)
    before = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=demo_headers).json()["data"]
    assert before["code"] == STOCK_CODE
    assert before["parameters"]["period_end"] == "20241231"
    assert before["metrics"] == d1["metrics"]


def test_backtest_validation_gate(client, demo_headers):
    sid = _mk(client, demo_headers, "strategy")
    _set_code(client, demo_headers, "strategy", sid, "def initialize(ctx):\n    pass\n")  # 无 handle_bar/STRATEGY_PARAMS
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers, json={})
    assert r.status_code == 409 and r.json()["code"] == 40902
    assert "errors" in (r.json()["data"] or {})


def test_backtest_idempotency(client, demo_headers):
    sid = _mk(client, demo_headers, "strategy")
    _set_code(client, demo_headers, "strategy", sid, STOCK_CODE)
    body = {"period_start": "20240102", "period_end": "20240630"}
    h = {**demo_headers, "Idempotency-Key": "idem-m3-1"}
    r1 = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h, json=body)
    r2 = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h, json=body)
    assert r1.json()["data"]["run_id"] == r2.json()["data"]["run_id"]
    # 同 key 不同内容 → 40901
    r3 = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=h,
                     json={"period_start": "20240102", "period_end": "20250630"})
    assert r3.json()["code"] == 40901


def test_data_insufficient(client, demo_headers):
    sid = _mk(client, demo_headers, "strategy")
    _set_code(client, demo_headers, "strategy", sid, STOCK_CODE)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20250101", "period_end": "20250110"})
    assert r.json()["code"] == 42001
    # 未知标的
    _set_code(client, demo_headers, "strategy", sid,
              STOCK_CODE.replace('"600000.SH"', '"999999.SH"'), revision=2)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20240630"})
    assert r.json()["code"] == 42001


def test_backtest_futures_margin(client, demo_headers):
    sid = _mk(client, demo_headers, "strategy", market="futures", reference_market="futures")
    _set_code(client, demo_headers, "strategy", sid, FUTURES_CODE)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20250630",
                          "init_balance": 1_000_000, "margin_multiplier": 1.0})
    run_id = r.json()["data"]["run_id"]
    d = _wait_terminal(client, demo_headers, f"/strategy-runs/{run_id}")
    assert d["status"] == "succeeded", d.get("error")
    assert any(t["symbol"] == "RB" for t in d["trades"])
    for t in d["trades"]:
        assert t["qty"] <= 2 or t["offset"] == "close"


def test_cancel_flow(client, demo_headers):
    sid = _mk(client, demo_headers, "strategy")
    # 死循环策略：依赖 rlimit/取消终止
    busy = ("STRATEGY_PARAMS = {'symbols': ['600000.SH'], 'n': 1}\n"
            "def initialize(ctx):\n    pass\n"
            "def handle_bar(ctx, data):\n"
            "    x = 0\n"
            "    while True:\n"
            "        x = x + 1\n")
    _set_code(client, demo_headers, "strategy", sid, busy)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20251231"})
    run_id = r.json()["data"]["run_id"]
    r = client.post(f"{PREFIX}/strategy-runs/{run_id}/cancel", headers=demo_headers)
    assert r.status_code == 204
    d = _wait_terminal(client, demo_headers, f"/strategy-runs/{run_id}", timeout=40)
    assert d["status"] in ("cancelled",) or d["cancel_requested"]
    # 重复取消 → 40902
    r = client.post(f"{PREFIX}/strategy-runs/{run_id}/cancel", headers=demo_headers)
    assert r.json()["code"] == 40902


def test_exports_csv_pdf(client, demo_headers):
    sid = _mk(client, demo_headers, "strategy")
    _set_code(client, demo_headers, "strategy", sid, STOCK_CODE)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20250630"})
    run_id = r.json()["data"]["run_id"]
    _wait_terminal(client, demo_headers, f"/strategy-runs/{run_id}")
    r = client.get(f"{PREFIX}/strategy-runs/{run_id}/trades.csv", headers=demo_headers)
    assert r.status_code == 200
    assert r.content.startswith(b"\xef\xbb\xbf")
    text = r.content.decode("utf-8-sig")
    assert text.splitlines()[0] == "ts,symbol,side,offset,price,qty,fee,reason"
    detail = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=demo_headers).json()["data"]
    n_rows = len(text.strip().splitlines()) - 1
    assert n_rows == len(detail["trades"])
    r = client.get(f"{PREFIX}/strategy-runs/{run_id}/report.pdf", headers=demo_headers)
    assert r.status_code == 200 and r.content[:4] == b"%PDF"
    # 40301 隔离
    r = client.get(f"{PREFIX}/strategy-runs/{run_id}/trades.csv",
                   headers={"Authorization": "Bearer bad"})
    assert r.status_code == 401


def test_run_isolation_40301(client, demo_headers, other_headers):
    sid = _mk(client, demo_headers, "strategy")
    _set_code(client, demo_headers, "strategy", sid, STOCK_CODE)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20240630"})
    run_id = r.json()["data"]["run_id"]
    r = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=other_headers)
    assert r.status_code == 403 and r.json()["code"] == 40301
    r = client.get(f"{PREFIX}/strategy-runs/{run_id}/stream", headers=other_headers)
    assert r.status_code == 403
    r = client.post(f"{PREFIX}/strategy-runs/{run_id}/cancel", headers=other_headers)
    assert r.json()["code"] == 40301
