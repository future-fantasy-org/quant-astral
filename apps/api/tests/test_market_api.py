# M7 行情接口测试：标的/快照/分时/K线翻页与增量/五档/上下文
PREFIX = "/pandaApi/agent_quant/api"


def test_instruments(client, demo_headers):
    r = client.get(f"{PREFIX}/market/instruments", headers=demo_headers)
    d = r.json()["data"]
    assert d["total"] == 13
    assert {"items", "total", "has_more", "next_offset"} <= set(d)
    r = client.get(f"{PREFIX}/market/instruments?market=stock&asset_type=etf&q=300", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert [i["symbol"] for i in items] == ["510300.SH"]
    r = client.get(f"{PREFIX}/market/instruments?market=futures", headers=demo_headers)
    rb = next(i for i in r.json()["data"]["items"] if i["symbol"] == "RB")
    assert rb["contract_multiplier"] == 10 and rb["dominant_id"]


def test_snapshot(client, demo_headers):
    r = client.get(f"{PREFIX}/market/snapshot?market=stock&symbol=600519.SH", headers=demo_headers)
    s = r.json()["data"]
    assert {"symbol", "name", "last", "change", "change_pct", "open", "high", "low", "prev_close",
            "volume", "amount", "ts", "market_status"} <= set(s)
    assert s["last"] > 0
    # 期货加字段
    r = client.get(f"{PREFIX}/market/snapshot?market=futures&symbol=RB", headers=demo_headers)
    f = r.json()["data"]
    assert "settlement_price" in f and "open_interest" in f and "dominant_id" in f
    # 未知标的
    r = client.get(f"{PREFIX}/market/snapshot?market=stock&symbol=XXX", headers=demo_headers)
    assert r.json()["code"] == 40401


def test_intraday(client, demo_headers):
    r = client.get(f"{PREFIX}/market/intraday?market=stock&symbol=600000.SH", headers=demo_headers)
    d = r.json()["data"]
    assert len(d["bars"]) == 240
    assert {"trading_day", "prev_close", "bars"} <= set(d)
    assert {"ts", "o", "h", "l", "c", "v", "a"} <= set(d["bars"][0])
    r = client.get(f"{PREFIX}/market/intraday?market=futures&symbol=CU", headers=demo_headers)
    assert len(r.json()["data"]["bars"]) == 360


def test_klines_pagination(client, demo_headers):
    r = client.get(f"{PREFIX}/market/klines?market=stock&symbol=600000.SH&period=1d&limit=100",
                   headers=demo_headers)
    d = r.json()["data"]
    assert len(d["bars"]) == 100 and d["has_more"] is True
    assert d["next_before"] == d["bars"][0]["ts"]
    # 用 next_before 向前翻页，不重叠
    r2 = client.get(f"{PREFIX}/market/klines?market=stock&symbol=600000.SH&period=1d&limit=100"
                    f"&before={d['next_before']}", headers=demo_headers)
    d2 = r2.json()["data"]
    all_ts = [b["ts"] for b in d["bars"]] + [b["ts"] for b in d2["bars"]]
    assert len(all_ts) == len(set(all_ts))  # 无重复 bar
    # end_date 截断
    r3 = client.get(f"{PREFIX}/market/klines?market=stock&symbol=600000.SH&period=1d&limit=1000"
                    f"&end_date=2018-06-30", headers=demo_headers)
    assert r3.json()["data"]["bars"][-1]["ts"] <= "2018-06-30"
    # 周线/月线
    r4 = client.get(f"{PREFIX}/market/klines?market=stock&symbol=600000.SH&period=1w&limit=10",
                    headers=demo_headers)
    assert len(r4.json()["data"]["bars"]) == 10
    r5 = client.get(f"{PREFIX}/market/klines?market=stock&symbol=600000.SH&period=1M&limit=10",
                    headers=demo_headers)
    assert len(r5.json()["data"]["bars"]) == 10
    # 分钟周期
    r6 = client.get(f"{PREFIX}/market/klines?market=stock&symbol=600000.SH&period=5m&limit=50",
                    headers=demo_headers)
    assert len(r6.json()["data"]["bars"]) == 50


def test_klines_updates(client, demo_headers):
    # 拉全量日线，再从中间 since 增量
    r = client.get(f"{PREFIX}/market/klines?market=stock&symbol=600036.SH&period=1d&limit=1000",
                   headers=demo_headers)
    bars = r.json()["data"]["bars"]
    mid = bars[len(bars) // 2]["ts"]
    r2 = client.get(f"{PREFIX}/market/klines/updates?market=stock&symbol=600036.SH&period=1d&since={mid}&limit=1000",
                    headers=demo_headers)
    up = r2.json()["data"]["bars"]
    assert up and all(b["ts"] > mid for b in up)  # since 边界：严格大于，不重复
    assert up[-1]["ts"] == bars[-1]["ts"]


def test_close_quote_and_context(client, demo_headers):
    r = client.get(f"{PREFIX}/market/close-quote?market=stock&symbol=600000.SH", headers=demo_headers)
    q = r.json()["data"]
    assert len(q["bids"]) == 5 and len(q["asks"]) == 5
    assert q["bids"][0][0] < q["asks"][0][0]
    for p, v in q["bids"] + q["asks"]:
        assert p > 0 and v > 0
    r = client.get(f"{PREFIX}/market/context?market=futures&symbol=RB", headers=demo_headers)
    c = r.json()["data"]
    assert c["partial"] is False
    topics = {g["topic"] for g in c["groups"]}
    assert topics == {"risk", "events", "flows", "positions"}
    for g in c["groups"]:
        assert all({"label", "value"} <= set(i) for i in g["items"])


def test_market_requires_auth(client):
    r = client.get(f"{PREFIX}/market/instruments")
    assert r.status_code == 401
