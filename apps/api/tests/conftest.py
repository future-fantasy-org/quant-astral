# 测试夹具：临时 SQLite + TestClient + 两个用户 token
import os
import pathlib
import tempfile

import pytest

# 测试环境与外部隔离：置空 LLM 配置（setdefault 不会覆盖已存在的键），
# 强制 offline 编排器，忽略 apps/api/.env 的真实 LLM 配置
os.environ.setdefault("QA_DB_PATH", os.path.join(tempfile.mkdtemp(prefix="qa-test-"), "test.sqlite3"))
os.environ["LLM_API_KEY"] = ""
os.environ.pop("LLM_BASE_URL", None)
os.environ.pop("LLM_MODEL", None)

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def demo_headers(client):
    r = client.post("/pandaApi/agent_quant/api/auth/login", json={"username": "demo", "password": "demo123"})
    assert r.status_code == 200 and r.json()["code"] == 0
    return {"Authorization": f"Bearer {r.json()['data']['token']}"}


@pytest.fixture(scope="session")
def other_headers(client):
    r = client.post("/pandaApi/agent_quant/api/auth/register", json={"username": "other-user", "password": "pass1234"})
    assert r.status_code == 200 and r.json()["code"] == 0
    return {"Authorization": f"Bearer {r.json()['data']['token']}"}


PREFIX = "/pandaApi/agent_quant/api"
