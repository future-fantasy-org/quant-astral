import time

from tests.conftest import P, STRATEGY_CODE


def test_tuning_small_space(client, user_headers):
    h = user_headers
    r = client.post(f"{P}/strategy", headers=h, json={
        "name": "调优策略D", "market": "stock", "reference_market": "stock"})
    sid = r.json()["data"]["id"]
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    rev = r.json()["data"]["revision"]
    client.patch(f"{P}/strategy/{sid}", headers=h,
                 json={"code": STRATEGY_CODE, "revision": rev})

    r = client.post(f"{P}/strategy/{sid}/parameter-tunings", headers=h, json={
        "objective": "sharpe",
        "param_space": {"ma_window": [3, 8], "buy_amount": [100000, 300000]},
        "max_candidates": 4,
    })
    assert r.status_code == 201, r.text
    tid = r.json()["data"]["tuning_id"]

    deadline = time.time() + 180
    while time.time() < deadline:
        r = client.get(f"{P}/strategy-parameter-tunings/{tid}", headers=h)
        d = r.json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(1)
    assert d["status"] == "succeeded", d
    assert d["baseline_run_id"] and d["best_run_id"]
    assert len(d["candidates"]) == 4
    cand = d["candidates"][0]
    assert {"run_id", "candidate_params", "effective_params", "status", "objective_value", "metrics"} <= set(cand)

    # apply best candidate
    r = client.post(f"{P}/strategy-parameter-tunings/{tid}/runs/{d['best_run_id']}/apply", headers=h)
    assert r.status_code == 200, r.text
    applied = r.json()["data"]
    assert "code" in applied and applied["revision"] >= 2
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    assert applied["revision"] == r.json()["data"]["revision"]

    # page aggregation
    r = client.get(f"{P}/strategy-parameter-tunings/page", headers=h)
    assert any(i["strategy_id"] == sid for i in r.json()["data"]["items"])

    # per-strategy list
    r = client.get(f"{P}/strategy/{sid}/parameter-tunings", headers=h)
    assert any(t["id"] == tid for t in r.json()["data"]["items"])
