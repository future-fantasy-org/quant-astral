"""QuantSkill API 契约测试：目录、执行、运行记录、文件下载（越权/穿越）、编排器联动。"""
import os
import tempfile
import time

import pytest

_TMPDIR = tempfile.mkdtemp(prefix="qa-skill-test-")
os.environ["QUANT_ASTRAL_DB"] = os.path.join(_TMPDIR, "test.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402

from app.core.auth import issue_token  # noqa: E402
from app.db import get_session, reset_db  # noqa: E402
from app.models import AgentRunModel, SkillRunModel  # noqa: E402
from app.services import orchestrator, skill_runner  # noqa: E402

P = "/pandaApi/agent_quant/api"
SANDBOX_ROOT = tempfile.mkdtemp(prefix="qa-skill-sandbox-")


@pytest.fixture()
def client():
    from app.main import create_app

    db_file = os.environ["QUANT_ASTRAL_DB"]
    if os.path.exists(db_file):
        os.remove(db_file)
    reset_db()
    orchestrator.execution_mode = "inline"
    with TestClient(create_app()) as c:
        yield c
    orchestrator.execution_mode = "thread"


@pytest.fixture()
def u1():
    return {"Authorization": f"Bearer {issue_token(1)}"}


@pytest.fixture()
def u2():
    return {"Authorization": f"Bearer {issue_token(2)}"}


def _new_conversation(client, headers):
    return client.post(f"{P}/chat/conversations", json={"title": "技能会话"}, headers=headers).json()["data"]["id"]


def _wait_terminal(client, headers, run_id, timeout=15):
    deadline = time.time() + timeout
    while time.time() < deadline:
        with get_session() as s:
            run = s.get(AgentRunModel, run_id)
            if run is not None and run.status in orchestrator.TERMINAL_STATUSES:
                return run
        time.sleep(0.05)
    raise AssertionError("agent run 未收敛")


class TestCatalog:
    def test_page_and_filter(self, client, u1):
        r = client.get(f"{P}/quant-skills", headers=u1)
        d = r.json()["data"]
        assert d["total"] == 5
        assert {"items", "total", "has_more", "next_offset"} <= set(d)
        ids = {i["id"] for i in d["items"]}
        assert {"market-risk-radar", "ma-cross", "rolling-beta", "pair-correlation", "money-crowding"} == ids

        r2 = client.get(f"{P}/quant-skills?q=beta", headers=u1).json()["data"]
        assert [i["id"] for i in r2["items"]] == ["rolling-beta"]
        r3 = client.get(f"{P}/quant-skills?q=风险", headers=u1).json()["data"]
        assert [i["id"] for i in r3["items"]] == ["market-risk-radar"]

    def test_pagination(self, client, u1):
        d = client.get(f"{P}/quant-skills?offset=0&limit=2", headers=u1).json()["data"]
        assert len(d["items"]) == 2 and d["has_more"] is True and d["next_offset"] == 2


class TestExecution:
    def _run_via_chat(self, client, u1, *, skill_id=None, text="跑一下"):
        cid = _new_conversation(client, u1)
        body: dict = {"input": text, "conversation_id": cid}
        if skill_id:
            body["skill_id"] = skill_id
        r = client.post(f"{P}/chat/runs", json=body, headers=u1)
        assert r.status_code == 202
        return cid, r.json()["data"]["run_id"]

    def test_chat_triggers_skill_run(self, client, u1):
        cid, agent_run_id = self._run_via_chat(client, u1, skill_id="market-risk-radar")
        _wait_terminal(client, u1, agent_run_id)
        page = client.get(
            f"{P}/quant-skill-runs/page?conversation_id={cid}", headers=u1
        ).json()["data"]
        assert page["total"] == 1
        item = page["items"][0]
        # 分层标识各自独立
        assert {"id", "run_id", "skill_id", "chat_run_id", "task_id", "sandbox_id"} <= set(item)
        assert item["skill_id"] == "market-risk-radar"
        assert item["chat_run_id"] == agent_run_id
        assert item["id"] != item["run_id"] != item["chat_run_id"] != item["task_id"]
        assert item["sandbox_id"].startswith("sandbox-")
        assert item["status"] == "completed"
        assert item["exit_code"] == 0
        assert item["validation_status"] == "passed"

    def test_slash_prefix_triggers(self, client, u1):
        cid, agent_run_id = self._run_via_chat(client, u1, text="/ma-cross 分析均线信号")
        _wait_terminal(client, u1, agent_run_id)
        page = client.get(f"{P}/quant-skill-runs/page?conversation_id={cid}", headers=u1).json()["data"]
        assert page["total"] == 1
        assert page["items"][0]["skill_id"] == "ma-cross"

    def test_all_builtin_scripts_execute(self, client, u1):
        for skill_id in ("rolling-beta", "pair-correlation", "money-crowding"):
            with get_session() as s:
                run = skill_runner.run_skill(
                    s, skill_id, user_id=1, root_dir=SANDBOX_ROOT
                )
                assert run.exit_code == 0, (skill_id, run.stderr)
                assert run.validation_status == "passed"
                assert any(a["kind"] == "generated" for a in run.artifacts)

    def test_bad_script_fails(self, client, u1):
        with get_session() as s:
            run = skill_runner.run_skill(
                s, "ma-cross", user_id=1,
                script_override="raise ValueError('故意失败')\n", root_dir=SANDBOX_ROOT,
            )
        assert run.exit_code != 0
        assert run.validation_status == "failed"
        assert run.status == "failed"

    def test_snapshot_fields(self, client, u1):
        cid, agent_run_id = self._run_via_chat(client, u1, skill_id="money-crowding")
        _wait_terminal(client, u1, agent_run_id)
        page = client.get(f"{P}/quant-skill-runs/page?conversation_id={cid}", headers=u1).json()["data"]
        run_id = page["items"][0]["run_id"]
        snap = client.get(f"{P}/quant-skill-runs/{run_id}", headers=u1).json()["data"]
        assert {"command", "stdout", "stderr", "artifacts", "validation_status", "exit_code", "status"} <= set(snap)
        assert "stdout_truncated" in snap and "artifacts_truncated" in snap
        assert snap["stdout"] != ""
        assert any(a["kind"] == "generated" for a in snap["artifacts"])
        for a in snap["artifacts"]:
            assert a["download_url"].startswith(f"/quant-skill-runs/{snap['skill_id']}/{run_id}/files/")
        assert snap["conversation_id"] == cid
        assert snap["chat_run_id"] == agent_run_id

    def test_events_and_card(self, client, u1):
        _, agent_run_id = self._run_via_chat(client, u1, skill_id="pair-correlation")
        run = _wait_terminal(client, u1, agent_run_id)
        types = {e["type"] for e in run.events}
        assert {"skill_run_created", "skill_run_terminal"} <= types
        def _card_data(e):
            d = e.get("data") or {}
            inner = d.get("data") or {}
            return inner if isinstance(inner, dict) else {}
        card = [e for e in run.events if e["type"] == "part_updated" and _card_data(e).get("command")]
        assert card, "结果卡片缺失"
        assert any(a["kind"] == "generated" for a in _card_data(card[0])["artifacts"])


class TestFileEndpoint:
    def _make_run(self, u1_headers, u2_headers):
        cid, agent_run_id = None, None
        with get_session() as s:
            run = skill_runner.run_skill(s, "market-risk-radar", user_id=1, root_dir=SANDBOX_ROOT)
            run_id = run.run_id
            artifacts = list(run.artifacts)
            gen = next(a["path"] for a in artifacts if a["kind"] == "generated")
        return run_id, gen

    def test_download_ok_and_content_match(self, client, u1):
        run_id, path = self._make_run(u1, None)
        r = client.get(f"{P}/quant-skill-runs/market-risk-radar/{run_id}/files/{path}", headers=u1)
        assert r.status_code == 200
        snap = client.get(f"{P}/quant-skill-runs/{run_id}", headers=u1).json()["data"]
        import pathlib

        workdir = pathlib.Path(snap["sandbox_id"])
        with get_session() as s:
            stored = s.query(SkillRunModel).filter(SkillRunModel.run_id == run_id).first()
            expect = pathlib.Path(stored.workdir, path).read_bytes()
        assert r.content == expect

    def test_cross_user_404(self, client, u1, u2):
        run_id, path = self._make_run(u1, u2)
        r = client.get(f"{P}/quant-skill-runs/market-risk-radar/{run_id}/files/{path}", headers=u2)
        assert r.status_code == 404

    def test_path_traversal_blocked(self, client, u1):
        run_id, _ = self._make_run(u1, None)
        r = client.get(
            f"{P}/quant-skill-runs/market-risk-radar/{run_id}/files/../../etc/passwd", headers=u1
        )
        assert r.status_code == 404
        # 绝对路径穿越同样拒绝
        r2 = client.get(
            f"{P}/quant-skill-runs/market-risk-radar/{run_id}/files/..%2F..%2F..%2Fetc%2Fpasswd", headers=u1
        )
        assert r2.status_code == 404

    def test_missing_file_404(self, client, u1):
        run_id, _ = self._make_run(u1, None)
        r = client.get(f"{P}/quant-skill-runs/market-risk-radar/{run_id}/files/no-such.csv", headers=u1)
        assert r.status_code == 404

    def test_unknown_run_404(self, client, u1):
        r = client.get(f"{P}/quant-skill-runs/market-risk-radar/nope/files/main.py", headers=u1)
        assert r.status_code == 404


class TestRunPage:
    def test_filter_by_conversation(self, client, u1):
        cid1, _ = TestExecution()._run_via_chat(client, u1, skill_id="market-risk-radar")
        cid2, _ = TestExecution()._run_via_chat(client, u1, skill_id="ma-cross")
        d1 = client.get(f"{P}/quant-skill-runs/page?conversation_id={cid1}", headers=u1).json()["data"]
        d2 = client.get(f"{P}/quant-skill-runs/page?conversation_id={cid2}", headers=u1).json()["data"]
        assert d1["total"] == 1 and d2["total"] == 1
        assert d1["items"][0]["skill_id"] == "market-risk-radar"
        d_all = client.get(f"{P}/quant-skill-runs/page", headers=u1).json()["data"]
        assert d_all["total"] == 2

    def test_isolated_by_user(self, client, u1, u2):
        cid, _ = TestExecution()._run_via_chat(client, u1, skill_id="ma-cross")
        d = client.get(f"{P}/quant-skill-runs/page?conversation_id={cid}", headers=u2).json()["data"]
        assert d["total"] == 0
