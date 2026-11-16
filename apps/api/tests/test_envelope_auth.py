from tests.conftest import P


def test_register_returns_token_and_user(client):
    r = client.post(f"{P}/auth/register", json={"username": "envtest_user", "password": "pass123456"})
    assert r.status_code == 201, r.text
    env = r.json()
    assert env["code"] == 0 and env["message"] == "ok"
    assert env["request_id"] and env["timestamp"]
    data = env["data"]
    assert data["token"].startswith("qa_")
    assert data["user"]["username"] == "envtest_user"


def test_register_duplicate(client):
    client.post(f"{P}/auth/register", json={"username": "envtest_user2", "password": "pass123456"})
    r = client.post(f"{P}/auth/register", json={"username": "envtest_user2", "password": "pass123456"})
    assert r.status_code == 400
    assert r.json()["code"] == 40001


def test_login_ok_and_bad(client):
    client.post(f"{P}/auth/register", json={"username": "envtest_user3", "password": "pass123456"})
    r = client.post(f"{P}/auth/login", json={"username": "envtest_user3", "password": "pass123456"})
    assert r.status_code == 200 and r.json()["data"]["token"]
    r = client.post(f"{P}/auth/login", json={"username": "envtest_user3", "password": "wrongpass"})
    assert r.status_code == 401
    assert r.json()["code"] == 40101


def test_protected_requires_token(client):
    r = client.get(f"{P}/strategy/page")
    assert r.status_code == 401
    assert r.json()["code"] == 40101


def test_healthz_no_envelope(client):
    r = client.get("/healthz")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}
