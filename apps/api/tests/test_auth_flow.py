"""鉴权流程测试：注册/登录/重复邮箱/错密码/me/logout/dev token 兼容。"""
import os
import tempfile

_TMPDIR = tempfile.mkdtemp()
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import reset_db  # noqa: E402


@pytest.fixture()
def client():
    from app.main import create_app

    reset_db()
    return TestClient(create_app())


def _register(client, username="trader01", email="t1@example.com", password="password123"):
    return client.post(
        "/pandaApi/agent_quant/api/auth/register",
        json={"username": username, "email": email, "password": password},
    )


def _login(client, account="t1@example.com", password="password123"):
    return client.post(
        "/pandaApi/agent_quant/api/auth/login",
        json={"account": account, "password": password},
    )


def test_register_success_and_no_password_leak(client):
    r = _register(client)
    assert r.status_code == 200
    body = r.json()
    assert body["code"] == 0
    user = body["data"]["user"]
    assert user["username"] == "trader01"
    assert user["email"] == "t1@example.com"
    assert "password" not in user and "password_hash" not in user


def test_register_duplicate_email_conflict(client):
    _register(client)
    r = _register(client, username="other01", email="t1@example.com")
    assert r.status_code == 409
    assert r.json()["code"] == "conflict"
    # 用户名重复同样 conflict
    r2 = _register(client, username="trader01", email="t2@example.com")
    assert r2.status_code == 409


def test_register_validation(client):
    assert _register(client, username="abc", email="t3@example.com").status_code == 400
    assert _register(client, email="not-an-email").status_code == 400
    assert _register(client, password="short").status_code == 400


def test_login_success_returns_bearer_token(client):
    _register(client)
    r = _login(client)
    assert r.status_code == 200
    data = r.json()["data"]
    assert data["token_type"] == "bearer"
    assert data["access_token"]
    assert "password" not in data["user"]
    # 用户名也能登录
    r2 = _login(client, account="trader01")
    assert r2.status_code == 200


def test_login_wrong_password_401(client):
    _register(client)
    r = _login(client, password="wrong-password")
    assert r.status_code == 401
    assert r.json()["code"] == "unauthenticated"


def test_me_roundtrip(client):
    _register(client)
    token = _login(client).json()["data"]["access_token"]
    r = client.get(
        "/pandaApi/agent_quant/api/auth/me",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r.status_code == 200
    assert r.json()["data"]["user"]["email"] == "t1@example.com"
    # 无令牌 401
    assert client.get("/pandaApi/agent_quant/api/auth/me").status_code == 401


def test_logout_invalidates_token(client):
    _register(client)
    token = _login(client).json()["data"]["access_token"]
    h = {"Authorization": f"Bearer {token}"}
    assert client.post("/pandaApi/agent_quant/api/auth/logout", headers=h).status_code == 200
    # 登出后 token 失效
    assert client.get("/pandaApi/agent_quant/api/auth/me", headers=h).status_code == 401


def test_dev_token_compatible(client):
    r = client.get(
        "/pandaApi/agent_quant/api/secure/ping", headers={"Authorization": "Bearer dev"}
    )
    assert r.status_code == 200
    me = client.get(
        "/pandaApi/agent_quant/api/auth/me", headers={"Authorization": "Bearer dev"}
    )
    assert me.status_code == 200
