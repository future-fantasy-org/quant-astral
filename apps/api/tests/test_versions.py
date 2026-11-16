from tests.conftest import P, STRATEGY_CODE


def test_version_lifecycle(client, user_headers):
    h = user_headers
    r = client.post(f"{P}/strategy", headers=h, json={
        "name": "版本策略B", "market": "stock", "reference_market": "stock"})
    sid = r.json()["data"]["id"]
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    rev = r.json()["data"]["revision"]
    client.patch(f"{P}/strategy/{sid}", headers=h, json={"code": STRATEGY_CODE, "revision": rev})

    # create v1
    r = client.post(f"{P}/strategy/{sid}/versions", headers=h, json={"name": "v1-基线"})
    assert r.status_code == 201, r.text
    v1 = r.json()["data"]
    assert v1["version_number"] == 1

    # list
    r = client.get(f"{P}/strategy/{sid}/versions", headers=h)
    assert r.json()["data"]["total"] == 1
    assert r.json()["data"]["items"][0]["name"] == "v1-基线"

    # mutate strategy, then restore
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    rev = r.json()["data"]["revision"]
    client.patch(f"{P}/strategy/{sid}", headers=h,
                 json={"code": STRATEGY_CODE.replace("200000", "999999"), "revision": rev})
    r = client.post(f"{P}/strategy/{sid}/versions/{v1['version_id']}/restore", headers=h)
    assert r.status_code == 200 and r.json()["data"]["restored_version"] == 1
    r = client.get(f"{P}/strategy/{sid}", headers=h)
    assert "200000" in r.json()["data"]["code"]

    # rename + delete version
    r = client.patch(f"{P}/strategy/{sid}/versions/{v1['version_id']}", headers=h, json={"name": "v1-改名"})
    assert r.status_code == 200
    r = client.delete(f"{P}/strategy/{sid}/versions/{v1['version_id']}", headers=h)
    assert r.status_code == 200
    r = client.get(f"{P}/strategy/{sid}/versions", headers=h)
    assert r.json()["data"]["total"] == 0

    # versioned-page should not list it anymore
    r = client.get(f"{P}/strategy/versioned-page", headers=h)
    ids = [i["id"] for i in r.json()["data"]["items"]]
    assert sid not in ids
