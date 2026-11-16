from tests.conftest import P


def test_instruments_paging_and_filter(client, user_headers):
    h = user_headers
    r = client.get(f"{P}/market/instruments", headers=h, params={"market": "futures", "limit": 2})
    assert r.status_code == 200
    d = r.json()["data"]
    assert d["total"] == 4 and len(d["items"]) == 2 and d["has_more"]
    fut = d["items"][0]
    assert "contract_multiplier" in fut and "dominant_id" in fut
    r = client.get(f"{P}/market/instruments", headers=h, params={"q": "茅台"})
    assert r.json()["data"]["total"] == 1
    r = client.get(f"{P}/market/instruments", headers=h, params={"asset_type": "etf"})
    assert r.json()["data"]["total"] == 3


def test_snapshot_and_quote(client, user_headers):
    h = user_headers
    r = client.get(f"{P}/market/snapshot", headers=h, params={"market": "stock", "symbol": "600519.SH"})
    d = r.json()["data"]
    for k in ("symbol", "last", "change", "change_pct", "open", "high", "low", "prev_close", "volume", "ts"):
        assert k in d
    r = client.get(f"{P}/market/close-quote", headers=h, params={"symbol": "RB"})
    d = r.json()["data"]
    assert len(d["bids"]) == 5 and len(d["asks"]) == 5


def test_intraday_and_context(client, user_headers):
    h = user_headers
    r = client.get(f"{P}/market/intraday", headers=h, params={"symbol": "600519.SH"})
    d = r.json()["data"]
    assert d["trading_day"] and len(d["bars"]) == 240
    assert d["prev_close"]
    r = client.get(f"{P}/market/context", headers=h, params={"symbol": "RB"})
    groups = r.json()["data"]["groups"]
    assert {g["topic"] for g in groups} >= {"risk", "events", "flows", "positions"}


def test_klines_periods(client, user_headers):
    h = user_headers
    for period, expect in (("1d", None), ("1w", None), ("1M", None), ("5m", None), ("15m", None)):
        r = client.get(f"{P}/market/klines", headers=h,
                       params={"market": "stock", "symbol": "600519.SH", "period": period, "limit": 50})
        assert r.status_code == 200, r.text
        bars = r.json()["data"]["bars"]
        assert bars and all(set(b) >= {"ts", "o", "h", "l", "c", "v", "a"} for b in bars)
    r = client.get(f"{P}/market/klines", headers=h,
                   params={"symbol": "600519.SH", "period": "2d"})
    assert r.status_code == 400 and r.json()["code"] == 40001
    # pagination via before
    r = client.get(f"{P}/market/klines", headers=h,
                   params={"symbol": "600519.SH", "period": "1d", "limit": 10})
    first = r.json()["data"]["bars"][0]["ts"]
    r2 = client.get(f"{P}/market/klines", headers=h,
                    params={"symbol": "600519.SH", "period": "1d", "limit": 10, "before": first})
    assert r2.json()["data"]["bars"][-1]["ts"] < first
    # updates
    r = client.get(f"{P}/market/klines/updates", headers=h,
                   params={"symbol": "600519.SH", "period": "1d", "since": "2020-01-01", "limit": 5})
    assert r.status_code == 200 and len(r.json()["data"]["bars"]) == 5
