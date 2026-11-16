import os
import sys
import tempfile
from pathlib import Path

# point the DB at a temp file BEFORE any app import (config reads QA_DB_PATH at import time)
_tmpdir = tempfile.mkdtemp(prefix="qa-test-")
os.environ["QA_DB_PATH"] = os.path.join(_tmpdir, "test.sqlite3")
os.environ["LLM_API_KEY"] = ""

API_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(API_ROOT))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.models.db import init_db  # noqa: E402

P = "/pandaApi/agent_quant/api"

STRATEGY_CODE = '''STRATEGY_PARAMS = {
    "symbols": "600519.SH",
    "buy_amount": 200000,
    "ma_window": 5,
}


def initialize(ctx):
    ctx.log("strategy ready")


def handle_bar(ctx, data):
    sym = ctx.params.get("symbols", "600519.SH")
    hist = ctx.history(sym, int(ctx.params.get("ma_window", 5)) + 1)
    if len(hist) < 2:
        return
    ma = sum(b["c"] for b in hist) / len(hist)
    price = hist[-1]["c"]
    if price > ma and sym not in ctx.positions:
        qty = int(ctx.params.get("buy_amount", 100000) / price)
        ctx.buy(sym, qty, "price above MA")
    elif price < ma * 0.98 and sym in ctx.positions:
        ctx.sell(sym, ctx.positions[sym]["qty"], "below MA")
'''


@pytest.fixture(scope="session", autouse=True)
def _init():
    init_db()


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def user_headers(client):
    r = client.post(f"{P}/auth/register",
                    json={"username": "tester1", "password": "pass123456"})
    if r.status_code in (200, 201):
        token = r.json()["data"]["token"]
    else:
        r = client.post(f"{P}/auth/login",
                        json={"username": "tester1", "password": "pass123456"})
        token = r.json()["data"]["token"]
    return {"Authorization": f"Bearer {token}"}


# ---- Agent-domain (chat/skill) test additions ----

def pytest_addoption(parser):
    parser.addoption("--run-llm", action="store_true", default=False,
                     help="run real-LLM tests (test_chat_llm.py)")


def pytest_configure(config):
    config.addinivalue_line("markers", "llm: real LLM API tests (run with --run-llm)")


@pytest.fixture()
def auth_headers(client):
    import uuid as _uuid
    username = "chatuser_" + _uuid.uuid4().hex[:8]
    r = client.post(P + "/auth/register", json={"username": username, "password": "pass123456"})
    assert r.status_code in (200, 201), r.text
    body = r.json()
    assert body["code"] == 0, body
    return {"Authorization": f"Bearer {body['data']['token']}"}
