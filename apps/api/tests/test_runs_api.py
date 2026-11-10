"""运行服务 API 契约测试：幂等、状态机、SSE 续传、快照、导出、运行历史。"""
import csv
import io
import os
import tempfile
import time

import pytest

_TMPDIR = tempfile.mkdtemp(prefix="qa-run-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.core.idempotency import reset_store  # noqa: E402
from app.db import get_session, reset_db  # noqa: E402
from app.models import RunResultModel  # noqa: E402
from app.services import runs as runs_service  # noqa: E402

P = "/pandaApi/agent_quant/api"

STRATEGY_CODE = (
    "def run(ctx):\n"
    "    if ctx.index == 0:\n"
    "        ctx.buy(ctx.symbols[0], 200)\n"
    "    if ctx.index == 40:\n"
    "        ctx.sell(ctx.symbols[0], 200)\n"
)

FACTOR_CODE = "rank(delta(close, 5))"


@pytest.fixture()
def client():
    from app.main import create_app

    db_file = os.environ["QUANT_ASTRAL_DB"]
    if os.path.exists(db_file):
        os.remove(db_file)  # 每个测试独立数据库文件
    reset_db()
    reset_store()
    runs_service.execution_mode = "inline"
    with TestClient(create_app()) as c:
        yield c
    runs_service.execution_mode = "thread"


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


def create_asset(client, headers, kind="strategy", code=STRATEGY_CODE, market="stock"):
    r = client.post(
        f"{P}/{kind}",
        json={"name": f"测试{kind}", "market": market, "reference_market": market, "code": code,
              "code_type": "formula" if kind == "factor" else None},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


def submit(client, headers, kind, asset_id, key="k-1"):
    path = f"{P}/{kind}/run-{'backtest' if kind == 'strategy' else 'analysis'}/{asset_id}"
    return client.post(path, json={}, headers={**headers, "Idempotency-Key": key})


def wait_terminal(client, headers, run_id, timeout=120):
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(f"{P}/strategy-runs/{run_id}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return d
        time.sleep(0.2)
    raise TimeoutError("run not terminal")


# ---------------------------------------------------------------------------
# 幂等
# ---------------------------------------------------------------------------


def test_idempotency_same_key_same_fingerprint_one_run(client, u1):
    sid = create_asset(client, u1)
    r1 = submit(client, u1, "strategy", sid, key="k1")
    assert r1.status_code == 201, r1.text
    d1 = r1.json()["data"]
    assert d1["status"] in ("queued", "running", "succeeded")
    r2 = submit(client, u1, "strategy", sid, key="k1")
    assert r2.status_code == 200
    assert r2.json()["data"]["id"] == d1["id"]


def test_idempotency_same_key_different_fingerprint_conflict(client, u1):
    sid = create_asset(client, u1)
    r1 = client.post(f"{P}/strategy/run-backtest/{sid}", json={"params": {"init_balance": 100}},
                     headers={**u1, "Idempotency-Key": "k2"})
    assert r1.status_code == 201
    r2 = client.post(f"{P}/strategy/run-backtest/{sid}", json={"params": {"init_balance": 200}},
                     headers={**u1, "Idempotency-Key": "k2"})
    assert r2.status_code == 409
    assert r2.json()["code"] == "conflict"


def test_missing_idempotency_key_rejected(client, u1):
    sid = create_asset(client, u1)
    r = client.post(f"{P}/strategy/run-backtest/{sid}", json={}, headers=u1)
    assert r.status_code == 400
    assert r.json()["code"] == "invalid_param"


# ---------------------------------------------------------------------------
# 完整流程与历史快照
# ---------------------------------------------------------------------------


def test_backtest_flow_and_detail(client, u1):
    sid = create_asset(client, u1)
    r = submit(client, u1, "strategy", sid)
    assert r.status_code == 201
    run_id = r.json()["data"]["id"]
    assert r.json()["data"]["params"]["init_balance"] == 1_000_000
    detail = wait_terminal(client, u1, run_id)
    assert detail["status"] == "succeeded", detail.get("error")
    assert detail["code"] == STRATEGY_CODE  # 快照代码
    assert len(detail["equity"]) > 0
    assert detail["metrics"]["total_return"] is not None
    assert isinstance(detail["trades"], list)
    assert detail["account_summary"]["trade_count"] == len(detail["trades"])
    assert "成交" in (detail["log"] or "")
    # 列表接口
    lst = client.get(f"{P}/strategy/runs/{sid}", headers=u1).json()["data"]
    assert lst["total"] == 1 and lst["items"][0]["id"] == run_id


def test_history_snapshot_unchanged_after_patch(client, u1):
    sid = create_asset(client, u1)
    run_id = submit(client, u1, "strategy", sid).json()["data"]["id"]
    before = wait_terminal(client, u1, run_id)
    # 修改策略代码与参数
    client.patch(f"{P}/strategy/{sid}", json={"code": "def run(ctx):\n    pass\n", "revision": 1}, headers=u1)
    after = client.get(f"{P}/strategy-runs/{run_id}", headers=u1).json()["data"]
    assert after["code"] == before["code"]
    assert after["parameters"] == before["parameters"]


def test_factor_analysis_flow(client, u1):
    fid = create_asset(client, u1, kind="factor", code=FACTOR_CODE)
    r = client.post(f"{P}/factor/run-analysis/{fid}", json={},
                    headers={**u1, "Idempotency-Key": "f1"})
    assert r.status_code == 201, r.text
    run_id = r.json()["data"]["id"]
    deadline = time.time() + 60
    detail = None
    while time.time() < deadline:
        detail = client.get(f"{P}/factor-runs/{run_id}", headers=u1).json()["data"]
        if detail["status"] in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(0.2)
    assert detail["status"] == "succeeded", detail.get("error")
    assert detail["code"] == FACTOR_CODE
    assert detail["code_type"] == "formula"
    assert detail["params"]["adjustment_cycle"] == 5
    assert detail["params"]["group_number"] == 5
    assert "ic_mean" in detail["factor_data"]
    assert detail["group_return"] and detail["last_date_top_factor"]
    assert "ic_series" in detail["ic_charts"]
    # 因子样本：params 快照一致
    assert detail["params"] == client.get(f"{P}/factor/runs/{fid}", headers=u1).json()["data"]["items"][0]["params"]


def test_factor_thread_mode_runs_in_subprocess(client, u1):
    """生产 thread 模式：因子分析用户代码经 factor_runner 子进程隔离执行。"""
    from unittest import mock

    import app.engine.factor_analysis as fa

    fid = create_asset(client, u1, kind="factor", code=FACTOR_CODE)
    runs_service.execution_mode = "thread"
    try:
        # 进程内执行路径不可被触达（用户代码不得在 API 进程内 import）
        with mock.patch.object(fa, "execute_factor_safe", side_effect=AssertionError("must not run inline")):
            r = client.post(f"{P}/factor/run-analysis/{fid}", json={},
                            headers={**u1, "Idempotency-Key": "fthread"})
        assert r.status_code == 201, r.text
        run_id = r.json()["data"]["id"]
        deadline = time.time() + 60
        detail = None
        while time.time() < deadline:
            detail = client.get(f"{P}/factor-runs/{run_id}", headers=u1).json()["data"]
            if detail["status"] in ("succeeded", "failed", "cancelled"):
                break
            time.sleep(0.2)
        assert detail["status"] == "succeeded", detail.get("error")
        assert detail["factor_data"]["ic_mean"] is not None
    finally:
        runs_service.execution_mode = "inline"


# ---------------------------------------------------------------------------
# 状态机与导出
# ---------------------------------------------------------------------------


def make_run(client, headers, status, kind="strategy", with_result=False, trades=None):
    sid = create_asset(client, headers, kind="strategy" if kind == "strategy" else "factor")
    session = get_session()
    run = runs_service.create_run(session, kind, sid, 1, "stock", "code", None, {"period_start": "20240101"})
    run.status = status
    if status == "failed":
        run.error = "策略代码执行失败: boom"
    session.commit()
    if with_result:
        session.add(RunResultModel(run_id=run.id, user_id=1, result={"trades": trades or [], "equity": [], "metrics": {}}))
        session.commit()
    session.close()
    return run.id


def test_cancel_queued_becomes_cancelled(client, u1):
    run_id = make_run(client, u1, "queued")
    r = client.post(f"{P}/strategy-runs/{run_id}/cancel", headers=u1)
    assert r.status_code == 200
    d = r.json()["data"]
    assert d["status"] == "cancelled"
    assert d["cancel_requested"] is True


def test_cancel_running_becomes_cancelling(client, u1):
    run_id = make_run(client, u1, "running")
    d = client.post(f"{P}/strategy-runs/{run_id}/cancel", headers=u1).json()["data"]
    assert d["status"] == "cancelling"
    assert d["cancel_requested"] is True


def test_failed_run_not_exportable(client, u1):
    run_id = make_run(client, u1, "failed")
    r = client.get(f"{P}/strategy-runs/{run_id}/trades/export.csv", headers=u1)
    assert r.status_code == 422
    assert r.json()["code"] == "insufficient_data"
    r2 = client.get(f"{P}/strategy-runs/{run_id}/report.pdf", headers=u1)
    assert r2.status_code == 422
    # 失败运行详情无结果明细
    d = client.get(f"{P}/strategy-runs/{run_id}", headers=u1).json()["data"]
    assert d["error"]
    assert "equity" not in d or not d.get("equity")


# ---------------------------------------------------------------------------
# SSE
# ---------------------------------------------------------------------------


def test_sse_after_seq_and_last_event_id_incremental(client, u1):
    run_id = make_run(client, u1, "running")
    session = get_session()
    from app.models import RunModel

    run = session.get(RunModel, run_id)
    runs_service.append_event(session, run, "progress", {"progress": 10})
    runs_service.append_event(session, run, "progress", {"progress": 50})
    runs_service.append_event(session, run, "terminal", {"status": "succeeded"})
    session.close()

    all_events = client.get(f"{P}/strategy-runs/{run_id}/stream?after_seq=0", headers=u1)
    text = all_events.text
    assert "event: progress" in text and "event: terminal" in text

    # after_seq=2 → 只推 terminal 增量
    inc = client.get(f"{P}/strategy-runs/{run_id}/stream?after_seq=2", headers=u1).text
    assert "event: terminal" in inc
    assert "progress" not in inc.split("event: terminal")[0]

    # Last-Event-ID 续传
    inc2 = client.get(f"{P}/strategy-runs/{run_id}/stream", headers={**u1, "Last-Event-ID": "1"}).text
    assert "50" in inc2 and "terminal" in inc2
    ids = [line for line in inc2.splitlines() if line.startswith("id: ")]
    assert ids and int(ids[0].split()[1]) > 1


# ---------------------------------------------------------------------------
# CSV 导出
# ---------------------------------------------------------------------------

CRAZY_TRADES = [
    {"ts": "20240102", "symbol": "600000.SH", "side": "buy", "offset": "open",
     "price": 10.5, "qty": 100, "fee": 1.05, "reason": ""},
    {"ts": "20240103", "symbol": "A,B\"X", "side": "sell", "offset": "close",
     "price": 11, "qty": 100, "fee": 1.1, "reason": "备注,含\"引号\"\n换行"},
]


def test_csv_export_full_and_escaped(client, u1):
    run_id = make_run(client, u1, "succeeded", with_result=True, trades=CRAZY_TRADES)
    r = client.get(f"{P}/strategy-runs/{run_id}/trades/export.csv", headers=u1)
    assert r.status_code == 200
    assert "text/csv" in r.headers["content-type"]
    assert "attachment" in r.headers["content-disposition"]
    body = r.content.decode("utf-8")
    rows = list(csv.reader(io.StringIO(body)))
    assert len(rows) == 3  # header + 全量 2 条（不受搜索/分页影响）
    assert rows[2][7] == '备注,含"引号"\n换行'  # 转义正确


def test_pdf_export_success_run(client, u1):
    run_id = make_run(client, u1, "succeeded", with_result=True, trades=CRAZY_TRADES)
    r = client.get(f"{P}/strategy-runs/{run_id}/report.pdf", headers=u1)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/pdf")
    assert r.content.startswith(b"%PDF-")
    assert b"%%EOF" in r.content
    assert b"CSV" in r.content  # 覆盖范围说明提示完整明细用 CSV


# ---------------------------------------------------------------------------
# 运行历史
# ---------------------------------------------------------------------------


def test_run_history_pages(client, u1):
    sid = create_asset(client, u1)
    submit(client, u1, "strategy", sid, key="h1")
    r1 = client.get(f"{P}/run-history/strategies/page", headers=u1).json()["data"]
    assert r1["total"] == 1
    item = r1["items"][0]
    assert {"id", "name", "market", "last_run_at", "run_count"} <= set(item)
    assert item["run_count"] == 1 and item["last_run_at"]
    r2 = client.get(f"{P}/run-history/strategy-runs/page", params={"strategy_id": sid}, headers=u1).json()["data"]
    assert r2["total"] == 1 and r2["items"][0]["status"] == "succeeded"


def test_cross_user_run_not_visible(client, u1):
    u2 = {"Authorization": f"Bearer {issue_token(2)}"}
    run_id = make_run(client, u1, "succeeded", with_result=True)
    r = client.get(f"{P}/strategy-runs/{run_id}", headers=u2)
    assert r.status_code == 404
