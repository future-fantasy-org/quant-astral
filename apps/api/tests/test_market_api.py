"""行情域 API 契约测试：instruments / snapshot / intraday / klines 翻页增量 / close-quote / context。"""
import os
import tempfile

import pytest

_TMPDIR = tempfile.mkdtemp(prefix="qa-market-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.db import reset_db  # noqa: E402
from app.services.market_data import GAP_DAYS  # noqa: E402

P = "/pandaApi/agent_quant/api"


@pytest.fixture()
def client():
    from app.main import create_app

    db_file = os.environ["QUANT_ASTRAL_DB"]
    if os.path.exists(db_file):
        os.remove(db_file)
    reset_db()
    with TestClient(create_app()) as c:
        yield c


@pytest.fixture()
def h():
    return {"Authorization": f"Bearer {issue_token(1)}"}


class TestInstruments:
    def test_stock_page_shape(self, client, h):
        r = client.get(f"{P}/market/instruments?market=stock&offset=0&limit=5", headers=h)
        assert r.status_code == 200
        d = r.json()["data"]
        assert {"items", "total", "has_more", "next_offset"} <= set(d)
        item = d["items"][0]
        assert {"symbol", "name", "trading_code", "exchange"} <= set(item)
        assert d["total"] > d["items"].__len__()

    def test_etf_combination(self, client, h):
        r = client.get(f"{P}/market/instruments?market=stock&asset_type=etf", headers=h)
        d = r.json()["data"]
        assert d["total"] >= 3
        assert all(i["asset_type"] == "etf" for i in d["items"])
        assert any(i["symbol"] == "510300.SH" for i in d["items"])

    def test_futures_extended_fields(self, client, h):
        r = client.get(f"{P}/market/instruments?market=futures", headers=h)
        d = r.json()["data"]
        item = next(i for i in d["items"] if i["symbol"] == "IF主连")
        assert {"dominant_id", "underlying_symbol", "contract_multiplier", "trading_hours"} <= set(item)
        assert item["contract_multiplier"] == 300

    def test_invalid_market(self, client, h):
        r = client.get(f"{P}/market/instruments?market=bond", headers=h)
        assert r.status_code == 400


class TestSnapshot:
    def test_stock_snapshot(self, client, h):
        r = client.get(f"{P}/market/snapshot?market=stock&symbol=600000.SH", headers=h)
        assert r.status_code == 200
        d = r.json()["data"]
        for k in ("last", "change", "change_pct", "open", "high", "low", "prev_close", "volume", "amount", "trading_day"):
            assert k in d

    def test_futures_snapshot_contract(self, client, h):
        r = client.get(f"{P}/market/snapshot?market=futures&symbol=RB主连", headers=h)
        d = r.json()["data"]
        assert {"settlement", "open_interest", "contract"} <= set(d)
        assert d["contract"]["dominant_id"] == "RB2605"

    def test_missing_symbol_not_found(self, client, h):
        r = client.get(f"{P}/market/snapshot?market=stock&symbol=NOPE.SH", headers=h)
        assert r.status_code == 404
        assert r.json()["code"] == "not_found"


class TestIntraday:
    def test_intraday_shape(self, client, h):
        r = client.get(f"{P}/market/intraday?market=stock&symbol=000001.SH", headers=h)
        d = r.json()["data"]
        assert {"trading_day", "data_time", "prev_close", "bars"} <= set(d)
        bar = d["bars"][0]
        assert {"ts", "o" if False else "open", "high", "low", "close", "volume", "amount"} <= set(bar)
        assert d["bars"][0]["ts"].startswith(d["trading_day"])


class TestKlines:
    def test_daily_desc_pagination(self, client, h):
        r1 = client.get(f"{P}/market/klines?market=stock&symbol=600000.SH&period=1d&limit=10", headers=h)
        d1 = r1.json()["data"]
        assert len(d1["bars"]) == 10
        assert d1["has_more"] is True
        assert d1["next_before"] == d1["bars"][0]["ts"]  # before 为上一页时间终点（最旧一条，bars 升序返回）
        ts1 = [b["ts"] for b in d1["bars"]]
        assert ts1 == sorted(ts1)  # bars 升序返回

        before = d1["next_before"]
        r2 = client.get(
            f"{P}/market/klines?market=stock&symbol=600000.SH&period=1d&limit=10&before={before}", headers=h
        )
        d2 = r2.json()["data"]
        ts2 = [b["ts"] for b in d2["bars"]]
        # 第二页第一条 < 第一页最后一条（拼接连续不重复）
        assert ts2[0] < ts1[-1]
        assert not (set(ts1) & set(ts2))

    def test_gaps_not_fabricated(self, client, h):
        r = client.get(f"{P}/market/klines?market=stock&symbol=600000.SH&period=1d&limit=500", headers=h)
        d = r.json()["data"]
        all_ts = {b["ts"] for b in d["bars"]}
        for g in GAP_DAYS:
            assert g not in all_ts
        assert g in set(d["gaps"]) or set(GAP_DAYS) <= set(d["gaps"])

    def test_minute_periods_deterministic(self, client, h):
        args = "market=stock&symbol=600000.SH&period=5m&limit=50"
        d1 = client.get(f"{P}/market/klines?{args}", headers=h).json()["data"]
        d2 = client.get(f"{P}/market/klines?{args}", headers=h).json()["data"]
        assert d1["bars"] == d2["bars"]
        assert all(len(b["ts"]) == 12 for b in d1["bars"])

    def test_invalid_period(self, client, h):
        r = client.get(f"{P}/market/klines?market=stock&symbol=600000.SH&period=3m", headers=h)
        assert r.status_code in (400, 503)

    def test_updates_since_only_new(self, client, h):
        d1 = client.get(f"{P}/market/klines?market=stock&symbol=600000.SH&period=1d&limit=10", headers=h).json()["data"]
        last_ts = d1["bars"][5]["ts"]  # 取较旧一条，验证 since 只回新 bar
        up = client.get(
            f"{P}/market/klines/updates?market=stock&symbol=600000.SH&period=1d&since={last_ts}",
            headers=h,
        ).json()["data"]
        assert all(b["ts"] > last_ts for b in up["bars"])
        assert len(up["bars"]) > 0

    def test_updates_etf_asset_type(self, client, h):
        up = client.get(
            f"{P}/market/klines/updates?market=stock&symbol=510300.SH&asset_type=etf&period=1d&since=20250101",
            headers=h,
        )
        assert up.status_code == 200
        assert len(up.json()["data"]["bars"]) > 0


class TestCloseQuoteAndContext:
    def test_close_quote_five_levels(self, client, h):
        r = client.get(f"{P}/market/close-quote?market=stock&symbol=600036.SH", headers=h)
        d = r.json()["data"]
        assert d["depth"] == 5
        assert len(d["bids"]) == 5 and len(d["asks"]) == 5
        assert {"price", "volume", "level"} <= set(d["bids"][0])
        # 买一 < 卖一
        assert d["bids"][0]["price"] < d["asks"][0]["price"]

    def test_futures_close_quote_actual_contract(self, client, h):
        d = client.get(f"{P}/market/close-quote?market=futures&symbol=IF主连", headers=h).json()["data"]
        assert d["actual_symbol"] == "IF2412"

    def test_context_groups(self, client, h):
        r = client.get(f"{P}/market/context?market=stock&symbol=600000.SH", headers=h)
        d = r.json()["data"]
        assert {"data_time", "partial", "groups"} <= set(d)
        assert {"risk", "event", "money", "position"} <= set(d["groups"])
        assert d["partial"] is False
