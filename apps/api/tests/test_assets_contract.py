"""API 契约测试：策略/因子 CRUD、修订冲突、分页、权限隔离、版本管理。"""
import os
import tempfile

import pytest

# 必须在导入 app 之前切换数据库文件，保证测试隔离
_TMPDIR = tempfile.mkdtemp(prefix="qa-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.db import reset_db  # noqa: E402


@pytest.fixture()
def client():
    from app.main import create_app

    reset_db()
    with TestClient(create_app()) as c:
        yield c


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


@pytest.fixture()
def u2():
    return {"Authorization": f"Bearer {issue_token(2)}"}


STRATEGY_VALID_CODE = (
    "def initialize(context):\n    pass\n\n\n"
    "def handle_bar(context, bar):\n    pass\n"
)


def create_strategy(client, headers, name="双均线", market="stock", reference_market="stock"):
    r = client.post(
        "/pandaApi/agent_quant/api/strategy",
        json={"name": name, "description": "测试策略", "market": market, "reference_market": reference_market},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]


def test_create_strategy_returns_id_and_initial_state(client, u1):
    data = create_strategy(client, u1)
    assert data["id"] > 0
    assert data["revision"] == 1
    assert data["market"] == "stock"
    assert data["parameters"] == {"backtest": {}, "strategy": {}}
    assert data["code"] in (None, "")


def test_get_and_patch_strategy_with_revision(client, u1):
    s = create_strategy(client, u1)
    r = client.get(f"/pandaApi/agent_quant/api/strategy/{s['id']}", headers=u1)
    assert r.status_code == 200
    assert r.json()["data"]["name"] == "双均线"

    # 携带正确 revision 更新成功，revision 自增
    r = client.patch(
        f"/pandaApi/agent_quant/api/strategy/{s['id']}",
        json={"name": "双均线v2", "description": "改", "code": STRATEGY_VALID_CODE, "revision": 1},
        headers=u1,
    )
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["name"] == "双均线v2"
    assert data["revision"] == 2
    assert data["code"] == STRATEGY_VALID_CODE

    # 过期 revision → 409 conflict
    r = client.patch(
        f"/pandaApi/agent_quant/api/strategy/{s['id']}",
        json={"name": "旧快照覆盖", "revision": 1},
        headers=u1,
    )
    assert r.status_code == 409
    assert r.json()["code"] == "conflict"


def test_strategy_page_envelope_filters_and_search(client):
    up = {"Authorization": f"Bearer {issue_token(1001)}"}
    create_strategy(client, up, name="股票策略A", market="stock")
    create_strategy(client, up, name="期货策略B", market="futures", reference_market="futures")
    create_strategy(client, up, name="股票策略C", market="stock")

    r = client.get("/pandaApi/agent_quant/api/strategy/page?offset=0&limit=2", headers=up)
    body = r.json()["data"]
    assert body["total"] == 3
    assert len(body["items"]) == 2
    assert body["has_more"] is True
    assert body["next_offset"] == 2

    # market 筛选
    r = client.get("/pandaApi/agent_quant/api/strategy/page?market=futures", headers=up)
    body = r.json()["data"]
    assert body["total"] == 1
    assert body["items"][0]["name"] == "期货策略B"

    # q 按名称搜索
    r = client.get("/pandaApi/agent_quant/api/strategy/page?q=策略C", headers=up)
    assert r.json()["data"]["total"] == 1

    # q 按代码搜索
    code = STRATEGY_VALID_CODE.replace("pass", "total = 42", 1)
    s = client.post(
        "/pandaApi/agent_quant/api/strategy",
        json={"name": "独特名称X", "market": "stock"},
        headers=up,
    ).json()["data"]
    client.patch(
        f"/pandaApi/agent_quant/api/strategy/{s['id']}",
        json={"code": code},
        headers=up,
    )
    r = client.get("/pandaApi/agent_quant/api/strategy/page?q=total = 42", headers=up)
    assert r.json()["data"]["total"] == 1


def test_cross_user_access_returns_404(client, u1, u2):
    s = create_strategy(client, u1)
    r = client.get(f"/pandaApi/agent_quant/api/strategy/{s['id']}", headers=u2)
    assert r.status_code == 404

    r = client.patch(
        f"/pandaApi/agent_quant/api/strategy/{s['id']}", json={"name": "x"}, headers=u2
    )
    assert r.status_code == 404


def test_strategy_version_lifecycle(client, u1):
    s = create_strategy(client, u1)
    sid = s["id"]

    client.patch(
        f"/pandaApi/agent_quant/api/strategy/{sid}",
        json={"code": STRATEGY_VALID_CODE, "parameters": {"backtest": {"init_balance": 100}}},
        headers=u1,
    )

    r = client.post(
        f"/pandaApi/agent_quant/api/strategy/{sid}/versions",
        json={"name": "v1", "run_id": None},
        headers=u1,
    )
    assert r.status_code == 200, r.text
    v1 = r.json()["data"]
    assert v1["version_number"] == 1
    assert v1["code"] == STRATEGY_VALID_CODE
    assert v1["parameters"]["backtest"]["init_balance"] == 100

    client.patch(
        f"/pandaApi/agent_quant/api/strategy/{sid}",
        json={"code": "def initialize(context):\n    pass\n", "revision": 2},
        headers=u1,
    )
    r = client.post(
        f"/pandaApi/agent_quant/api/strategy/{sid}/versions",
        json={"name": "v2"},
        headers=u1,
    )
    v2 = r.json()["data"]
    assert v2["version_number"] == 2

    # 列表走 Page 信封
    r = client.get(f"/pandaApi/agent_quant/api/strategy/{sid}/versions?offset=0&limit=1", headers=u1)
    body = r.json()["data"]
    assert body["total"] == 2
    assert len(body["items"]) == 1

    # restore：覆盖当前代码/参数，revision+1，返回更新后资产
    cur_rev = client.get(f"/pandaApi/agent_quant/api/strategy/{sid}", headers=u1).json()["data"]["revision"]
    r = client.post(
        f"/pandaApi/agent_quant/api/strategy/{sid}/versions/{v1['id']}/restore", headers=u1
    )
    assert r.status_code == 200, r.text
    asset = r.json()["data"]
    assert asset["code"] == STRATEGY_VALID_CODE
    assert asset["revision"] == cur_rev + 1

    # PATCH 版本名称 / DELETE 版本
    r = client.patch(
        f"/pandaApi/agent_quant/api/strategy/{sid}/versions/{v1['id']}",
        json={"name": "v1-改名"},
        headers=u1,
    )
    assert r.json()["data"]["name"] == "v1-改名"
    r = client.delete(
        f"/pandaApi/agent_quant/api/strategy/{sid}/versions/{v2['id']}", headers=u1
    )
    assert r.status_code == 200
    r = client.get(f"/pandaApi/agent_quant/api/strategy/{sid}/versions", headers=u1)
    assert r.json()["data"]["total"] == 1


def test_factor_crud_and_code_type_persisted(client, u1):
    r = client.post(
        "/pandaApi/agent_quant/api/factor",
        json={"name": "动量因子", "market": "stock", "code_type": "formula"},
        headers=u1,
    )
    f = r.json()["data"]
    assert f["code_type"] == "formula"

    code = "from factor_api import Factor\n\n\nclass Mom(Factor):\n    pass\n"
    r = client.patch(
        f"/pandaApi/agent_quant/api/factor/{f['id']}",
        json={"code_type": "python", "code": code},
        headers=u1,
    )
    assert r.json()["data"]["code_type"] == "python"

    # 持久化：重新读取仍是 python
    r = client.get(f"/pandaApi/agent_quant/api/factor/{f['id']}", headers=u1)
    assert r.json()["data"]["code_type"] == "python"
    assert r.json()["data"]["code"] == code

    # 因子版本族同构
    r = client.post(f"/pandaApi/agent_quant/api/factor/{f['id']}/versions", json={"name": "f1"}, headers=u1)
    assert r.json()["data"]["version_number"] == 1
    r = client.post(
        f"/pandaApi/agent_quant/api/factor/{f['id']}/versions/{r.json()['data']['id']}/restore",
        headers=u1,
    )
    assert r.status_code == 200

    # 因子分页
    r = client.get("/pandaApi/agent_quant/api/factor/page", headers=u1)
    assert r.json()["data"]["total"] >= 1


def test_validate_code_endpoints(client, u1):
    bad = "def initialize(context):\n    x = = 1\n"
    r = client.post(
        "/pandaApi/agent_quant/api/strategy/validate-code",
        json={"code": bad, "market": "stock", "reference_market": "stock", "scope": "backtest"},
        headers=u1,
    )
    data = r.json()["data"]
    assert data["ok"] is False
    assert data["errors"]
    assert len(data["code_hash"]) == 16

    r = client.post(
        "/pandaApi/agent_quant/api/factor/validate-code",
        json={"code": "1 + + ", "code_type": "formula", "market": "stock", "scope": "analysis"},
        headers=u1,
    )
    assert r.json()["data"]["ok"] is False
