"""因子转策略 API 契约测试：股票/期货配置、校验失败、跨用户 404、幂等重放。"""
import os
import tempfile

import pytest

_TMPDIR = tempfile.mkdtemp(prefix="qa-tostrat-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.core.idempotency import reset_store  # noqa: E402
from app.db import get_session, reset_db  # noqa: E402
from app.models import ConversationArtifactModel, RunModel  # noqa: E402

P = "/pandaApi/agent_quant/api"

FACTOR_CODE = "rank(delta(close, 5))"
FACTOR_PY_CODE = (
    "from app.engine.factor_base import Factor\n"
    "class M(Factor):\n"
    "    def compute(self, bars):\n"
    "        return {s: b[-1]['close'] for s, b in bars.items()}\n"
)


@pytest.fixture()
def client():
    from app.main import create_app

    db_file = os.environ["QUANT_ASTRAL_DB"]
    if os.path.exists(db_file):
        os.remove(db_file)
    reset_db()
    reset_store()
    with TestClient(create_app()) as c:
        yield c


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


@pytest.fixture()
def u2():
    return {"Authorization": f"Bearer {issue_token(2)}"}


def create_factor(client, headers, market="stock", code=FACTOR_CODE, code_type="formula"):
    r = client.post(
        f"{P}/factor",
        json={"name": "测试因子", "market": market, "reference_market": market,
              "code": code, "code_type": code_type},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


STOCK_BODY = {
    "strategy_name": "动量选股",
    "stock_pool": "沪深300",
    "period_start": "20230101",
    "period_end": "20231231",
    "init_cash": 1_000_000,
    "factor_direction": 1,
    "adjustment_cycle": 5,
    "top_n": 10,
    "weight_method": "equal",
    "position_per_stock": 0.1,
    "switch_buffer": 0.2,
    "min_hold_days": 3,
    "take_profit": 0.2,
    "stop_loss": -0.1,
    "exclude_st": True,
}

FUTURES_BODY = {
    "strategy_name": "动量期货",
    "period_start": "20230101",
    "period_end": "20231231",
    "init_cash": 2_000_000,
    "factor_direction": -1,
    "adjustment_cycle": 7,
    "hold_count": 4,
    "lots_per_symbol": 2,
    "switch_buffer": 0.15,
    "min_hold_days": 5,
}


def _assert_created(client, headers, factor_id, resp, expect_code_contains, session, expect_market="stock"):
    assert resp.status_code == 201, resp.text
    data = resp.json()["data"]
    assert data["strategy_id"] and data["conversation_id"]
    strategy = client.get(f"{P}/strategy/{data['strategy_id']}", headers=headers).json()["data"]
    assert strategy["kind"] == "strategy"
    assert expect_code_contains in strategy["code"]
    assert strategy["market"] == expect_market
    # 不产生运行记录
    from sqlalchemy import select

    runs = session.scalars(select(RunModel)).all()
    assert runs == []
    # artifact 关联来源因子与策略
    arts = session.query(ConversationArtifactModel).filter(
        ConversationArtifactModel.conversation_id == data["conversation_id"]
    ).all()
    assert {a.asset_id for a in arts} == {factor_id, data["strategy_id"]}
    assert {a.kind for a in arts} == {"factor", "strategy"}
    return data


def test_to_strategy_stock_config(client, u1):
    fid = create_factor(client, u1, "stock")
    session = get_session()
    try:
        data = _assert_created(client, u1, fid,
                               client.post(f"{P}/factor/{fid}/to-strategy", json=STOCK_BODY, headers=u1),
                               "10", session)
    finally:
        session.close()
    strategy = client.get(f"{P}/strategy/{data['strategy_id']}", headers=u1).json()["data"]
    # 代码含调仓周期参数与选股配置
    assert "'adjustment_cycle': 5" in strategy["code"]
    assert "'top_n': 10" in strategy["code"]
    assert "'exclude_st': True" in strategy["code"]
    assert "def initialize" in strategy["code"] and "def handle_bar" in strategy["code"]
    # reference_market 同源
    assert strategy["reference_market"] == "stock"


def test_to_strategy_futures_config(client, u1):
    fid = create_factor(client, u1, "futures", code=FACTOR_PY_CODE, code_type="python")
    session = get_session()
    try:
        resp = client.post(f"{P}/factor/{fid}/to-strategy", json=FUTURES_BODY, headers=u1)
        data = _assert_created(client, u1, fid, resp, "'hold_count': 4", session, expect_market="futures")
    finally:
        session.close()
    strategy = client.get(f"{P}/strategy/{data['strategy_id']}", headers=u1).json()["data"]
    assert "'adjustment_cycle': 7" in strategy["code"]
    assert "'lots_per_symbol': 2" in strategy["code"]
    assert strategy["market"] == "futures"


def test_to_strategy_validation_failure_returns_errors(client, u1):
    fid = create_factor(client, u1, "stock")
    body = dict(STOCK_BODY)
    body["weight_method"] = "invalid"  # 必填参数校验失败
    r = client.post(f"{P}/factor/{fid}/to-strategy", json=body, headers=u1)
    assert r.status_code == 400
    assert r.json()["code"] == "invalid_param"


def test_to_strategy_cross_user_404(client, u1, u2):
    fid = create_factor(client, u1, "stock")
    r = client.post(f"{P}/factor/{fid}/to-strategy", json=STOCK_BODY, headers=u2)
    assert r.status_code == 404


def test_to_strategy_idempotent_replay(client, u1):
    fid = create_factor(client, u1, "stock")
    r1 = client.post(f"{P}/factor/{fid}/to-strategy", json=STOCK_BODY, headers=u1)
    assert r1.status_code == 201
    first = r1.json()["data"]
    r2 = client.post(f"{P}/factor/{fid}/to-strategy", json=STOCK_BODY, headers=u1)
    assert r2.status_code == 201
    assert r2.json()["data"] == first  # 30 秒内重复提交返回首次结果
    # 同键不同参数指纹 → 冲突（幂等模块语义）
    other = dict(STOCK_BODY, top_n=5)
    r3 = client.post(f"{P}/factor/{fid}/to-strategy", json=other, headers=u1)
    assert r3.status_code == 409
    assert r3.json()["code"] == "conflict"
