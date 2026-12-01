"""market service tests (contract + fallback). Run from apps/api:

    pytest services/market/test_market.py

Real-network akshare cases are marked @pytest.mark.akshare and skipped unless
--run-akshare is passed.
"""
from __future__ import annotations

import os
import pathlib
import sys

# isolate the market cache DB before importing the service (config reads env at import)
_HERE = pathlib.Path(__file__).resolve().parent
os.environ["QA_MARKET_DB"] = "test-market-cache.sqlite3"

sys.path.insert(0, str(_HERE.parent.parent))  # apps/api on path

import pytest
from fastapi.testclient import TestClient

from qalib import config
from services.market import akshare_adapter as adapter
from services.market import main as svc

client = TestClient(svc.app)

INT_HEADERS = {"x-internal-token": config.INTERNAL_TOKEN}
USER_HEADERS = {"x-internal-token": config.INTERNAL_TOKEN, "x-user-id": "u-test", "x-username": "tester"}


@pytest.fixture(autouse=True)
def _clean_cache():
    svc.cache.db.conn().execute("DELETE FROM daily_cache")
    svc.cache.db.conn().execute("DELETE FROM meta")
    svc.cache.db.conn().commit()
    yield


def _del_db():
    for p in _HERE.parent.parent.glob("test-market-cache.sqlite3*"):
        p.unlink(missing_ok=True)


def pytest_sessionfinish(session, exitstatus):
    _del_db()


# ---------------- synthetic mode ----------------

def test_daily_range_synthetic_mode(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.post("/int/daily-range", headers=INT_HEADERS, json={
        "symbols": ["600519.SH", "RB"], "start": "2024-01-01", "end": "2024-06-30",
        "warmup_days": 10})
    assert r.status_code == 200
    body = r.json()
    assert body["code"] == 0
    data = body["data"]
    assert data["data_source"] == "synthetic"
    assert data["data_version"] == "SYNTHETIC-v2"
    # warmup: series starts before 2024-01-01
    bars = data["data"]["600519.SH"]
    assert bars and bars[0]["ts"] < "2024-01-01" and bars[-1]["ts"] <= "2024-06-30"
    assert all(set(b) >= {"ts", "o", "h", "l", "c", "v", "a"} for b in bars)
    assert data["benchmark"] and data["benchmark"][0]["ts"] < "2024-01-01"
    assert data["per_symbol_source"]["600519.SH"] == "synthetic"
    assert data["names"]["RB"] == "螺纹钢主连"


def test_daily_range_auth_required():
    r = client.post("/int/daily-range", json={"symbols": ["RB"], "start": "2024-01-01",
                                              "end": "2024-03-01"})
    assert r.status_code == 401


# ---------------- auto fallback (no network) ----------------

def _kill_akshare(monkeypatch):
    def boom(*a, **kw):
        raise TimeoutError("simulated akshare timeout")
    for fn in ("stock_daily", "etf_daily", "index_daily", "futures_daily",
               "stock_list", "trade_dates"):
        monkeypatch.setattr(adapter, fn, boom)
    monkeypatch.setattr(adapter, "_call", boom)


def test_auto_falls_back_to_synthetic_no_500(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "auto")
    _kill_akshare(monkeypatch)
    r = client.post("/int/daily-range", headers=INT_HEADERS, json={
        "symbols": ["600519.SH", "510300.SH", "AU"], "start": "2024-01-01",
        "end": "2024-12-31", "warmup_days": 5})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["data_source"] == "synthetic"
    for sym in ("600519.SH", "510300.SH", "AU"):
        assert data["data"][sym], sym
        assert data["per_symbol_source"][sym] == "synthetic"
    assert data["benchmark"]


def test_snapshot_falls_back_to_synthetic(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "auto")
    _kill_akshare(monkeypatch)
    r = client.get(f"{config.API_PREFIX}/market/snapshot", headers=USER_HEADERS,
                   params={"market": "stock", "symbol": "600519.SH"})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["symbol"] == "600519.SH"
    assert data["data_source"] == "synthetic"
    for k in ("last", "change", "change_pct", "open", "high", "low", "prev_close",
              "volume", "amount", "ts", "market_status"):
        assert k in data


def test_snapshot_auth_required(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.get(f"{config.API_PREFIX}/market/snapshot",
                   params={"market": "stock", "symbol": "600519.SH"})
    assert r.status_code == 401


# ---------------- klines contract ----------------

@pytest.mark.parametrize("period,expect_src", [
    ("1d", None), ("1w", None), ("1M", None),
    ("1m", "synthetic"), ("5m", "synthetic"), ("15m", "synthetic"), ("60m", "synthetic"),
])
def test_klines_periods_and_envelope(monkeypatch, period, expect_src):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.get(f"{config.API_PREFIX}/market/klines", headers=USER_HEADERS,
                   params={"market": "stock", "symbol": "600519.SH", "period": period,
                           "limit": 50})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["period"] == period
    assert 0 < len(data["bars"]) <= 50
    assert set(data["bars"][0]) >= {"ts", "o", "h", "l", "c", "v", "a"}
    assert "has_more" in data and "next_before" in data
    assert data["data_source"] == "synthetic"


def test_klines_pagination_before(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r1 = client.get(f"{config.API_PREFIX}/market/klines", headers=USER_HEADERS,
                    params={"symbol": "600519.SH", "period": "1d", "limit": 30})
    bars1 = r1.json()["data"]["bars"]
    assert len(bars1) == 30
    before = bars1[0]["ts"]
    r2 = client.get(f"{config.API_PREFIX}/market/klines", headers=USER_HEADERS,
                    params={"symbol": "600519.SH", "period": "1d", "limit": 30,
                            "before": before})
    bars2 = r2.json()["data"]["bars"]
    assert bars2 and all(b["ts"] < before for b in bars2)
    # contiguous pages
    assert bars2[-1]["ts"] < before


def test_klines_updates_since(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.get(f"{config.API_PREFIX}/market/klines/updates", headers=USER_HEADERS,
                   params={"symbol": "600519.SH", "period": "1d",
                           "since": "2024-05-01", "limit": 20})
    data = r.json()["data"]
    assert data["bars"] and all(b["ts"] > "2024-05-01" for b in data["bars"])


def test_klines_bad_period(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.get(f"{config.API_PREFIX}/market/klines", headers=USER_HEADERS,
                   params={"symbol": "600519.SH", "period": "2h"})
    assert r.json()["code"] == 40001


def test_klines_unknown_symbol_42001_or_40401(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.get(f"{config.API_PREFIX}/market/klines", headers=USER_HEADERS,
                   params={"symbol": "999999.SH", "period": "1d"})
    assert r.json()["code"] in (40401, 42001)


# ---------------- instruments ----------------

def test_instruments_pagination_and_search(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.get(f"{config.API_PREFIX}/market/instruments", headers=USER_HEADERS,
                   params={"offset": 0, "limit": 5})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["total"] == 14
    assert len(data["items"]) == 5 and data["has_more"] and data["next_offset"] == 5
    r2 = client.get(f"{config.API_PREFIX}/market/instruments", headers=USER_HEADERS,
                    params={"q": "茅台"})
    items = r2.json()["data"]["items"]
    assert len(items) == 1 and items[0]["symbol"] == "600519.SH"
    r3 = client.get(f"{config.API_PREFIX}/market/instruments", headers=USER_HEADERS,
                    params={"market": "futures"})
    assert r3.json()["data"]["total"] == 4
    assert all(i.get("contract_multiplier") for i in r3.json()["data"]["items"])


def test_instruments_akshare_list_merges(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "auto")
    monkeypatch.setattr(adapter, "stock_list",
                        lambda: [{"code": "300750", "name": "宁德时代"}])
    r = client.get(f"{config.API_PREFIX}/market/instruments", headers=USER_HEADERS,
                   params={"limit": 100})
    data = r.json()["data"]
    syms = {i["symbol"] for i in data["items"]}
    assert "300750.SZ" in syms and "510300.SH" in syms and "RB" in syms
    assert data["total"] == 15


# ---------------- intraday / close-quote / context ----------------

def test_intraday_close_quote_context(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.get(f"{config.API_PREFIX}/market/intraday", headers=USER_HEADERS,
                   params={"symbol": "600519.SH"})
    data = r.json()["data"]
    assert data["trading_day"] and data["bars"] and data["prev_close"]
    assert len(data["bars"]) == 240  # 9:30-11:30 + 13:00-15:00
    assert data["data_source"] == "synthetic"

    r2 = client.get(f"{config.API_PREFIX}/market/close-quote", headers=USER_HEADERS,
                    params={"symbol": "600519.SH"})
    q = r2.json()["data"]
    assert len(q["bids"]) == 5 and len(q["asks"]) == 5
    assert q["data_source"] == "synthetic"

    r3 = client.get(f"{config.API_PREFIX}/market/context", headers=USER_HEADERS,
                    params={"symbol": "600519.SH"})
    c = r3.json()["data"]
    assert {g["topic"] for g in c["groups"]} >= {"risk", "events", "flows", "positions"}


# ---------------- trading days / last-daily ----------------

def test_int_trading_days_and_last_daily(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "synthetic")
    r = client.get("/int/trading-days", headers=INT_HEADERS,
                   params={"start": "2024-01-01", "end": "2024-01-31"})
    days = r.json()["data"]
    assert days and days[0] >= "2024-01-01" and days[-1] <= "2024-01-31"
    assert "2024-01-06" not in days and "2024-01-07" not in days  # weekend
    assert "2024-01-01" not in days  # holiday

    r2 = client.get("/int/last-daily", headers=INT_HEADERS, params={"symbol": "RB"})
    data = r2.json()["data"]
    assert data["bar"]["ts"] and data["data_source"] == "synthetic"


def test_healthz():
    r = client.get("/healthz")
    assert r.status_code == 200 and r.json()["service"] == "market"


# ---------------- P0: EM circuit breaker ----------------

class _NoThrottle:
    def wait(self):
        pass

    def penalize(self, seconds):
        pass


def test_em_breaker_opens_and_skips_em(monkeypatch):
    calls = {"n": 0}

    def fake_run(fn, kwargs, timeout):
        calls["n"] += 1
        raise RuntimeError("东方财富 push2 行情服务器断开了连接，通常是短时间内请求过多，限流")

    monkeypatch.setattr(adapter, "_run_with_timeout", fake_run)
    monkeypatch.setattr(adapter, "throttle", _NoThrottle())
    br = adapter.EmBreaker(threshold=3, ban_seconds=60)
    monkeypatch.setattr(adapter, "breaker", br)

    for _ in range(3):
        assert adapter._call("stock_zh_a_hist_em", symbol="600519") is None
    assert calls["n"] == 3
    assert br.state()["banned"] is True

    # banned: em calls must not reach the network at all
    for _ in range(5):
        assert adapter._call("stock_zh_a_hist_em", symbol="600519") is None
        assert adapter._call("index_zh_daily_em", symbol="sh000001") is None
    assert calls["n"] == 3  # no new attempts


def test_em_breaker_probe_recovery(monkeypatch):
    calls = {"n": 0}

    def fake_run(fn, kwargs, timeout):
        calls["n"] += 1
        if calls["n"] <= 2:
            raise RuntimeError("push2 限流")
        return None  # probe succeeds afterwards

    monkeypatch.setattr(adapter, "_run_with_timeout", fake_run)
    monkeypatch.setattr(adapter, "throttle", _NoThrottle())
    br = adapter.EmBreaker(threshold=2, ban_seconds=0.05)
    monkeypatch.setattr(adapter, "breaker", br)

    assert adapter._call("stock_zh_a_hist_em", symbol="x") is None
    assert adapter._call("stock_zh_a_hist_em", symbol="x") is None
    assert br.state()["banned"] is True
    import time as _t
    _t.sleep(0.1)  # window expires
    assert adapter._call("stock_zh_a_hist_em", symbol="x") is None  # probe allowed
    assert br.state()["banned"] is False
    assert br.state()["consecutive_rate_limits"] == 0


def test_breaker_ignores_non_ratelimit_errors(monkeypatch):
    def fake_run(fn, kwargs, timeout):
        raise RuntimeError("connection refused")

    monkeypatch.setattr(adapter, "_run_with_timeout", fake_run)
    monkeypatch.setattr(adapter, "throttle", _NoThrottle())
    br = adapter.EmBreaker(threshold=2, ban_seconds=60)
    monkeypatch.setattr(adapter, "breaker", br)
    for _ in range(6):
        adapter._call("stock_zh_a_hist_em", symbol="x")
    assert br.state()["banned"] is False  # never opens on ordinary failures


# ---------------- P1: sina fallback ----------------

@pytest.fixture()
def _pd():
    import pandas as pd
    return pd


def test_stock_daily_sina_fallback(monkeypatch, _pd):
    calls = []

    def fake_call(name, timeout=None, **kw):
        calls.append(name)
        if name == "stock_zh_a_hist_em":
            return None  # EM dead / breaker open
        if name == "stock_zh_a_hist_sina":
            return _pd.DataFrame({
                "day": ["2024-01-02", "2024-01-03", "2024-01-04"],
                "open": [10.0, 10.5, 10.8], "high": [10.6, 10.9, 11.0],
                "low": [9.9, 10.3, 10.7], "close": [10.5, 10.8, 10.9],
                "volume": [1_000_000, 1_100_000, 900_000],
            })
        return None

    monkeypatch.setattr(adapter, "_call", fake_call)
    from datetime import date
    bars = adapter.stock_daily("600519.SH", date(2024, 1, 1), date(2024, 1, 31))
    assert bars and len(bars) == 3
    assert bars[0]["ts"] == "2024-01-02"
    assert bars[0]["v"] == 1_000_000  # sina volume already in shares: no x100
    assert "stock_zh_a_hist_sina" in calls


def test_sina_fallback_marks_akshare_in_daily_range(monkeypatch, _pd):
    monkeypatch.setattr(config, "DATA_SOURCE", "auto")

    def fake_call(name, timeout=None, **kw):
        if name == "stock_zh_a_hist_sina":
            return _pd.DataFrame({
                "day": ["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05"],
                "open": [10, 10, 10, 10], "high": [11, 11, 11, 11],
                "low": [9, 9, 9, 9], "close": [10, 10, 10, 10],
                "volume": [1000, 1000, 1000, 1000],
            })
        return None  # all em endpoints dead

    monkeypatch.setattr(adapter, "_call", fake_call)
    r = client.post("/int/daily-range", headers=INT_HEADERS, json={
        "symbols": ["600519.SH"], "start": "2024-01-01", "end": "2024-01-31"})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["per_symbol_source"]["600519.SH"] == "akshare"  # sina is real data too
    assert data["data_source"] == "akshare"
    assert len(data["data"]["600519.SH"]) == 4


def test_index_and_etf_sina_fallback_called(monkeypatch, _pd):
    calls = []

    def fake_call(name, timeout=None, **kw):
        calls.append(name)
        if name in ("index_zh_daily_sina", "fund_etf_hist_sina"):
            return _pd.DataFrame({
                "date": ["2024-01-02"], "open": [4.0], "high": [4.1],
                "low": [3.9], "close": [4.0], "volume": [50000],
            })
        return None

    monkeypatch.setattr(adapter, "_call", fake_call)
    from datetime import date
    assert adapter.index_daily("sh000001", date(2024, 1, 1), date(2024, 1, 31))
    assert adapter.etf_daily("510300.SH", date(2024, 1, 1), date(2024, 1, 31))
    assert "index_zh_daily_sina" in calls and "fund_etf_hist_sina" in calls


# ---------------- P2: minute real data fallback ----------------

def test_minute_real_em_then_sina(monkeypatch, _pd):
    monkeypatch.setenv("QA_AKSHARE_PREFER_SINA", "0")
    calls = []

    def fake_call(name, timeout=None, **kw):
        calls.append(name)
        if name == "stock_zh_a_hist_min_em":
            return None
        if name == "stock_zh_a_hist_min_sina":
            return _pd.DataFrame({
                "day": ["2024-01-02 09:35:00", "2024-01-02 09:40:00"],
                "open": [10, 10], "high": [10.2, 10.2], "low": [9.9, 9.9],
                "close": [10.1, 10.1], "volume": [1000, 1200],
            })
        return None

    monkeypatch.setattr(adapter, "_call", fake_call)
    bars = adapter.minute_bars("600519.SH", "5")
    assert bars and bars[0]["ts"] == "2024-01-02T09:35:00"
    assert calls == ["stock_zh_a_hist_min_em", "stock_zh_a_hist_min_sina"]


def test_klines_minute_falls_back_to_synthetic(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "auto")
    _kill_akshare(monkeypatch)
    r = client.get(f"{config.API_PREFIX}/market/klines", headers=USER_HEADERS,
                   params={"symbol": "600519.SH", "period": "5m", "limit": 10})
    data = r.json()["data"]
    assert data["bars"] and data["data_source"] == "synthetic"


def test_intraday_falls_back_to_synthetic(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "auto")
    _kill_akshare(monkeypatch)
    r = client.get(f"{config.API_PREFIX}/market/intraday", headers=USER_HEADERS,
                   params={"symbol": "600519.SH"})
    data = r.json()["data"]
    assert len(data["bars"]) == 240 and data["data_source"] == "synthetic"


# ---------------- P3: universe ----------------

def test_universe_csindex(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "auto")
    monkeypatch.setattr(adapter, "hs300_constituents",
                        lambda: [{"code": "600519", "name": "贵州茅台"},
                                 {"code": "000858", "name": "五粮液"},
                                 {"code": "300750", "name": "宁德时代"}])
    r = client.get("/int/universe", headers=INT_HEADERS, params={"pool": "hs300", "limit": 2})
    data = r.json()["data"]
    assert data["fallback"] is False and data["data_source"] == "akshare"
    assert data["items"] == [{"symbol": "600519.SH", "name": "贵州茅台"},
                             {"symbol": "000858.SZ", "name": "五粮液"}]


def test_universe_fallback_builtin(monkeypatch):
    monkeypatch.setattr(config, "DATA_SOURCE", "auto")
    monkeypatch.setattr(adapter, "hs300_constituents", lambda: None)
    r = client.get("/int/universe", headers=INT_HEADERS, params={"pool": "hs300", "limit": 50})
    data = r.json()["data"]
    assert data["fallback"] is True and data["items"]
    assert all(i["symbol"].endswith((".SH", ".SZ")) for i in data["items"])


def test_universe_bad_pool(monkeypatch):
    r = client.get("/int/universe", headers=INT_HEADERS, params={"pool": "zz500"})
    assert r.json()["code"] == 40001


def test_healthz_em_breaker_state():
    r = client.get("/healthz")
    assert "em_breaker" in r.json()


@pytest.mark.akshare
def test_real_akshare_stock_daily():
    from datetime import date
    bars = adapter.stock_daily("600519", date(2024, 1, 1), date(2024, 3, 31))
    assert bars, "akshare returned no bars"
    assert bars[0]["ts"] >= "2024-01-01"
    assert bars[-1]["c"] > 100  # 茅台价格量级


@pytest.mark.akshare
def test_real_daily_range_mix():
    svc.cache.db.conn().execute("DELETE FROM daily_cache WHERE symbol = '600519.SH'")
    svc.cache.db.conn().commit()
    r = client.post("/int/daily-range", headers=INT_HEADERS, json={
        "symbols": ["600519.SH"], "start": "2024-01-01", "end": "2024-06-30"})
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["data"]["600519.SH"]
    assert data["data_source"] in ("akshare", "synthetic")
