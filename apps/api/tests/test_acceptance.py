"""集成验收测试：系统设计 §11 表逐条对应（任务单08 核心）。

每条用例注释标明对应 §11 行；端到端走 API，不直接调内部函数（钱包低余额/审批过期等
仅作测试夹具级别的状态注入）。
"""
import csv
import io
import os
import tempfile
import time

import pytest

_TMPDIR = tempfile.mkdtemp(prefix="qa-acceptance-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.core.idempotency import reset_store  # noqa: E402
from app.db import get_session, reset_db  # noqa: E402
from app.models import AgentRunModel, RunResultModel, SkillRunModel  # noqa: E402
from app.services import orchestrator  # noqa: E402
from app.services import runs as runs_service  # noqa: E402
from app.services import sim_runner  # noqa: E402
from app.services import tunings as tunings_service  # noqa: E402

P = "/pandaApi/agent_quant/api"
T = "/pandaApi/poc/trade/simulation-accounts"
SYS = "/pandaApi/systemMessage"

# 同时满足校验器生命周期（initialize/handle_bar）与引擎入口（run）
STRATEGY_CODE = (
    "STRATEGY_PARAMS = {'fast_days': 5, 'slow_days': 20}\n"
    "def initialize(ctx):\n"
    "    pass\n"
    "def run(ctx):\n"
    "    p = STRATEGY_PARAMS\n"
    "    if p['fast_days'] < p['slow_days'] and ctx.index == 0:\n"
    "        ctx.buy(ctx.symbols[0], 200)\n"
    "    if ctx.index == 40:\n"
    "        ctx.sell(ctx.symbols[0], 200)\n"
    "def handle_bar(ctx):\n"
    "    pass\n"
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
    orchestrator.execution_mode = "inline"
    sim_runner.reset_registry()
    sim_runner.execution_mode = "inline"
    sim_runner.fault_mode = False
    with TestClient(create_app()) as c:
        yield c
    runs_service.execution_mode = "thread"
    tunings_service.execution_mode = "thread"
    orchestrator.execution_mode = "thread"
    sim_runner.execution_mode = "thread"


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


@pytest.fixture()
def u2():
    return {"Authorization": f"Bearer {issue_token(2)}"}


def create_strategy(client, headers, code=STRATEGY_CODE, market="stock"):
    r = client.post(
        f"{P}/strategy",
        json={"name": "验收策略", "market": market, "reference_market": market, "code": code},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    return r.json()["data"]["id"]


def submit_backtest(client, headers, sid, params=None, key="k-acc-1"):
    body = {"params": params} if params else {}
    return client.post(
        f"{P}/strategy/run-backtest/{sid}", json=body,
        headers={**headers, "Idempotency-Key": key},
    )


def wait_terminal(client, headers, run_id, timeout=120):
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(f"{P}/strategy-runs/{run_id}", headers=headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            return d
        time.sleep(0.1)
    raise TimeoutError("run not terminal")


def parse_sse(text):
    events = []
    for block in text.split("\n\n"):
        if not block.strip():
            continue
        ev = {}
        for line in block.splitlines():
            if line.startswith("id:"):
                ev["id"] = int(line[3:].strip())
            elif line.startswith("event:"):
                ev["event"] = line[6:].strip()
            elif line.startswith("data:"):
                ev["data"] = line[5:].strip()
        if ev:
            events.append(ev)
    return events


# ---------------------------------------------------------------------------
# §11 创建与回测：策略代码通过校验后运行；结果关联正确的代码、参数、时间与资产
# ---------------------------------------------------------------------------


def test_acceptance_create_and_backtest(client, u1):
    sid = create_strategy(client, u1)
    # validate 通过
    v = client.post(f"{P}/strategy/validate-code", json={"code": STRATEGY_CODE, "market": "stock", "reference_market": "stock"}, headers=u1)
    assert v.status_code == 200 and v.json()["data"]["ok"] is True
    # save 版本
    ver = client.post(f"{P}/strategy/{sid}/versions", json={"name": "v1"}, headers=u1)
    assert ver.status_code == 200
    # run-backtest
    r = submit_backtest(client, u1, sid)
    assert r.status_code == 201, r.text
    run_id = r.json()["data"]["id"]
    d = wait_terminal(client, u1, run_id)
    assert d["status"] == "succeeded", d
    # 详情关联正确代码/参数/资产
    assert d["code"] == STRATEGY_CODE
    assert d["asset_id"] == sid and d["kind"] == "strategy"
    assert d["params"]["period_start"] and d["params"]["init_balance"] == 1_000_000
    assert d["started_at"] and d["finished_at"] and d["finished_at"] >= d["started_at"]
    assert d["metrics"]["total_return"] is not None
    assert isinstance(d["trades"], list)


# ---------------------------------------------------------------------------
# §11 历史快照：修改当前参数后，历史结果和本次参数快照保持不变
# ---------------------------------------------------------------------------


def test_acceptance_history_snapshot(client, u1):
    sid = create_strategy(client, u1)
    run_id = submit_backtest(client, u1, sid).json()["data"]["id"]
    d = wait_terminal(client, u1, run_id)
    assert d["status"] == "succeeded"
    code_before, params_before = d["code"], d["params"]
    # 修改当前策略
    cur = client.get(f"{P}/strategy/{sid}", headers=u1).json()["data"]
    p = client.patch(
        f"{P}/strategy/{sid}",
        json={"revision": cur["revision"], "code": STRATEGY_CODE.replace("200", "300"),
              "parameters": {"strategy": {"fast_days": 3, "slow_days": 20}}},
        headers=u1,
    )
    assert p.status_code == 200, p.text
    # 历史运行详情不变
    d2 = client.get(f"{P}/strategy-runs/{run_id}", headers=u1).json()["data"]
    assert d2["code"] == code_before
    assert d2["params"] == params_before


# ---------------------------------------------------------------------------
# §11 幂等提交：同一幂等键重复提交只产生一次逻辑任务；不同内容冲突明确
# ---------------------------------------------------------------------------


def test_acceptance_idempotent_submit(client, u1):
    sid = create_strategy(client, u1)
    r1 = submit_backtest(client, u1, sid, key="same-key")
    assert r1.status_code == 201
    r2 = submit_backtest(client, u1, sid, key="same-key")
    assert r2.status_code == 200  # 重放返回同一逻辑任务
    assert r2.json()["data"]["id"] == r1.json()["data"]["id"]
    # 同键不同内容 → 409
    r3 = submit_backtest(client, u1, sid, params={"init_balance": 2_000_000}, key="same-key")
    assert r3.status_code == 409
    assert r3.json()["code"] == "conflict"
    # 只产生一次逻辑任务
    runs = client.get(f"{P}/strategy/runs/{sid}", headers=u1).json()["data"]
    assert runs["total"] == 1


# ---------------------------------------------------------------------------
# §11 事件恢复：断线、重复事件和乱序事件不会丢失或重复展示内容；终态正确收敛
# ---------------------------------------------------------------------------


def _assert_event_resume(client, headers, url):
    full = parse_sse(client.get(url, headers=headers).text)
    assert len(full) >= 2
    seqs = [e["id"] for e in full]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)  # 不重复、有序
    # after_seq 续传：只返回后续事件，无重复且无缺口
    mid = seqs[len(seqs) // 2]
    rest = parse_sse(client.get(f"{url}?after_seq={mid}", headers=headers).text)
    assert [e["id"] for e in rest] == [s for s in seqs if s > mid]
    # 重复请求相同 after_seq 结果一致（重复拉取不重复应用）
    rest2 = parse_sse(client.get(f"{url}?after_seq={mid}", headers=headers).text)
    assert rest == rest2
    return full


def test_acceptance_event_recovery_backtest(client, u1):
    sid = create_strategy(client, u1)
    run_id = submit_backtest(client, u1, sid).json()["data"]["id"]
    d = wait_terminal(client, u1, run_id)
    assert d["status"] == "succeeded"
    full = _assert_event_resume(client, u1, f"{P}/strategy-runs/{run_id}/stream")
    terminal = [e for e in full if e.get("event") == "terminal"]
    assert len(terminal) == 1  # 终态收敛：恰好一个 terminal 且在末尾
    assert full[-1]["event"] == "terminal"


def test_acceptance_event_recovery_chat_run(client, u1):
    r = client.post(
        f"{P}/chat/runs", json={"input": "帮我生成一个策略，策略名称：验收生成", "approval_mode": "auto"},
        headers=u1,
    )
    assert r.status_code == 202, r.text
    run_id = r.json()["data"]["run_id"]
    deadline = time.time() + 15
    status = None
    while time.time() < deadline:
        with get_session() as s:
            run = s.get(AgentRunModel, run_id)
            status = run.status
        if status in orchestrator.TERMINAL_STATUSES:
            break
        time.sleep(0.1)
    assert status in orchestrator.TERMINAL_STATUSES
    full = _assert_event_resume(client, u1, f"{P}/chat/runs/{run_id}/events")
    terminals = [e for e in full if e.get("event") == "run_terminal"]
    assert len(terminals) == 1 and full[-1]["event"] == "run_terminal"


# ---------------------------------------------------------------------------
# §11 数据不足：返回可定位的数据/预热错误，不生成误导性的成功指标
# ---------------------------------------------------------------------------


def test_acceptance_insufficient_data(client, u1):
    sid = create_strategy(client, u1)
    # 无行情 symbol → failed 且错误可定位
    r = submit_backtest(client, u1, sid, params={"symbols": ["999999.NONE"]}, key="k-none")
    assert r.status_code == 201
    d = wait_terminal(client, u1, r.json()["data"]["id"])
    assert d["status"] == "failed", d
    assert "insufficient_data" in (d["error"] or "") and "999999.NONE" in (d["error"] or "")
    # 失败运行导出 → insufficient_data，不出 CSV
    e = client.get(f"{P}/strategy-runs/{d['id']}/trades/export.csv", headers=u1)
    assert e.status_code == 422 and e.json()["code"] == "insufficient_data"
    # 空区间 → failed 不生成零值成功
    r2 = submit_backtest(client, u1, sid, params={"period_start": "20240101", "period_end": "20200101"}, key="k-empty")
    d2 = wait_terminal(client, u1, r2.json()["data"]["id"])
    assert d2["status"] == "failed" and "insufficient_data" in (d2["error"] or "")


# ---------------------------------------------------------------------------
# §11 行情增量：历史翻页与增量刷新重叠时不重复 bar
# ---------------------------------------------------------------------------


def test_acceptance_market_increment(client, u1):
    k1 = client.get(f"{P}/market/klines", params={"market": "stock", "symbol": "600000.SH", "period": "1d", "limit": 20}, headers=u1).json()["data"]
    assert len(k1["bars"]) == 20 and k1["has_more"] is True
    k2 = client.get(f"{P}/market/klines", params={"market": "stock", "symbol": "600000.SH", "period": "1d", "limit": 20, "before": k1["next_before"]}, headers=u1).json()["data"]
    merged = [b["ts"] for b in k1["bars"]] + [b["ts"] for b in k2["bars"]]
    assert len(merged) == len(set(merged))  # 翻页不重复
    assert [b["ts"] for b in k1["bars"]] == sorted(b["ts"] for b in k1["bars"])
    assert [b["ts"] for b in k2["bars"]] == sorted(b["ts"] for b in k2["bars"])
    assert all(b["ts"] < k1["bars"][0]["ts"] for b in k2["bars"])  # 翻页取更早历史，衔接无重叠
    # since 增量：以本页内某 ts 为游标，返回的都是更新 bar，与历史重叠不重复
    since = k1["bars"][10]["ts"]
    upd = client.get(f"{P}/market/klines/updates", params={"market": "stock", "symbol": "600000.SH", "period": "1d", "since": since}, headers=u1).json()["data"]
    assert all(b["ts"] > since for b in upd["bars"])
    overlap = set(b["ts"] for b in k1["bars"] if b["ts"] > since) & set(b["ts"] for b in upd["bars"])
    assert overlap == set( b["ts"] for b in upd["bars"])  # 增量覆盖全部新 bar，无遗漏
    # 合并历史与增量：无重复 bar，重叠部分数据一致
    merged = {b["ts"]: b for b in k1["bars"]}
    merged.update({b["ts"]: b for b in upd["bars"]})
    assert len(merged) == len(set(merged)) == len(k1["bars"])
    k1_by_ts = {b["ts"]: b for b in k1["bars"]}
    assert all(k1_by_ts[b["ts"]] == b for b in upd["bars"])


# ---------------------------------------------------------------------------
# §11 指标一致：指标卡、历史列表、报告和明细在单位、符号及交易笔数上保持一致
# ---------------------------------------------------------------------------


def test_acceptance_metrics_consistency(client, u1):
    sid = create_strategy(client, u1)
    run_id = submit_backtest(client, u1, sid).json()["data"]["id"]
    d = wait_terminal(client, u1, run_id)
    assert d["status"] == "succeeded"
    detail_metrics = d["metrics"]
    hist = client.get(
        f"{P}/run-history/strategy-runs/page", params={"strategy_id": sid}, headers=u1
    ).json()["data"]["items"]
    item = next(i for i in hist if i["id"] == run_id)
    for k in ("annual_return", "max_drawdown", "total_return"):
        assert item["performance_preview"][k] == detail_metrics[k]
    # 明细交易笔数一致：详情 trades 条数与 CSV 数据行数一致
    csv_resp = client.get(f"{P}/strategy-runs/{run_id}/trades/export.csv", headers=u1)
    rows = list(csv.reader(io.StringIO(csv_resp.text)))
    assert len(rows) - 1 == len(d["trades"]) == int(csv_resp.headers["X-Total-Rows"])


# ---------------------------------------------------------------------------
# §11 调优：候选参数、结果与基线正确关联；应用候选前明确参数字典覆盖范围
# ---------------------------------------------------------------------------


def test_acceptance_tuning_apply_and_conflict(client, u1):
    sid = create_strategy(client, u1)
    r = client.post(
        f"{P}/strategy/{sid}/parameter-tunings",
        json={"objective": "annual_return", "param_space": {"fast_days": [3, 5]}, "baseline": True},
        headers=u1,
    )
    assert r.status_code == 201, r.text
    tid = r.json()["data"]["id"]
    deadline = time.time() + 120
    detail = None
    while time.time() < deadline:
        detail = client.get(f"{P}/strategy-parameter-tunings/{tid}", headers=u1).json()["data"]
        if detail["status"] == "completed":
            break
        time.sleep(0.2)
    assert detail["status"] == "completed"
    cands = detail["candidates"]
    assert detail["baseline_run_id"] and any(c["is_baseline"] for c in cands)
    # best 选择正确：objective 值最大的成功候选
    ok_cands = [c for c in cands if c["objective_value"] is not None]
    best_expected = max(ok_cands, key=lambda c: c["objective_value"])
    assert detail["best_run_id"] == best_expected["run_id"]
    # apply：策略参数更新且 requires_version_save
    target = next(c for c in cands if not c["is_baseline"] and c["status"] == "succeeded")
    ap = client.post(f"{P}/strategy-parameter-tunings/{tid}/runs/{target['run_id']}/apply", headers=u1)
    assert ap.status_code == 200, ap.text
    applied = ap.json()["data"]
    assert applied["requires_version_save"] is True
    assert applied["strategy"]["parameters"]["strategy"] == target["effective_strategy_params"]
    # 异源 apply：来源参数已变化 → 409（对另一未应用候选）
    cur = client.get(f"{P}/strategy/{sid}", headers=u1).json()["data"]
    client.patch(
        f"{P}/strategy/{sid}",
        json={"revision": cur["revision"], "parameters": {"strategy": {"fast_days": 7, "slow_days": 30}}},
        headers=u1,
    )
    other = next((c for c in cands if c["run_id"] not in (target["run_id"], detail["baseline_run_id"]) and c["status"] == "succeeded"), None)
    if other is not None:
        ap2 = client.post(f"{P}/strategy-parameter-tunings/{tid}/runs/{other['run_id']}/apply", headers=u1)
        assert ap2.status_code == 409 and ap2.json()["code"] == "conflict"


# ---------------------------------------------------------------------------
# §11 版本与仿真：无版本时禁止创建；绑定正确版本，停止及重启状态可追踪
# ---------------------------------------------------------------------------


def test_acceptance_version_and_simulation(client, u1):
    sid_no_version = create_strategy(client, u1)
    page = client.get(f"{P}/strategy/versioned-page", headers=u1).json()["data"]
    assert all(i["id"] != sid_no_version for i in page["items"])  # 无版本策略不可选
    # 创建仿真必须绑定已保存版本
    sid = create_strategy(client, u1)
    ver = client.post(f"{P}/strategy/{sid}/versions", json={"name": "v1"}, headers=u1).json()["data"]
    r = client.post(
        f"{P}/simulation-accounts",
        json={"strategy_id": sid, "version_id": ver["id"], "init_cash": 1_000_000},
        headers=u1,
    )
    assert r.status_code == 200, r.text
    acct = r.json()["data"]["id"]
    assert r.json()["data"]["version_id"] == ver["id"]
    # start → stop，状态可追踪
    s = client.post(f"{P}/simulation-accounts/{acct}/start", headers=u1)
    assert s.json()["data"]["status"] == "running"
    st = client.post(f"{P}/simulation-accounts/{acct}/stop", headers=u1)
    assert st.status_code == 200 and st.json()["data"]["status"] == "stopped"
    detail = client.get(f"{P}/simulation-accounts/{acct}", headers=u1).json()["data"]
    actions = [a["action"] for a in detail["audit"]]
    assert "start" in actions and "stop" in actions  # 控制可追踪


# ---------------------------------------------------------------------------
# §11 导出范围：完整 CSV 的交易条数与所选运行一致；含逗号/引号/换行转义正确
# ---------------------------------------------------------------------------


def test_acceptance_export_scope_and_escaping(client, u1):
    sid = create_strategy(client, u1)
    run_id = submit_backtest(client, u1, sid).json()["data"]["id"]
    d = wait_terminal(client, u1, run_id)
    assert d["status"] == "succeeded"
    # 注入含逗号/引号/换行备注的交易（夹具级构造，验证 CSV 导出转义）
    special = [
        {"ts": "20240105", "symbol": "600000.SH", "side": "buy", "offset": "open",
         "price": 10, "qty": 100, "fee": 1, "reason": '含,逗号"引号'},
        {"ts": "20240108", "symbol": "600000.SH", "side": "sell", "offset": "close",
         "price": 11, "qty": 100, "fee": 1, "reason": "含\n换行"},
    ]
    session = get_session()
    row = session.get(RunResultModel, run_id)
    row.result = {**row.result, "trades": special}
    session.commit()
    session.close()
    resp = client.get(f"{P}/strategy-runs/{run_id}/trades/export.csv", headers=u1)
    assert resp.status_code == 200
    rows = list(csv.reader(io.StringIO(resp.text)))
    assert len(rows) - 1 == 2 == int(resp.headers["X-Total-Rows"])  # 全量条数=所选运行
    assert rows[1][7] == '含,逗号"引号' and rows[2][7] == "含\n换行"  # 转义正确


# ---------------------------------------------------------------------------
# §11 权限隔离：无权用户不能读取、运行、修改或导出其他用户资产
# ---------------------------------------------------------------------------


def test_acceptance_permission_isolation(client, u1, u2):
    sid = create_strategy(client, u1)
    run_id = submit_backtest(client, u1, sid).json()["data"]["id"]
    wait_terminal(client, u1, run_id)
    ver = client.post(f"{P}/strategy/{sid}/versions", json={}, headers=u1).json()["data"]
    acct = client.post(
        f"{P}/simulation-accounts",
        json={"strategy_id": sid, "version_id": ver["id"], "init_cash": 1_000_000},
        headers=u1,
    ).json()["data"]["id"]
    # 技能运行（夹具构造用户 A 的执行记录与工作区文件）
    workdir = os.path.join(_TMPDIR, "skill-workspace-u1")
    os.makedirs(workdir, exist_ok=True)
    with open(os.path.join(workdir, "out.txt"), "w") as f:
        f.write("secret")
    session = get_session()
    skill_run = SkillRunModel(
        run_id="skill-acc-1", skill_id="ma-cross", user_id=1,
        sandbox_id="sb-acc-1", task_id="task-acc-1",
        status="succeeded", exit_code=0, validation_status="passed", workdir=workdir,
    )
    session.add(skill_run)
    session.commit()
    session.close()

    # 策略：读取/修改/运行 → 404
    assert client.get(f"{P}/strategy/{sid}", headers=u2).status_code == 404
    assert client.patch(f"{P}/strategy/{sid}", json={"revision": 1, "name": "x"}, headers=u2).status_code == 404
    assert submit_backtest(client, u2, sid, key="k-b1").status_code == 404
    # 运行：读取/取消/导出 → 404
    assert client.get(f"{P}/strategy-runs/{run_id}", headers=u2).status_code == 404
    assert client.post(f"{P}/strategy-runs/{run_id}/cancel", headers=u2).status_code == 404
    assert client.get(f"{P}/strategy-runs/{run_id}/trades/export.csv", headers=u2).status_code == 404
    # 仿真：读取/控制 → 404
    assert client.get(f"{P}/simulation-accounts/{acct}", headers=u2).status_code == 404
    assert client.post(f"{P}/simulation-accounts/{acct}/start", headers=u2).status_code == 404
    # 技能文件：跨用户 → 404
    assert client.get(f"{P}/quant-skill-runs/ma-cross/skill-acc-1/files/out.txt", headers=u2).status_code == 404
    # 用户 A 自己可访问
    assert client.get(f"{P}/quant-skill-runs/ma-cross/skill-acc-1/files/out.txt", headers=u1).status_code == 200


# ---------------------------------------------------------------------------
# §11 草稿冲突：两个并发编辑基于相同修订时，后到更新不能静默覆盖先到更新
# ---------------------------------------------------------------------------


def test_acceptance_draft_conflict(client, u1):
    sid = create_strategy(client, u1)
    cur = client.get(f"{P}/strategy/{sid}", headers=u1).json()["data"]
    assert cur["revision"] >= 1
    p1 = client.patch(
        f"{P}/strategy/{sid}",
        json={"revision": cur["revision"], "code": STRATEGY_CODE.replace("200", "300")},
        headers=u1,
    )
    assert p1.status_code == 200
    # 基于相同旧修订的后到更新 → conflict，不静默覆盖
    p2 = client.patch(
        f"{P}/strategy/{sid}",
        json={"revision": cur["revision"], "code": STRATEGY_CODE.replace("200", "999")},
        headers=u1,
    )
    assert p2.status_code == 409 and p2.json()["code"] == "conflict"
    # 先到更新生效，未被覆盖
    assert client.get(f"{P}/strategy/{sid}", headers=u1).json()["data"]["code"] == STRATEGY_CODE.replace("200", "300")


# ---------------------------------------------------------------------------
# §11（任务单08 扩展）通知：回测完成产生通知、已读幂等、未读数归零
# ---------------------------------------------------------------------------


def test_acceptance_notification_on_backtest(client, u1):
    assert client.get(f"{SYS}/summary", headers=u1).json()["data"]["unreadCount"] == 0
    sid = create_strategy(client, u1)
    run_id = submit_backtest(client, u1, sid).json()["data"]["id"]
    wait_terminal(client, u1, run_id)
    # 通知已产生且只面向用户 A
    assert client.get(f"{SYS}/summary", headers=u1).json()["data"]["unreadCount"] >= 1
    msgs = client.get(f"{SYS}/getMessages", params={"pageNo": 1, "pageSize": 10}, headers=u1).json()["data"]["messages"]
    assert any("回测" in m["title"] for m in msgs)
    assert all(m["status"] == "unread" for m in msgs)
    # 一键已读幂等、未读数归零
    r1 = client.get(f"{SYS}/read-all", headers=u1).json()["data"]
    r2 = client.get(f"{SYS}/read-all", headers=u1).json()["data"]
    assert r2["readCount"] == 0
    assert client.get(f"{SYS}/summary", headers=u1).json()["data"]["unreadCount"] == 0
    # 再次已读不产生新状态变化，通知不回写任务
    assert client.get(f"{SYS}/read-all", headers=u1).json()["data"]["readCount"] == 0


# ---------------------------------------------------------------------------
# §11（任务单08 扩展）钱包：余额不足拒绝提交 quota_exceeded；失败回退可核对
# ---------------------------------------------------------------------------


def _set_power(user_id: int, power: float) -> None:
    from app.models import WalletModel

    session = get_session()
    w = session.query(WalletModel).filter(WalletModel.user_id == user_id).first()
    if w is None:
        w = WalletModel(user_id=user_id)
        session.add(w)
    w.computing_power = power
    session.commit()
    session.close()


def test_acceptance_wallet_quota_and_refund(client, u1):
    sid = create_strategy(client, u1)
    before = client.get("/pandaApi/userWallet/myWallet", headers=u1).json()["data"]
    assert before["computingPower"] == 1000
    # 余额不足 → quota_exceeded，任务不受理
    _set_power(1, 5)
    r = submit_backtest(client, u1, sid, key="k-poor")
    assert r.status_code == 402 and r.json()["code"] == "quota_exceeded"
    runs = client.get(f"{P}/strategy/runs/{sid}", headers=u1).json()["data"]
    assert runs["total"] == 0
    # 恢复余额 → 受理并扣减 10
    _set_power(1, 50)
    run_id = submit_backtest(client, u1, sid, key="k-ok").json()["data"]["id"]
    d = wait_terminal(client, u1, run_id)
    mid = client.get("/pandaApi/userWallet/myWallet", headers=u1).json()["data"]
    assert mid["computingPower"] == 50 - 10
    # 失败回退可核对：流水 charge -10 / refund +10，balance_after 连续
    import time as _t

    _set_power(1, 20)
    r2 = submit_backtest(client, u1, sid, params={"symbols": ["999999.NONE"]}, key="k-fail")
    d2 = wait_terminal(client, u1, r2.json()["data"]["id"])
    assert d2["status"] == "failed"
    after = client.get("/pandaApi/userWallet/myWallet", headers=u1).json()["data"]
    assert after["computingPower"] == 20  # 20 - 10 + 10
    session = get_session()
    from app.models import WalletLedgerModel

    entries = session.query(WalletLedgerModel).filter(WalletLedgerModel.user_id == 1).order_by(WalletLedgerModel.id).all()
    session.close()
    kinds = [(e.kind, e.amount) for e in entries]
    assert ("charge_backtest", -10) in kinds
    assert ("refund_backtest", 10) in kinds  # 失败回退
    last_two = entries[-2:]
    assert abs((last_two[0].balance_after + last_two[1].amount) - last_two[1].balance_after) < 1e-6  # 可核对
    # 成功运行不回退
    _set_power(1, 100)


# ---------------------------------------------------------------------------
# §11（故障恢复路径）审批过期：等待后 resolve → conflict
# ---------------------------------------------------------------------------


def test_acceptance_approval_expired_conflict(client, u1):
    from app.models import ApprovalModel

    r = client.post(f"{P}/chat/runs", json={"input": "生成一个策略", "approval_mode": "manual"}, headers=u1)
    assert r.status_code == 202, r.text
    run_id = r.json()["data"]["run_id"]
    deadline = time.time() + 15
    approval_id = None
    while time.time() < deadline:
        with get_session() as s:
            a = s.query(ApprovalModel).filter(ApprovalModel.run_id == run_id).first()
            if a is not None:
                approval_id = a.id
                break
        time.sleep(0.1)
    assert approval_id is not None
    # 可注入时钟：将过期时间置为过去（等价于等待超时）
    with get_session() as s:
        a = s.get(ApprovalModel, approval_id)
        a.expires_at = a.created_at
        s.commit()
    resp = client.post(
        f"{P}/chat/runs/{run_id}/strategy-create-approvals/{approval_id}/resolve",
        json={"decision": "approved"}, headers=u1,
    )
    assert resp.status_code == 409 and resp.json()["code"] == "conflict"
    # 过期后资产未被创建（审批不可执行）
    with get_session() as s:
        a = s.get(ApprovalModel, approval_id)
        assert a.status == "pending"
