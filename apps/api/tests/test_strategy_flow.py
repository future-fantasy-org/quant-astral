import time

from tests.conftest import P, STRATEGY_CODE


def _create_strategy(client, h, name):
    r = client.post(f"{P}/strategy", headers=h, json={
        "name": name, "description": "flow test", "market": "stock", "reference_market": "stock"})
    assert r.status_code == 201, r.text
    return r.json()["data"]["id"]


def _put_code(client, h, sid, code=STRATEGY_CODE):
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    rev = r.json()["data"]["revision"]
    r = client.patch(f"{P}/strategy/{sid}", headers=h, json={"code": code, "revision": rev})
    assert r.status_code == 200, r.text


def test_strategy_flow(client, user_headers):
    h = user_headers
    sid = _create_strategy(client, h, "流测策略A")

    # initial empty-code state
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    d = r.json()["data"]
    assert d["code"] == "" and d["revision"] == 1
    assert "backtest" in d["parameters"] and "strategy" in d["parameters"]

    # PATCH with wrong revision -> 40901
    r = client.patch(f"{P}/strategy/{sid}", headers=h, json={"name": "x", "revision": 999})
    assert r.status_code == 409 and r.json()["code"] == 40901

    # PATCH code ok, revision bumps
    _put_code(client, h, sid)
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    assert r.json()["data"]["revision"] == 2

    # validate-code
    r = client.post(f"{P}/strategy/validate-code", headers=h,
                    json={"code": STRATEGY_CODE, "market": "stock", "reference_market": "stock", "scope": "full"})
    assert r.status_code == 200 and r.json()["data"]["ok"] is True

    # run backtest
    r = client.post(f"{P}/strategy/run-backtest/{sid}", headers=h,
                    json={"backtest": {"period_start": "20240101", "period_end": "20241231"}})
    assert r.status_code == 201, r.text
    run_id = r.json()["data"]["run_id"]

    # idempotency: same key + same body returns same run
    r2 = client.post(f"{P}/strategy/run-backtest/{sid}", headers={**h, "Idempotency-Key": "flow-key-1"},
                     json={"backtest": {"period_start": "20240101", "period_end": "20241231"}})
    run_id2 = r2.json()["data"]["run_id"]
    r3 = client.post(f"{P}/strategy/run-backtest/{sid}", headers={**h, "Idempotency-Key": "flow-key-1"},
                     json={"backtest": {"period_start": "20240102", "period_end": "20241231"}})
    assert r3.status_code == 409 and r3.json()["code"] == 40901

    # poll to succeeded
    for _ in range(120):
        r = client.get(f"{P}/strategy-runs/{run_id}", headers=h)
        status = r.json()["data"]["status"]
        if status in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(0.5)
    assert status == "succeeded", r.json()["data"].get("error")
    detail = r.json()["data"]
    assert detail["metrics"] and detail["equity"] and detail["data_version"] == "SYNTHETIC-v2"
    assert detail["parameters"]["backtest"]["period_start"] == "20240101"
    equity_before = detail["equity"]

    # snapshot invariant: change params, old run detail unchanged
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    rev = r.json()["data"]["revision"]
    client.patch(f"{P}/strategy/{sid}", headers=h,
                 json={"code": STRATEGY_CODE.replace("200000", "50000"), "revision": rev})
    r = client.get(f"{P}/strategy-runs/{run_id}", headers=h)
    assert r.json()["data"]["equity"] == equity_before

    # runs list
    r = client.get(f"{P}/strategy/runs/{sid}", headers=h)
    assert r.json()["data"]["total"] >= 2  # run_id2 also exists
    item = r.json()["data"]["items"][0]
    assert item["status"] in ("succeeded", "queued", "running")

    # CSV export
    r = client.get(f"{P}/strategy-runs/{run_id}/trades.csv", headers=h)
    assert r.status_code == 200
    assert r.content.startswith(b"\xef\xbb\xbf")
    assert b"ts,symbol,side,offset" in r.content

    # PDF export
    r = client.get(f"{P}/strategy-runs/{run_id}/report.pdf", headers=h)
    assert r.status_code == 200 and r.content[:4] == b"%PDF"

    # cancel a queued/terminal run endpoint shape
    r = client.post(f"{P}/strategy-runs/{run_id}/cancel", headers=h)
    assert r.status_code in (204, 409)  # terminal -> 40902 acceptable

    # delete with wrong confirm_name
    r = client.delete(f"{P}/strategy/{sid}?confirm_name=wrong", headers=h)
    assert r.status_code == 400 and r.json()["code"] == 40001


def test_strategy_page_cards(client, user_headers):
    h = user_headers
    r = client.get(f"{P}/strategy/page", headers=h, params={"market": "stock", "limit": 5})
    assert r.status_code == 200
    d = r.json()["data"]
    assert d["total"] >= 1
    card = d["items"][0]
    assert set(card) >= {"id", "name", "market", "updated_at", "last_run_summary", "equity_thumbnail"}
