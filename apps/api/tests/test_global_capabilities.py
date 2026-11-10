"""通知/钱包 API 契约与单元测试（任务单08）。

- 通知：summary/getMessages 字段名、已读幂等、未读数归零。
- 钱包：myWallet 包装、扣减价目、余额不足 quota_exceeded、失败回退流水可核对。
"""
import os
import tempfile

_TMPDIR = tempfile.mkdtemp(prefix="qa-global-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.core.envelope import ApiError  # noqa: E402
from app.db import get_session, reset_db  # noqa: E402
from app.services import wallet as wallet_service  # noqa: E402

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
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


def test_notification_summary_and_messages(client, u1):
    from app.services import notify as notify_service

    session = get_session()
    notify_service.notify(session, 1, "task", "回测任务完成", "运行 ok")
    notify_service.notify(session, 1, "task", "回测任务失败", "运行 bad")
    notify_service.notify(session, 2, "task", "他人通知", "隔离")
    session.commit()
    session.close()

    r = client.get("/pandaApi/systemMessage/summary", headers=u1)
    assert r.status_code == 200
    assert r.json()["data"]["unreadCount"] == 2  # 不含用户 2 的通知

    r = client.get("/pandaApi/systemMessage/getMessages", params={"pageNo": 1, "pageSize": 1}, headers=u1)
    data = r.json()["data"]
    assert data["hasMore"] is True and data["total"] == 2
    m = data["messages"][0]
    for field in ("id", "title", "content", "type", "status", "createdAt"):
        assert field in m
    assert m["status"] == "unread"


def test_read_all_idempotent_and_unread_zero(client, u1):
    from app.services import notify as notify_service

    session = get_session()
    notify_service.notify(session, 1, "task", "t1", "c1")
    notify_service.notify(session, 1, "task", "t2", "c2")
    session.commit()
    session.close()

    r1 = client.get("/pandaApi/systemMessage/read-all", headers=u1).json()["data"]
    assert r1["readCount"] == 2
    # 幂等：重复已读返回 0，未读数归零且不回升
    r2 = client.get("/pandaApi/systemMessage/read-all", headers=u1).json()["data"]
    assert r2["readCount"] == 0
    assert client.get("/pandaApi/systemMessage/summary", headers=u1).json()["data"]["unreadCount"] == 0
    # 已读只影响提示，不修改任务/账务记录（此处通知仅为提示，无账务副作用可查）
    session = get_session()
    from app.models import NotificationModel

    statuses = {n.status for n in session.query(NotificationModel).all()}
    session.close()
    assert statuses == {"read"}


def test_wallet_wrapper_and_initial_power(client, u1):
    r = client.get("/pandaApi/userWallet/myWallet", headers=u1)
    assert r.status_code == 200
    body = r.json()
    assert body["code"] == "0" and "message" in body and "timestamp" in body
    d = body["data"]
    assert d["computingPower"] == 1000
    for f in ("freeBalance", "rechargeBalance", "giftBalance", "subscriptionBalance", "debt"):
        assert f in d


def test_wallet_charge_refund_ledger():
    from app.db import reset_db

    reset_db()
    session = get_session()
    wallet_service.charge(session, 1, "backtest", "r-1")
    wallet_service.charge(session, 1, "tuning", "t-1")
    wallet = wallet_service.get_or_create(session, 1)
    assert wallet.computing_power == 1000 - 10 - 50
    wallet_service.refund(session, 1, "tuning", "t-1")
    assert wallet_service.get_or_create(session, 1).computing_power == 1000 - 10

    ledger = wallet_service.ledger_list(session, 1)
    kinds = [e["kind"] for e in ledger]
    assert kinds == ["refund_tuning", "charge_tuning", "charge_backtest"]
    assert ledger[-1]["balance_after"] == 990 and ledger[-1]["amount"] == -10
    assert ledger[0]["balance_after"] == 990 - 50 + 50
    session.close()


def test_wallet_insufficient_quota_exceeded():
    session = get_session()
    wallet = wallet_service.get_or_create(session, 77)  # 独立用户，避免同文件数据串扰
    wallet.computing_power = 5
    session.commit()
    with pytest.raises(ApiError) as ei:
        wallet_service.charge(session, 77, "backtest")
    assert ei.value.code == "quota_exceeded"
    # 未受理：无流水、余额不变
    assert wallet_service.ledger_list(session, 77) == []
    assert wallet_service.get_or_create(session, 77).computing_power == 5
    session.close()


def test_wallet_isolated_per_user(client, u1):
    client.get("/pandaApi/userWallet/myWallet", headers=u1)
    other = {"Authorization": f"Bearer {issue_token(2)}"}
    r = client.get("/pandaApi/userWallet/myWallet", headers=other)
    assert r.json()["data"]["computingPower"] == 1000


def test_audit_restore_and_trace_header(client, u1):
    """审计落点：版本 restore 落全局审计账；X-Trace-Id 全路由生效。"""
    r = client.post(
        f"{P}/strategy",
        json={"name": "审计策略", "market": "stock", "reference_market": "stock", "code": "def run(ctx):\n    pass\n"},
        headers=u1,
    )
    asset_id = r.json()["data"]["id"]
    r = client.post(f"{P}/strategy/{asset_id}/versions", json={"name": "v1"}, headers=u1)
    version_id = r.json()["data"]["id"]
    r = client.post(f"{P}/strategy/{asset_id}/versions/{version_id}/restore", headers=u1)
    assert r.status_code == 200
    assert r.headers.get("X-Trace-Id")
    session = get_session()
    from app.core.audit import query_audit

    rows = query_audit(session, 1, "asset_version")
    session.close()
    assert any(row.action == "restore" and row.detail.get("version_id") == version_id for row in rows)
