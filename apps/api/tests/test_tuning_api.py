"""参数调优 API 契约测试：候选生成、目标排序、取消、应用、有效性检查。"""
import json
import os
import tempfile

import pytest

_TMPDIR = tempfile.mkdtemp(prefix="qa-tuning-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.core.idempotency import reset_store  # noqa: E402
from app.db import get_session, reset_db  # noqa: E402
from app.models import RunModel, RunResultModel  # noqa: E402
from app.services import runs as runs_service  # noqa: E402
from app.services import tunings as tunings_service  # noqa: E402

P = "/pandaApi/agent_quant/api"

# 参数参与代码引用的策略（STRATEGY_PARAMS 快照风格）
STRATEGY_CODE_WITH_PARAMS = (
    "STRATEGY_PARAMS = {'fast_days': 5, 'slow_days': 20}\n"
    "def run(ctx):\n"
    "    p = STRATEGY_PARAMS\n"
    "    if p['fast_days'] < p['slow_days'] and ctx.index == 0:\n"
    "        ctx.buy(ctx.symbols[0], 200)\n"
    "    if ctx.index == 40:\n"
    "        ctx.sell(ctx.symbols[0], 200)\n"
)

STRATEGY_CODE_NO_PARAMS = (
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
    tunings_service.execution_mode = "inline"
    with TestClient(create_app()) as c:
        yield c
    runs_service.execution_mode = "thread"
    tunings_service.execution_mode = "thread"


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


@pytest.fixture()
def u2():
    return {"Authorization": f"Bearer {issue_token(2)}"}


def create_strategy(client, headers, code=STRATEGY_CODE_WITH_PARAMS):
    r = client.post(
        f"{P}/strategy",
        json={"name": "调优策略", "market": "stock", "reference_market": "stock", "code": code},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


def create_tuning(client, headers, sid, body=None, expect=201):
    payload = {
        "objective": "annual_return",
        "param_space": {"fast_days": [3, 5], "slow_days": [10, 20]},
        "baseline": True,
    }
    if body:
        payload.update(body)
    r = client.post(f"{P}/strategy/{sid}/parameter-tunings", json=payload, headers=headers)
    assert r.status_code == expect, r.text
    return r


def get_detail(client, headers, tid):
    return client.get(f"{P}/strategy-parameter-tunings/{tid}", headers=headers).json()["data"]


def run_params(run_id):
    session = get_session()
    try:
        return session.get(RunModel, run_id).params
    finally:
        session.close()


# ---------------------------------------------------------------------------
# 候选生成
# ---------------------------------------------------------------------------


def test_create_tuning_baseline_and_candidates(client, u1):
    sid = create_strategy(client, u1)
    r = create_tuning(client, u1, sid)
    d = r.json()["data"]
    tid = d["id"]
    assert d["status"] in ("running", "completed")
    detail = get_detail(client, u1, tid)
    # 基线 + 4 候选组合
    assert len(detail["candidates"]) == 5
    assert detail["baseline_run_id"]
    assert detail["source_code_hash"] and detail["source_params_hash"]
    # effective = 来源参数与候选合并（来源为空时即候选）
    eff = [c["effective_strategy_params"] for c in detail["candidates"] if not c.get("is_baseline")]
    assert {"fast_days": 3, "slow_days": 10} in eff
    assert {"fast_days": 5, "slow_days": 20} in eff
    # 所有运行同区间同成本（与默认回测参数一致）
    run_ids = [c["run_id"] for c in detail["candidates"]]
    params_list = [run_params(rid) for rid in run_ids]
    starts = {p["period_start"] for p in params_list}
    balances = {p["init_balance"] for p in params_list}
    assert len(starts) == 1 and len(balances) == 1
    # 候选运行的 strategy 参数即 effective
    for rid, p in zip(run_ids, params_list):
        cand = next(c for c in detail["candidates"] if c["run_id"] == rid)
        assert p["strategy"] == cand["effective_strategy_params"]


def test_param_space_over_63_invalid(client, u1):
    sid = create_strategy(client, u1)
    big_space = {f"p{i}": [1, 2, 3, 4] for i in range(6)}  # 4^6 = 4096 > 63
    r = create_tuning(client, u1, sid, body={"param_space": big_space}, expect=400)
    assert r.json()["code"] == "invalid_param"


def test_create_tuning_strategy_not_found(client, u1):
    r = client.post(
        f"{P}/strategy/999/parameter-tunings",
        json={"objective": "annual_return", "param_space": {"a": [1]}},
        headers=u1,
    )
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# 目标排序与最佳选择
# ---------------------------------------------------------------------------


def test_candidates_sorted_and_best_ignores_failed(client, u1):
    sid = create_strategy(client, u1)
    r = create_tuning(client, u1, sid)
    tid = r.json()["data"]["id"]
    detail = get_detail(client, u1, tid)

    # 人为制造失败候选与无目标值候选
    session = get_session()
    try:
        cands = detail["candidates"]
        failed_run = cands[1]["run_id"]
        session.get(RunModel, failed_run).status = "failed"
        none_run = cands[2]["run_id"]
        row = session.get(RunResultModel, none_run)
        row.result = dict(row.result or {})
        row.result["metrics"] = {"annual_return": None}
        session.commit()
    finally:
        session.close()

    tunings_service.recompute_task(session_factory_get=get_session, tuning_id=tid)
    detail = get_detail(client, u1, tid)
    # 失败/取消/None 目标候选不参与 best_run_id 选择
    by_run = {c["run_id"]: c for c in detail["candidates"]}
    best_candidates = [c for c in by_run.values() if c["run_id"] == detail["best_run_id"]]
    assert len(best_candidates) == 1
    assert best_candidates[0]["status"] == "succeeded"
    assert best_candidates[0]["objective_value"] is not None
    # 排序：objective_value 降序，None 排后
    values = [c["objective_value"] for c in detail["candidates"]]
    not_none = [v for v in values if v is not None]
    assert not_none == sorted(not_none, reverse=True)
    assert values[len(not_none):] == [None] * (len(values) - len(not_none))


# ---------------------------------------------------------------------------
# 取消
# ---------------------------------------------------------------------------


def test_cancel_keeps_completed_and_cancels_pending(client, u1):
    sid = create_strategy(client, u1)
    # 手动模式：创建任务但不驱动执行，便于构造"已完成+未开始"混合状态
    tid = tunings_service.create_tuning_task(
        get_session(), strategy_id=sid, user_id=1, objective="annual_return",
        param_space={"fast_days": [3, 5], "slow_days": [10, 20]}, baseline=True, autostart=False,
    ).id
    session = get_session()
    try:
        cand_run_ids = session.scalars(
            __import__("sqlalchemy").select(tunings_service.TuningCandidateModel.run_id).where(
                tunings_service.TuningCandidateModel.tuning_id == tid
            )
        ).all()
        first_run = session.scalars(
            __import__("sqlalchemy").select(RunModel).where(
                RunModel.id.in_(cand_run_ids)
            ).order_by(RunModel.created_at)
        ).first()
        runs_service.execute_run(first_run.id)
    finally:
        session.close()

    r = client.post(f"{P}/strategy-parameter-tunings/{tid}/cancel", headers=u1)
    assert r.status_code == 200
    d = r.json()["data"]
    assert d["status"] == "cancelled"
    detail = get_detail(client, u1, tid)
    by_status = {}
    for c in detail["candidates"]:
        by_status.setdefault(c["status"], []).append(c)
    # 已完成候选保留
    assert "succeeded" in by_status
    # 未开始候选 cancelled
    assert "cancelled" in by_status
    assert "running" not in by_status
    # 再次取消：无效
    r2 = client.post(f"{P}/strategy-parameter-tunings/{tid}/cancel", headers=u1)
    assert r2.status_code in (400, 409)


# ---------------------------------------------------------------------------
# 应用候选
# ---------------------------------------------------------------------------


def _prepare_appliable(client, u1):
    sid = create_strategy(client, u1)
    r = create_tuning(client, u1, sid)
    tid = r.json()["data"]["id"]
    detail = get_detail(client, u1, tid)
    best = next(c for c in detail["candidates"] if c["run_id"] == detail["best_run_id"])
    return sid, tid, best


def test_apply_success_and_idempotent(client, u1):
    sid, tid, best = _prepare_appliable(client, u1)
    r = client.post(f"{P}/strategy-parameter-tunings/{tid}/runs/{best['run_id']}/apply", headers=u1)
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert d["requires_version_save"] is True
    strategy = d["strategy"]
    assert strategy["parameters"]["strategy"] == best["effective_strategy_params"]

    # 幂等：重复 apply 返回同结果，不报冲突
    r2 = client.post(f"{P}/strategy-parameter-tunings/{tid}/runs/{best['run_id']}/apply", headers=u1)
    assert r2.status_code == 200
    assert r2.json()["data"]["requires_version_save"] is True
    assert r2.json()["data"]["strategy"]["parameters"]["strategy"] == best["effective_strategy_params"]


def test_apply_source_changed_conflict(client, u1):
    sid, tid, best = _prepare_appliable(client, u1)
    # 来源代码变化
    client.patch(
        f"{P}/strategy/{sid}",
        json={"code": STRATEGY_CODE_WITH_PARAMS + "\n# changed", "revision": 1},
        headers=u1,
    )
    r = client.post(f"{P}/strategy-parameter-tunings/{tid}/runs/{best['run_id']}/apply", headers=u1)
    assert r.status_code == 409
    assert r.json()["code"] == "conflict"
    assert "来源已变化" in r.json()["message"]


def test_apply_source_params_changed_conflict(client, u1):
    sid, tid, best = _prepare_appliable(client, u1)
    client.patch(
        f"{P}/strategy/{sid}",
        json={"parameters": {"strategy": {"fast_days": 99}, "backtest": {}}, "revision": 1},
        headers=u1,
    )
    r = client.post(f"{P}/strategy-parameter-tunings/{tid}/runs/{best['run_id']}/apply", headers=u1)
    assert r.status_code == 409


def test_apply_run_not_succeeded_rejected(client, u1):
    sid = create_strategy(client, u1)
    tid = tunings_service.create_tuning_task(
        get_session(), strategy_id=sid, user_id=1, objective="annual_return",
        param_space={"fast_days": [3]}, baseline=True, autostart=False,
    ).id
    detail = get_detail(client, u1, tid)
    cand = detail["candidates"][0]
    r = client.post(
        f"{P}/strategy-parameter-tunings/{tid}/runs/{cand['run_id']}/apply", headers=u1
    )
    assert r.status_code == 400


def test_apply_cross_user_404(client, u1, u2):
    sid, tid, best = _prepare_appliable(client, u1)
    r = client.post(
        f"{P}/strategy-parameter-tunings/{tid}/runs/{best['run_id']}/apply", headers=u2
    )
    assert r.status_code == 404


def test_apply_candidate_not_in_task_404(client, u1):
    sid, tid, _ = _prepare_appliable(client, u1)
    r = client.post(
        f"{P}/strategy-parameter-tunings/{tid}/runs/nonexistent-run/apply", headers=u1
    )
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# 有效性检查
# ---------------------------------------------------------------------------


def test_warnings_for_unreferenced_params(client, u1):
    sid = create_strategy(client, u1, code=STRATEGY_CODE_NO_PARAMS)
    r = create_tuning(client, u1, sid, body={"param_space": {"window": [5, 10]}})
    tid = r.json()["data"]["id"]
    detail = get_detail(client, u1, tid)
    assert any("window" in w and "未在代码中引用" in w for w in detail.get("warnings", []))


def test_no_warnings_when_params_referenced(client, u1):
    sid = create_strategy(client, u1)
    r = create_tuning(client, u1, sid)
    tid = r.json()["data"]["id"]
    detail = get_detail(client, u1, tid)
    assert detail.get("warnings") == []


# ---------------------------------------------------------------------------
# 分页与列表
# ---------------------------------------------------------------------------


def test_tunings_page_aggregated_by_strategy(client, u1, u2):
    sid1 = create_strategy(client, u1)
    sid2 = create_strategy(client, u1)
    create_tuning(client, u1, sid1)
    create_tuning(client, u1, sid1)
    create_tuning(client, u1, sid2)
    r = client.get(f"{P}/strategy-parameter-tunings/page?offset=0&limit=10", headers=u1)
    assert r.status_code == 200
    page = r.json()["data"]
    assert page["total"] == 2
    by_id = {i["strategy_id"]: i for i in page["items"]}
    assert by_id[sid1]["task_count"] == 2
    assert by_id[sid1]["strategy_name"]
    assert by_id[sid1]["market"] == "stock"
    assert by_id[sid1]["last_run_at"]
    # 跨用户隔离
    r2 = client.get(f"{P}/strategy-parameter-tunings/page", headers=u2)
    assert r2.json()["data"]["total"] == 0


def test_strategy_tunings_list(client, u1, u2):
    sid = create_strategy(client, u1)
    create_tuning(client, u1, sid)
    create_tuning(client, u1, sid)
    r = client.get(f"{P}/strategy/{sid}/parameter-tunings", headers=u1)
    assert r.status_code == 200
    assert len(r.json()["data"]) == 2
    # 跨用户 404
    r2 = client.get(f"{P}/strategy/{sid}/parameter-tunings", headers=u2)
    assert r2.status_code == 404


def test_tuning_detail_not_found(client, u1):
    r = client.get(f"{P}/strategy-parameter-tunings/missing", headers=u1)
    assert r.status_code == 404
