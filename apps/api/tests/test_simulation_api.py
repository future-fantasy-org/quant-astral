"""仿真盘 API 契约测试：创建校验、状态机、撮合一致性、T+1、状态未知、日志/日报/绩效。"""
import io
import os
import tempfile
import zipfile

_TMPDIR = tempfile.mkdtemp(prefix="qa-sim-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.db import get_session, reset_db  # noqa: E402
from app.services import sim_runner  # noqa: E402

P = "/pandaApi/agent_quant/api"
T = "/pandaApi/poc/trade/simulation-accounts"

STOCK_CODE = (
    "def run(ctx):\n"
    "    if ctx.index == 0:\n"
    "        ctx.buy(ctx.symbols[0], 200)\n"
    "    if ctx.index == 12:\n"
    "        ctx.sell(ctx.symbols[0], 200)\n"
)

FUT_CODE = (
    "def run(ctx):\n"
    "    s = ctx.symbols[0]\n"
    "    if ctx.index == 0:\n"
    "        ctx.buy(s, 2)\n"
    "    if ctx.index == 6:\n"
    "        ctx.sell(s, 2)\n"
)

BAD_CODE = "x = 1\n"  # 无 run/select → 启动失败


def _client_fixture():
    from app.main import create_app

    db_file = os.environ["QUANT_ASTRAL_DB"]
    if os.path.exists(db_file):
        os.remove(db_file)
    reset_db()
    sim_runner.reset_registry()
    sim_runner.execution_mode = "inline"
    sim_runner.fault_mode = False
    with TestClient(create_app()) as c:
        yield c
    sim_runner.execution_mode = "thread"


import pytest  # noqa: E402


@pytest.fixture()
def client():
    yield from _client_fixture()


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


@pytest.fixture()
def u2():
    return {"Authorization": f"Bearer {issue_token(2)}"}


def create_strategy(client, headers, market="stock", reference_market=None, code=STOCK_CODE):
    r = client.post(
        f"{P}/strategy",
        json={"name": "测试策略", "market": market, "reference_market": reference_market or market,
              "code": code},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


def create_version(client, headers, asset_id):
    r = client.post(f"{P}/strategy/{asset_id}/versions", json={}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


def create_account(client, headers, strategy_id, version_id, init_cash=1_000_000, name=""):
    return client.post(
        f"{P}/simulation-accounts",
        json={"strategy_id": strategy_id, "version_id": version_id,
              "name": name, "init_cash": init_cash},
        headers=headers,
    )


# ---------------------------------------------------------------------------
# 创建校验
# ---------------------------------------------------------------------------


def test_versioned_page_excludes_etf_and_requires_version(client, u1):
    sid_stock = create_strategy(client, u1, "stock")
    create_strategy(client, u1, "stock", reference_market="etf", code=STOCK_CODE)
    sid_no_version = create_strategy(client, u1, "futures")
    create_version(client, u1, sid_stock)
    r = client.get(f"{P}/strategy/versioned-page", headers=u1)
    assert r.status_code == 200
    data = r.json()["data"]
    ids = [it["id"] for it in data["items"]]
    assert sid_stock in ids
    assert sid_no_version not in ids  # 无已保存版本的策略不可选
    assert all(it.get("reference_market") != "etf" for it in data["items"])  # ETF 排除
    item = next(it for it in data["items"] if it["id"] == sid_stock)
    assert item["versions"] and item["versions"][0]["id"]


def test_create_validations(client, u1, u2):
    sid = create_strategy(client, u1, "stock")
    vid = create_version(client, u1, sid)
    # 无版本策略拒绝
    sid_nv = create_strategy(client, u1, "stock")
    r = create_account(client, u1, sid_nv, 9999)
    assert r.status_code == 404
    # ETF 策略拒绝
    sid_etf = create_strategy(client, u1, "stock", reference_market="etf")
    vid_etf = create_version(client, u1, sid_etf)
    r = create_account(client, u1, sid_etf, vid_etf)
    assert r.status_code == 400
    # init_cash<=0 拒绝
    r = create_account(client, u1, sid, vid, init_cash=0)
    assert r.status_code == 400
    # 版本不属于策略拒绝
    other_sid = create_strategy(client, u1, "stock")
    r = create_account(client, u1, other_sid, vid)
    assert r.status_code == 404
    # 跨用户 404
    r = create_account(client, u2, sid, vid)
    assert r.status_code == 404
    # 正常创建：stopped，名称空白可省略
    r = create_account(client, u1, sid, vid, name="   ")
    assert r.status_code == 200, r.text
    acct = r.json()["data"]
    assert acct["status"] == "stopped"
    assert acct["market"] == "stock"
    # 列表
    r = client.get(f"{P}/simulation-accounts", headers=u1)
    page = r.json()["data"]
    assert page["total"] == 1
    it = page["items"][0]
    assert it["strategy_name"] == "测试策略" and it["version_number"] >= 1


# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------


def make_account(client, headers, market="stock", code=STOCK_CODE):
    sid = create_strategy(client, headers, market=market, code=code)
    vid = create_version(client, headers, sid)
    r = create_account(client, headers, sid, vid)
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


def test_start_running_stop_preserves_positions(client, u1):
    acct = make_account(client, u1)
    r = client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    assert r.status_code == 200, r.text
    assert r.json()["data"]["status"] == "running"
    # 持仓与委托已产生（inline 推进了若干 bar）
    pos = client.get(f"{T}/{acct}/positions", headers=u1).json()["data"]["items"]
    assert any(p["volume"] > 0 for p in pos)
    trades = client.get(f"{T}/{acct}/trades", headers=u1).json()["data"]["items"]
    assert len(trades) >= 2
    # 重复 start 幂等返回现有状态，不建第二个运行器
    r2 = client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    assert r2.status_code == 200
    assert r2.json()["data"]["status"] == "running"
    n_runners_before = len(sim_runner.list_runners())
    client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    assert len(sim_runner.list_runners()) == n_runners_before == 1
    # 停止：持仓保留，无新委托
    pos_before = client.get(f"{T}/{acct}/positions", headers=u1).json()["data"]["items"]
    orders_before = client.get(f"{T}/{acct}/orders", headers=u1).json()["data"]["total"]
    r = client.post(f"{P}/simulation-accounts/{acct}/stop", headers=u1)
    assert r.status_code == 200
    assert r.json()["data"]["status"] == "stopped"
    pos_after = client.get(f"{T}/{acct}/positions", headers=u1).json()["data"]["items"]
    assert [(p["symbol"], p["volume"]) for p in pos_after] == [
        (p["symbol"], p["volume"]) for p in pos_before
    ]
    orders_after = client.get(f"{T}/{acct}/orders", headers=u1).json()["data"]["total"]
    assert orders_after >= orders_before
    # 停止时未成交委托已撤销，无遗留 pending
    pend = client.get(f"{T}/{acct}/orders?status=pending", headers=u1).json()["data"]["items"]
    assert pend == []


def test_illegal_transitions_conflict(client, u1, u2):
    acct = make_account(client, u1)
    # stopped 上 stop：幂等安全
    r = client.post(f"{P}/simulation-accounts/{acct}/stop", headers=u1)
    assert r.status_code == 200
    # stopped 上 restart = 受控 start
    r = client.post(f"{P}/simulation-accounts/{acct}/restart", headers=u1)
    assert r.status_code == 200
    assert r.json()["data"]["status"] == "running"
    # running 中 PATCH version → conflict（版本切换须 stopped）
    sid = client.get(f"{P}/simulation-accounts/{acct}", headers=u1).json()["data"]["strategy_id"]
    vid2 = create_version(client, u1, sid)
    r = client.patch(f"{P}/simulation-accounts/{acct}", json={"version_id": vid2}, headers=u1)
    assert r.status_code == 409
    # stopped 后 PATCH 成功且记录审计
    client.post(f"{P}/simulation-accounts/{acct}/stop", headers=u1)
    r = client.patch(f"{P}/simulation-accounts/{acct}", json={"version_id": vid2}, headers=u1)
    assert r.status_code == 200, r.text
    detail = client.get(f"{P}/simulation-accounts/{acct}", headers=u1).json()["data"]
    assert detail["version_id"] == vid2
    assert any(a.get("action") == "version_switch" for a in detail["audit"])
    assert detail["audit"][-1]["old_version_id"] and detail["audit"][-1]["new_version_id"] == vid2
    # 跨用户访问 404
    assert client.get(f"{P}/simulation-accounts/{acct}", headers=u2).status_code == 404


def test_start_failure_to_failed_then_retry(client, u1):
    acct = make_account(client, u1, code=BAD_CODE)
    r = client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    assert r.status_code == 200
    assert r.json()["data"]["status"] == "failed"
    assert r.json()["data"].get("error")
    # failed → starting 允许重试（仍然失败）
    r = client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    assert r.json()["data"]["status"] == "failed"


# ---------------------------------------------------------------------------
# 撮合一致性
# ---------------------------------------------------------------------------


def test_fills_consistency_and_no_duplicate(client, u1):
    acct = make_account(client, u1)
    client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    orders = client.get(f"{T}/{acct}/orders", headers=u1).json()["data"]["items"]
    buy_orders = [o for o in orders if o["direction"] == "buy"]
    assert buy_orders, "应有买入委托"
    o = buy_orders[0]
    assert o["filledQuantity"] == o["quantity"] == 200
    trades = client.get(f"{T}/{acct}/trades", headers=u1).json()["data"]["items"]
    ot = [t for t in trades if t["orderId"] == o["orderId"]]
    assert len(ot) >= 2, "一笔订单应有多笔成交"
    # 防重复成交：成交数量之和 == 已成交量
    assert sum(t["quantity"] for t in ot) == o["filledQuantity"]
    # 同快照口径核对
    funds = client.get(f"{T}/{acct}/funds", headers=u1).json()["data"]
    pos = client.get(f"{T}/{acct}/positions", headers=u1).json()["data"]["items"]
    buy_trades = [t for t in trades if t["direction"] == "buy"]
    sell_trades = [t for t in trades if t["direction"] == "sell"]
    mv = sum(p["volume"] * p["lastPrice"] for p in pos)
    assert abs(funds["marketValue"] - mv) < 0.05
    assert abs(funds["totalCommission"] - sum(t["fee"] for t in trades)) < 0.05
    equity = funds["equity"]
    # equity = init_cash + 毛盈亏 - 手续费；股票可用资金 = equity - 市值
    assert abs(funds["availableFunds"] - (equity - mv)) < 0.05
    realized = sum(t.get("closePnl", 0.0) for t in sell_trades)
    unrealized = sum(p["floatPnl"] for p in pos)
    # equity = init_cash + 已实现 + 浮动盈亏 - 手续费
    assert abs(equity - (1_000_000 + realized + unrealized - funds["totalCommission"])) < 0.05


# ---------------------------------------------------------------------------
# 股票 T+1
# ---------------------------------------------------------------------------


def test_stock_t1_sellable(client, u1):
    acct = make_account(client, u1)
    client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    pos = client.get(f"{T}/{acct}/positions", headers=u1).json()["data"]["items"]
    p = next(p for p in pos if p["volume"] > 0)
    assert p["sellable"] == p["ydPosition"]  # 可卖=昨仓
    funds = client.get(f"{T}/{acct}/funds", headers=u1).json()["data"]
    assert abs(funds["t1SellableMarketValue"] - p["ydPosition"] * p["lastPrice"]) < 1e-6


# ---------------------------------------------------------------------------
# 期货
# ---------------------------------------------------------------------------


def test_futures_funds_and_positions(client, u1):
    acct = make_account(client, u1, market="futures", code=FUT_CODE)
    client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    funds = client.get(f"{T}/{acct}/funds", headers=u1).json()["data"]
    for k in ("margin", "marginRatio", "contractLeverage", "longMarketValue",
              "shortMarketValue", "netExposureRatio", "holdingPnl"):
        assert k in funds, k
    pos = client.get(f"{T}/{acct}/positions", headers=u1).json()["data"]["items"]
    p = next(p for p in pos if p["volume"] > 0)
    assert p["direction"] in ("long", "short")
    assert "closeable" in p and p["closeable"] == p["volume"]
    trades = client.get(f"{T}/{acct}/trades", headers=u1).json()["data"]["items"]
    closes = [t for t in trades if t.get("offset") == "close"]
    assert closes and all("closePnl" in t for t in closes)
    # 保证金一致性：margin == sum(volume*lastPrice*multiplier*margin_rate)
    m = sum(p["volume"] * p["lastPrice"] * p["multiplier"] * p["marginRate"] for p in pos)
    assert abs(funds["margin"] - m) < 1e-6


# ---------------------------------------------------------------------------
# 状态未知 / 日志 / 日报 / 绩效 / 源码
# ---------------------------------------------------------------------------


def test_trade_side_unknown_when_runner_unavailable(client, u1):
    acct = make_account(client, u1)
    client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    assert client.get(f"{T}/{acct}/", headers=u1).json()["data"]["status"] == "running"
    sim_runner.fault_mode = True
    try:
        d = client.get(f"{T}/{acct}/", headers=u1).json()["data"]
        assert d["status"] == "unknown"
        assert d.get("errorMessage")
        # 绑定记录仍显示 running：不用绑定推测交易侧
        binding = client.get(f"{P}/simulation-accounts/{acct}", headers=u1).json()["data"]
        assert binding["status"] == "running"
    finally:
        sim_runner.fault_mode = False


def test_logs_filter_and_download_range_only(client, u1):
    acct = make_account(client, u1)
    client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    session = get_session()
    from app.models import SimLogModel

    session.add(SimLogModel(account_id=acct, user_id=1, level="warn", text="风险提示日志"))
    session.commit()
    session.close()
    # 界面筛选：level=warn 只含 warn
    r = client.get(f"{T}/{acct}/logs?level=warn", headers=u1).json()["data"]
    assert r["items"] and all(it["level"] == "warn" for it in r["items"])
    # 下载按时间范围，不含界面筛选（无 level 参数 → 全量）
    r = client.get(f"{T}/{acct}/logs/download", headers=u1)
    assert r.status_code == 200
    body = r.text
    assert "风险提示日志" in body and "成交" in body or "启动" in body


def test_daily_report_empty_hint(client, u1):
    acct = make_account(client, u1)  # 不启动 → 无结算记录
    r = client.get(f"{T}/{acct}/daily-report.xlsx", headers=u1)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        sheet = z.read("xl/worksheets/sheet1.xml").decode("utf-8")
        shared = z.read("xl/sharedStrings.xml").decode("utf-8")
    assert "交易日" in shared and "净值" in shared
    assert "暂无日报记录" in shared
    assert "<row" in sheet


def test_performance_range_switch_keeps_inception_scalars(client, u1):
    acct = make_account(client, u1)
    client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    base = client.get(f"{T}/{acct}/performance?range=inception", headers=u1).json()["data"]
    today = client.get(f"{T}/{acct}/performance?range=today", headers=u1).json()["data"]
    month = client.get(f"{T}/{acct}/performance?range=month", headers=u1).json()["data"]
    # 长期指标固定 inception 口径：区间切换不影响标量
    for k in ("sharpe", "sortino", "calmar", "annualReturn", "maxDrawdownRate"):
        assert base[k] == today[k] == month[k]
    # 样本不足原因
    assert isinstance(base["insufficiency"], list)
    assert "monthly" in base and "attribution" in base
    assert "curve" in today


def test_source_code_returns_version_snapshot(client, u1):
    acct = make_account(client, u1)
    r = client.get(f"{T}/{acct}/source-code", headers=u1)
    assert r.status_code == 200
    assert STOCK_CODE in r.json()["data"]["code"]


# ---------------------------------------------------------------------------
# 跨策略版本切换
# ---------------------------------------------------------------------------


def test_cross_strategy_version_switch(client, u1, u2):
    sid1 = create_strategy(client, u1, "stock")
    vid1 = create_version(client, u1, sid1)
    sid2 = create_strategy(client, u1, "stock", code=STOCK_CODE + "    pass\n")
    vid2 = create_version(client, u1, sid2)
    r = create_account(client, u1, sid1, vid1)
    assert r.status_code == 200, r.text
    acct = r.json()["data"]["id"]

    # 期货策略（市场能力不兼容）拒绝
    sid_fut = create_strategy(client, u1, "futures")
    vid_fut = create_version(client, u1, sid_fut)
    r = client.patch(f"{P}/simulation-accounts/{acct}", json={"version_id": vid_fut}, headers=u1)
    assert r.status_code == 400
    # ETF 策略拒绝
    sid_etf = create_strategy(client, u1, "stock", reference_market="etf")
    vid_etf = create_version(client, u1, sid_etf)
    r = client.patch(f"{P}/simulation-accounts/{acct}", json={"version_id": vid_etf}, headers=u1)
    assert r.status_code == 400
    # running 拒绝
    client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    r = client.patch(f"{P}/simulation-accounts/{acct}", json={"version_id": vid2}, headers=u1)
    assert r.status_code == 409
    client.post(f"{P}/simulation-accounts/{acct}/stop", headers=u1)

    # 跨策略切换成功：账户 strategy/market 更新，审计含新旧策略与版本及归属校验
    r = client.patch(f"{P}/simulation-accounts/{acct}", json={"version_id": vid2}, headers=u1)
    assert r.status_code == 200, r.text
    detail = client.get(f"{P}/simulation-accounts/{acct}", headers=u1).json()["data"]
    assert detail["strategy_id"] == sid2 and detail["version_id"] == vid2
    assert detail["market"] == "stock"
    entry = detail["audit"][-1]
    assert entry["action"] == "version_switch"
    assert entry["old_strategy_id"] == sid1 and entry["old_version_id"] == vid1
    assert entry["new_strategy_id"] == sid2 and entry["new_version_id"] == vid2
    assert entry.get("at")
    # 全局审计账同样记录
    from app.core.audit import query_audit

    session = get_session()
    try:
        logs = query_audit(session, 1, "simulation", limit=50)
        assert any(
            l.detail.get("old_strategy_id") == sid1 and l.detail.get("new_strategy_id") == sid2
            for l in logs
        )
    finally:
        session.close()

    # 切换到他人策略下的版本：404（归属校验）
    sid_other = create_strategy(client, u2, "stock")
    vid_other = create_version(client, u2, sid_other)
    r = client.patch(f"{P}/simulation-accounts/{acct}", json={"version_id": vid_other}, headers=u1)
    assert r.status_code == 404
    # 切换后 start 使用新策略版本
    r = client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    assert r.status_code == 200
    assert r.json()["data"]["status"] == "running"
