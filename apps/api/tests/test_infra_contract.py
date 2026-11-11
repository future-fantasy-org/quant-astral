# M1 契约测试：信封/分页/认证/幂等/健康检查/合成行情确定性
from app.core import synthetic_market as sm
from app.core.calendar import is_trading_day
import datetime as dt

PREFIX = "/pandaApi/agent_quant/api"


def test_healthz(client):
    r = client.get("/healthz")
    assert r.status_code == 200
    assert r.json()["data"]["status"] == "ok"


def test_envelope_shape(client, demo_headers):
    r = client.get(f"{PREFIX}/auth/me", headers=demo_headers)
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"code", "message", "data", "request_id", "timestamp"}
    assert body["code"] == 0
    assert isinstance(body["request_id"], str) and len(body["request_id"]) > 10
    assert isinstance(body["timestamp"], int)
    assert body["data"]["username"] == "demo"


def test_auth_required(client):
    r = client.get(f"{PREFIX}/auth/me")
    assert r.status_code == 401
    body = r.json()
    assert body["code"] == 40101
    assert body["request_id"]


def test_bad_token(client):
    r = client.get(f"{PREFIX}/auth/me", headers={"Authorization": "Bearer invalid-token"})
    assert r.status_code == 401 and r.json()["code"] == 40101


def test_login_wrong_password(client):
    r = client.post(f"{PREFIX}/auth/login", json={"username": "demo", "password": "nope"})
    assert r.status_code == 401 and r.json()["code"] == 40101


def test_register_login_flow(client):
    r = client.post(f"{PREFIX}/auth/register", json={"username": "alice", "password": "pw123456"})
    assert r.status_code == 200 and r.json()["code"] == 0
    token = r.json()["data"]["token"]
    r2 = client.get(f"{PREFIX}/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert r2.json()["data"]["username"] == "alice"
    # 重复注册 → 冲突
    r3 = client.post(f"{PREFIX}/auth/register", json={"username": "alice", "password": "x"})
    assert r3.json()["code"] == 40901


def test_pagination_params(client, demo_headers):
    # /healthz 之外的校验测试：limit 上限由 pagination 模块保证
    from app.core.pagination import paginate, parse_page
    assert parse_page(0, 20) == (0, 20)
    assert parse_page(0, 500) == (0, 100)  # 上限 100
    p = paginate(list(range(30)), 10, 20)
    assert p == {"items": list(range(10, 30)), "total": 30, "has_more": False, "next_offset": None}
    p2 = paginate(list(range(30)), 0, 20)
    assert p2["has_more"] is True and p2["next_offset"] == 20


def test_idempotency_same_key_conflict(client, demo_headers):
    from app.core.idempotency import check_idempotency, save_idempotency
    from app.models.db import db
    user = db.one("SELECT id FROM users WHERE username='demo'")
    uid = user["id"]
    body = {"a": 1}
    save_idempotency(uid, "k1", body, "run", "r1")
    hit = check_idempotency(uid, "k1", body)
    assert hit == {"result_type": "run", "result_id": "r1"}
    # 同 key 不同内容 → 40901
    from app.core.errors import ApiError
    try:
        check_idempotency(uid, "k1", {"a": 2})
        assert False, "应当抛出 40901"
    except ApiError as e:
        assert e.code == 40901


def test_calendar():
    assert is_trading_day(dt.date(2025, 1, 15))  # 周三
    assert not is_trading_day(dt.date(2025, 1, 11))  # 周六
    assert not is_trading_day(dt.date(2025, 10, 1))  # 国庆
    assert not is_trading_day(dt.date(2025, 1, 1))


def test_synthetic_deterministic():
    b1 = sm.daily_bars("600519.SH")
    b2 = sm.daily_bars("600519.SH")
    assert b1 == b2
    assert len(b1) > 1000
    bar = b1[0]
    assert {"ts", "o", "h", "l", "c", "v", "a"} <= set(bar)
    # 确定性：重新生成同标的数据一致（缓存外重新计算）
    fresh = sm._gen_daily("600519.SH", 1500.0, 0.30, 0.06)
    assert fresh == b1


def test_instruments_and_pools():
    stocks = sm.search_instruments(market="stock")
    assert len(stocks) == 9
    etfs = sm.search_instruments(market="stock", asset_type="etf")
    assert len(etfs) == 3
    futures = sm.search_instruments(market="futures")
    assert {f["symbol"] for f in futures} == {"RB", "CU", "IF", "AU"}
    rb = sm.INSTRUMENT_MAP["RB"]
    assert rb["contract_multiplier"] == 10
    assert len(sm.STOCK_POOLS["沪深300"]) == 3
    assert len(sm.STOCK_POOLS["全市场"]) == 6


def test_minute_and_klines():
    days = sm.daily_bars("600000.SH")
    d = days[-2]["date"]
    mins = sm.minute_bars("600000.SH", d)
    assert len(mins) == 240
    fmins = sm.minute_bars("RB", d)
    assert len(fmins) == 360
    k = sm.kline_series("600000.SH", "1d")
    assert len(k) == len(days)
    k5 = sm.kline_series("600000.SH", "5m")
    assert len(k5) > 0 and "ts" in k5[0]
