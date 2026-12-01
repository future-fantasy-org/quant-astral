"""Unit & API tests for IAM service (isolated temp DB)."""
from __future__ import annotations

import os
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def iam_client(tmp_path: Path):
    db_file = tmp_path / "iam_test.sqlite3"
    os.environ["QA_IAM_DB"] = str(db_file)
    os.environ["QA_IAM_SKIP_MIGRATE"] = "1"
    import importlib
    from qalib import config
    importlib.reload(config)
    from services.iam import db as iam_db
    iam_db.db = iam_db.Database(db_file)
    from services.iam import main as iam_main
    from services.iam import routes as iam_routes
    iam_routes.db = iam_db.db

    wallets: dict[str, float] = {}

    def fake_rpc_post(path: str, json_body=None, **_kw):
        if path.endswith("/int/wallets/ensure"):
            uid = json_body["user_id"]
            if uid not in wallets:
                ip = json_body.get("initial_power")
                wallets[uid] = float(ip if ip is not None else 10000)
            return {"user_id": uid, "computing_power": wallets[uid]}
        if path.endswith("/int/wallets/batch"):
            return {uid: {"user_id": uid, "computing_power": wallets.get(uid, 10000.0)} for uid in json_body["user_ids"] if uid in wallets}
        if path.endswith("/int/wallets/adjust"):
            uid = json_body["user_id"]
            delta = float(json_body["delta"])
            cur = wallets.get(uid, 10000.0)
            if cur + delta < 0:
                from qalib.rpc import RpcError
                raise RpcError("算力不足以扣减", code=40001, status=400)
            wallets[uid] = cur + delta
            return {"user_id": uid, "delta": delta, "computing_power": wallets[uid]}
        return None

    with patch.object(iam_routes.research_rpc, "post", side_effect=fake_rpc_post):
        with TestClient(iam_main.app) as client:
            yield client, wallets


def _login(client: TestClient, username: str, password: str) -> tuple[dict, dict]:
    from qalib.config import API_PREFIX as P
    r = client.post(f"{P}/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    return {"Authorization": f"Bearer {d['token']}"}, d["user"]


def test_seed_admin_and_demo(iam_client):
    from qalib.config import API_PREFIX as P
    c, _ = iam_client
    h_admin, u_admin = _login(c, "admin", "admin123")
    assert u_admin["role"] == "admin"
    assert "admin" in u_admin["menus"]

    h_demo, u_demo = _login(c, "demo", "demo123")
    assert u_demo["role"] == "user"
    assert "admin" not in u_demo["menus"]

    # Non-admin blocked from /iam/users and /iam/roles
    assert c.get(f"{P}/iam/users", headers=h_demo).status_code == 403
    assert c.get(f"{P}/iam/roles", headers=h_demo).status_code == 403
    assert c.get(f"{P}/iam/users", headers=h_admin).status_code == 200


def test_user_lifecycle_reset_password_and_disable(iam_client):
    from qalib.config import API_PREFIX as P
    c, wallets = iam_client
    h_admin, _ = _login(c, "admin", "admin123")

    # Create custom role
    rr = c.post(
        f"{P}/iam/roles",
        headers=h_admin,
        json={"name": "analyst", "display_name": "研究员", "menus": ["workbench", "factors"]},
    )
    assert rr.status_code == 200, rr.text

    # Create user with custom role & extra menu + allowed_models + initial_power
    cu = c.post(
        f"{P}/iam/users",
        headers=h_admin,
        json={
            "username": "alice",
            "password": "alice123",
            "display_name": "Alice",
            "role": "analyst",
            "initial_power": 5000,
            "extra_menus": ["strategies"],
            "allowed_models": ["agnes-3.0-pro"],
        },
    )
    assert cu.status_code == 200, cu.text
    alice = cu.json()["data"]
    assert alice["menus"] == ["workbench", "strategies", "factors"]
    assert alice["allowed_models"] == ["agnes-3.0-pro"]
    assert wallets[alice["id"]] == 5000.0

    # Alice logs in
    h_alice, _ = _login(c, "alice", "alice123")
    assert c.get(f"{P}/auth/me", headers=h_alice).status_code == 200

    # Admin adjusts Alice's wallet
    wr = c.post(
        f"{P}/iam/users/{alice['id']}/wallet-adjust",
        headers=h_admin,
        json={"delta": 1500, "reason": "科研奖励"},
    )
    assert wr.status_code == 200
    assert wr.json()["data"]["computing_power"] == 6500.0

    # Admin resets Alice password -> invalidates old token
    pr = c.post(
        f"{P}/iam/users/{alice['id']}/reset-password",
        headers=h_admin,
        json={"new_password": "newpass123"},
    )
    assert pr.status_code == 200
    assert c.get(f"{P}/auth/me", headers=h_alice).status_code == 401
    h_alice2, _ = _login(c, "alice", "newpass123")
    assert c.get(f"{P}/auth/me", headers=h_alice2).status_code == 200

    # Admin disables Alice -> blocked
    dr = c.patch(f"{P}/iam/users/{alice['id']}", headers=h_admin, json={"status": "disabled"})
    assert dr.status_code == 200
    assert c.get(f"{P}/auth/me", headers=h_alice2).status_code == 403
    assert c.post(f"{P}/auth/login", json={"username": "alice", "password": "newpass123"}).status_code == 403

    # Role deletion blocked when user assigned, succeeds after role reassignment
    assert c.delete(f"{P}/iam/roles/analyst", headers=h_admin).status_code == 409
    assert c.delete(f"{P}/iam/roles/admin", headers=h_admin).status_code == 400
    c.patch(f"{P}/iam/users/{alice['id']}", headers=h_admin, json={"role": "user"})
    assert c.delete(f"{P}/iam/roles/analyst", headers=h_admin).status_code == 200


def test_self_guard_and_internal_principal(iam_client):
    from qalib.config import API_PREFIX as P, INTERNAL_TOKEN
    c, _ = iam_client
    h_admin, u_admin = _login(c, "admin", "admin123")
    # Admin cannot disable or demote self
    assert c.patch(f"{P}/iam/users/{u_admin['id']}", headers=h_admin, json={"status": "disabled"}).status_code == 400
    assert c.patch(f"{P}/iam/users/{u_admin['id']}", headers=h_admin, json={"role": "user"}).status_code == 400

    # Internal principal requires internal token
    assert c.get(f"{P}/int/iam/principal/{u_admin['id']}").status_code == 401
    pr = c.get(f"{P}/int/iam/principal/{u_admin['id']}", headers={"X-Internal-Token": INTERNAL_TOKEN})
    assert pr.status_code == 200
    assert pr.json()["data"]["role"] == "admin"
