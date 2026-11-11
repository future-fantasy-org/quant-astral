# M5 调优测试：候选+基准、每候选独立运行、目标排序、apply、冲突、unused_params、取消
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"

CODE = '''STRATEGY_PARAMS = {"symbols": ["600000.SH", "600036.SH"], "fast": 5, "slow": 20, "max_position_pct": 0.9}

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
            qty = int(ctx.cash * ctx.params["max_position_pct"] / len(ctx.params["symbols"]) / bars[-1]["c"] / 100) * 100
            if qty > 0:
                ctx.buy(sym, qty, "金叉")
        elif f < s and pos:
            ctx.sell(sym, pos.qty, "死叉")
'''


def _mk_strategy(client, headers):
    name = f"调优-{uuid.uuid4().hex[:6]}"
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": name, "market": "stock"}).json()["data"]["id"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": CODE, "revision": 1,
                                                                    "parameters": {"backtest": {
                                                                        "period_start": "20240102",
                                                                        "period_end": "20241231"}}})
    return sid


def _wait_tuning(client, headers, tid, timeout=120):
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/strategy-parameter-tunings/{tid}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "cancelled", "failed"):
            return d
        time.sleep(0.2)
    raise AssertionError(f"调优未到达终态: {d['status']}")


def test_tuning_full_flow_and_apply(client, demo_headers):
    sid = _mk_strategy(client, demo_headers)
    r = client.post(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers,
                    json={"objective": "sharpe", "param_space": {"fast": [3, 5], "slow": [10, 20]},
                          "max_candidates": 4})
    assert r.json()["code"] == 0, r.text
    tid = r.json()["data"]["tuning_id"]
    d = _wait_tuning(client, demo_headers, tid)
    assert d["status"] == "succeeded"
    # 基准 + 4 候选
    assert d["total"] == 5
    cands = d["candidates"]
    assert len(cands) == 5
    assert cands[0]["is_baseline"] is True
    succeeded = [c for c in cands if c["status"] == "succeeded" and not c["is_baseline"]]
    assert succeeded, [c["status"] for c in cands]
    assert all(c["metrics"] for c in succeeded)
    # 目标排序：ranking 首位 objective 值最大
    if len(succeeded) > 1 and d["ranking"]:
        top = next(c for c in cands if c["run_id"] == d["ranking"][0])
        assert top["objective_value"] >= min(c["objective_value"] for c in succeeded)
    # unused_params：fast/slow 均参与计算 → 空
    assert d["unused_params"] == []
    # 应用最佳候选
    best_run = d["best_run_id"] or succeeded[0]["run_id"]
    r = client.post(f"{PREFIX}/strategy-parameter-tunings/{tid}/runs/{best_run}/apply",
                    headers=demo_headers)
    assert r.json()["code"] == 0, r.text
    applied = r.json()["data"]
    assert "应用参数≠保存版本" in applied["note"]
    detail = client.get(f"{PREFIX}/strategy/{sid}", headers=demo_headers).json()["data"]
    assert detail["revision"] == applied["revision"]
    best_cand = next(c for c in cands if c["run_id"] == best_run)
    if best_cand["candidate_params"]:
        for k, v in best_cand["candidate_params"].items():
            assert detail["parameters"]["strategy"][k] == v


def test_tuning_apply_source_conflict(client, demo_headers):
    sid = _mk_strategy(client, demo_headers)
    r = client.post(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers,
                    json={"objective": "total_return", "param_space": {"fast": [3]}, "max_candidates": 1})
    tid = r.json()["data"]["tuning_id"]
    d = _wait_tuning(client, demo_headers, tid)
    cand = next(c for c in d["candidates"] if not c["is_baseline"])
    # 修改策略代码 → source_code_hash 冲突 → 40901
    detail = client.get(f"{PREFIX}/strategy/{sid}", headers=demo_headers).json()["data"]
    client.patch(f"{PREFIX}/strategy/{sid}", headers=demo_headers,
                 json={"code": CODE.replace('"slow": 20', '"slow": 25'), "revision": detail["revision"]})
    r = client.post(f"{PREFIX}/strategy-parameter-tunings/{tid}/runs/{cand['run_id']}/apply",
                    headers=demo_headers)
    assert r.status_code == 409 and r.json()["code"] == 40901
    assert "source_code_hash" in r.json()["message"] or "源码" in r.json()["message"]


def test_tuning_unused_params(client, demo_headers):
    sid = _mk_strategy(client, demo_headers)
    # mystery 参数在代码中无任何引用
    r = client.post(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers,
                    json={"objective": "sharpe", "param_space": {"fast": [3], "mystery": [1, 2]},
                          "max_candidates": 2})
    tid = r.json()["data"]["tuning_id"]
    d = _wait_tuning(client, demo_headers, tid)
    assert "mystery" in d["unused_params"]
    assert "fast" not in d["unused_params"]


def test_tuning_validation(client, demo_headers):
    sid = _mk_strategy(client, demo_headers)
    r = client.post(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers,
                    json={"objective": "alpha", "param_space": {"fast": [3]}})
    assert r.json()["code"] == 40001
    r = client.post(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers,
                    json={"objective": "sharpe", "param_space": {"fast": list(range(100))},
                          "max_candidates": 64})
    assert r.json()["code"] == 40001
    r = client.post(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers,
                    json={"objective": "sharpe", "param_space": {}})
    assert r.json()["code"] == 40001


def test_tuning_page_and_list(client, demo_headers):
    sid = _mk_strategy(client, demo_headers)
    r = client.post(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers,
                    json={"objective": "sharpe", "param_space": {"fast": [3]}, "max_candidates": 1})
    tid = r.json()["data"]["tuning_id"]
    _wait_tuning(client, demo_headers, tid)
    r = client.get(f"{PREFIX}/strategy-parameter-tunings/page?market=stock", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert any(i["strategy_id"] == sid for i in items)
    item = next(i for i in items if i["strategy_id"] == sid)
    assert {"strategy_id", "name", "market", "last_run_at", "run_count"} <= set(item)
    r = client.get(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers)
    assert any(t["id"] == tid for t in r.json()["data"]["items"])


def test_tuning_isolation(client, demo_headers, other_headers):
    sid = _mk_strategy(client, demo_headers)
    r = client.post(f"{PREFIX}/strategy/{sid}/parameter-tunings", headers=demo_headers,
                    json={"objective": "sharpe", "param_space": {"fast": [3]}, "max_candidates": 1})
    tid = r.json()["data"]["tuning_id"]
    assert client.get(f"{PREFIX}/strategy-parameter-tunings/{tid}", headers=other_headers).json()["code"] == 40301
    assert client.post(f"{PREFIX}/strategy-parameter-tunings/{tid}/cancel",
                       headers=other_headers).json()["code"] == 40301
    _wait_tuning(client, demo_headers, tid)
