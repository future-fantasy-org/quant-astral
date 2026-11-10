"""运行历史深化测试：运行摘要含样本起止/关联版本/性能预览；资产摘要含运行统计。"""
import os
import tempfile

import pytest

_TMPDIR = tempfile.mkdtemp(prefix="qa-history-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.core.idempotency import reset_store  # noqa: E402
from app.db import reset_db  # noqa: E402
from app.services import runs as runs_service  # noqa: E402

P = "/pandaApi/agent_quant/api"

STRATEGY_CODE = (
    "def run(ctx):\n"
    "    if ctx.index == 0:\n"
    "        ctx.buy(ctx.symbols[0], 200)\n"
    "    if ctx.index == 40:\n"
    "        ctx.sell(ctx.symbols[0], 200)\n"
)


@pytest.fixture()
def client():
    from app.main import create_app

    db_file = os.environ["QUANT_ASTRAL_DB"]
    if os.path.exists(db_file):
        os.remove(db_file)
    reset_db()
    reset_store()
    runs_service.execution_mode = "inline"
    with TestClient(create_app()) as c:
        yield c
    runs_service.execution_mode = "thread"


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


def test_run_history_summary_fields(client, u1):
    r = client.post(
        f"{P}/strategy",
        json={"name": "历史策略", "market": "stock", "reference_market": "stock", "code": STRATEGY_CODE},
        headers=u1,
    )
    sid = r.json()["data"]["id"]
    run = client.post(
        f"{P}/strategy/run-backtest/{sid}", json={}, headers={**u1, "Idempotency-Key": "h1"}
    ).json()["data"]
    run_id = run["id"]
    # 等待 inline 执行完成
    for _ in range(100):
        d = client.get(f"{P}/strategy-runs/{run_id}", headers=u1).json()["data"]
        if d["status"] in ("succeeded", "failed"):
            break
    # 保存版本关联 run_id
    v = client.post(
        f"{P}/strategy/{sid}/versions", json={"name": "v1", "run_id": run_id}, headers=u1
    ).json()["data"]

    page = client.get(
        f"{P}/run-history/strategy-runs/page?strategy_id={sid}", headers=u1
    ).json()["data"]
    assert page["total"] == 1
    item = page["items"][0]
    assert item["id"] == run_id
    assert item["asset_id"] == sid
    assert item["market"] == "stock"
    assert item["status"] in ("succeeded", "failed")
    assert item["period_start"] and item["period_end"]
    assert item["version"] == {"id": v["id"], "version_number": 1, "name": "v1"}
    if item["status"] == "succeeded":
        preview = item["performance_preview"]
        assert set(preview) == {"annual_return", "max_drawdown", "total_return"}

    # 资产摘要
    assets = client.get(f"{P}/run-history/strategies/page", headers=u1).json()["data"]
    a = assets["items"][0]
    assert a["id"] == sid and a["name"] == "历史策略" and a["market"] == "stock"
    assert a["run_count"] == 1 and a["last_run_at"]
