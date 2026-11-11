# M3 因子分析测试：IC/RankIC/分组/多空/衰减/自相关、样本不足 42001、快照隔离
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"


def _mk_factor(client, headers, code, code_type="formula", market="stock", params=None):
    name = f"因子-{uuid.uuid4().hex[:6]}"
    r = client.post(f"{PREFIX}/factor", headers=headers, json={"name": name, "market": market, "code_type": code_type})
    fid = r.json()["data"]["id"]
    r = client.patch(f"{PREFIX}/factor/{fid}", headers=headers,
                     json={"code": code, "code_type": code_type, "revision": 1,
                           **({"parameters": {"analysis": params}} if params else {})})
    assert r.json()["code"] == 0, r.text
    return fid


def _wait(client, headers, run_id, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/factor-runs/{run_id}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return d
        time.sleep(0.1)
    raise AssertionError(f"因子分析未到达终态: {d}")


def test_factor_analysis_formula_momentum(client, demo_headers):
    fid = _mk_factor(client, demo_headers, "close / delay(close, 20) - 1")
    r = client.post(f"{PREFIX}/factor/run-analysis/{fid}", headers=demo_headers,
                    json={"period_start": "20230103", "period_end": "20251231"})
    assert r.status_code == 201, r.text
    run_id = r.json()["data"]["run_id"]
    d = _wait(client, demo_headers, run_id)
    assert d["status"] == "succeeded", d.get("error")
    fd = d["factor_data"]
    assert fd["ic_mean"] is not None
    assert -1 <= fd["ic_mean"] <= 1
    assert fd["rank_ic_mean"] is not None
    assert fd["icir"] is not None
    assert fd["significance_p"] is None or 0 <= fd["significance_p"] <= 1
    assert fd["monotonicity"] is None or -1 <= fd["monotonicity"] <= 1
    # 分组曲线与图表
    assert len(d["group_return"]) == 5
    for g in d["group_return"]:
        assert g["group"] in range(1, 6) and len(g["cumulative"]) > 10
    charts = d["ic_charts"]
    assert len(charts["series"]) > 10
    assert {"ts", "ic", "rank_ic"} <= set(charts["series"][0])
    assert len(charts["decay"]) == 5 and charts["decay"][0]["lag"] == 1
    assert len(charts["autocorr"]) == 5
    assert "ic_bins" in charts["distribution"] and "ic_counts" in charts["distribution"]
    # 最新因子值
    assert len(d["last_date_top_factor"]) > 0
    assert {"symbol", "name", "value"} <= set(d["last_date_top_factor"][0])
    # 多空曲线
    assert len(d["return_chart"]["long_short"]) > 10


def test_factor_analysis_python(client, demo_headers):
    code = '''
class MomFactor(Factor):
    def compute(self, data):
        out = {}
        for sym, closes in data["close"].items():
            out[sym] = [c / closes[i - 20] - 1 if i >= 20 and closes[i - 20] else 0.0
                        for i, c in enumerate(closes)]
        return out
'''
    fid = _mk_factor(client, demo_headers, code, code_type="python")
    r = client.post(f"{PREFIX}/factor/run-analysis/{fid}", headers=demo_headers,
                    json={"period_start": "20230103", "period_end": "20251231", "stock_pool": "全市场"})
    d = _wait(client, demo_headers, r.json()["data"]["run_id"])
    assert d["status"] == "succeeded", d.get("error")
    assert d["factor_data"]["ic_mean"] is not None


def test_factor_sample_insufficient(client, demo_headers):
    fid = _mk_factor(client, demo_headers, "close / delay(close, 20) - 1")
    r = client.post(f"{PREFIX}/factor/run-analysis/{fid}", headers=demo_headers,
                    json={"period_start": "20250101", "period_end": "20250301"})
    assert r.json()["code"] == 42001
    assert "不足" in r.json()["message"]


def test_factor_direction_and_groups(client, demo_headers):
    fid = _mk_factor(client, demo_headers, "rank(volume)")
    r = client.post(f"{PREFIX}/factor/run-analysis/{fid}", headers=demo_headers,
                    json={"period_start": "20230103", "period_end": "20251231",
                          "factor_direction": -1, "group_number": 3})
    d = _wait(client, demo_headers, r.json()["data"]["run_id"])
    assert d["status"] == "succeeded", d.get("error")
    assert len(d["group_return"]) == 3
    assert d["parameters"]["factor_direction"] == -1


def test_factor_snapshot_and_idempotency(client, demo_headers):
    fid = _mk_factor(client, demo_headers, "close / delay(close, 20) - 1")
    body = {"period_start": "20230103", "period_end": "20240601"}
    h = {**demo_headers, "Idempotency-Key": "idem-factor-1"}
    r1 = client.post(f"{PREFIX}/factor/run-analysis/{fid}", headers=h, json=body)
    r2 = client.post(f"{PREFIX}/factor/run-analysis/{fid}", headers=h, json=body)
    assert r1.json()["data"]["run_id"] == r2.json()["data"]["run_id"]
    d = _wait(client, demo_headers, r1.json()["data"]["run_id"])
    assert d["status"] == "succeeded"
    # 修改因子代码 → 历史运行快照不变
    client.patch(f"{PREFIX}/factor/{fid}", headers=demo_headers,
                 json={"code": "rank(volume) * 2", "revision": 2})
    d2 = client.get(f"{PREFIX}/factor-runs/{d['id']}", headers=demo_headers).json()["data"]
    assert d2["code"] == "close / delay(close, 20) - 1"
    assert d2["factor_data"] == d["factor_data"]


def test_factor_run_isolation(client, demo_headers, other_headers):
    fid = _mk_factor(client, demo_headers, "close / delay(close, 20) - 1")
    r = client.post(f"{PREFIX}/factor/run-analysis/{fid}", headers=demo_headers,
                    json={"period_start": "20230103", "period_end": "20240601"})
    run_id = r.json()["data"]["run_id"]
    assert client.get(f"{PREFIX}/factor-runs/{run_id}", headers=other_headers).json()["code"] == 40301
    assert client.post(f"{PREFIX}/factor-runs/{run_id}/cancel", headers=other_headers).json()["code"] == 40301
