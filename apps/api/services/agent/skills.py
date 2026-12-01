"""agent service: QuantSkill catalog + sandboxed subprocess execution + routes (contract §7.2)."""
from __future__ import annotations

import json
import resource
import subprocess
import sys
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Body, Depends

from qalib import config
from qalib.envelope import ApiError, CODE_NOT_FOUND, ok, page
from qalib.jwt_auth import current_user

from .chat import PREFIX, UserDep, link_artifact
from .db import db, new_id, now

SKILL_TIMEOUT = 30  # seconds
CPU_LIMIT = 10
MEM_LIMIT = 256 * 1024 * 1024

_MEDIA_TYPES = {
    ".md": "text/markdown", ".json": "application/json", ".csv": "text/csv",
    ".txt": "text/plain", ".png": "image/png", ".html": "text/html",
}

# sandbox runner: feeds inputs + a market_data bridge backed by the market service.
# the bridge has a hard timeout and degrades to [] on failure (skills mark missing data).
_RUNNER = '''"""Skill sandbox runner: inputs + market_data bridge (market service over HTTP)."""
import json, sys, urllib.request, urllib.parse

MARKET_URL = __import__("os").environ.get("QA_MARKET_URL", "http://127.0.0.1:8101")
INTERNAL_TOKEN = __import__("os").environ.get("QA_INTERNAL_TOKEN", "")
SKILL_USER_ID = __import__("os").environ.get("QA_SKILL_USER_ID", "skill-runner")

def _klines(symbol, limit):
    for market in ("stock", "futures", "index"):
        url = (MARKET_URL + "/quantApi/agent_quant/api/market/klines?"
               + urllib.parse.urlencode({"market": market, "symbol": symbol, "period": "1d", "limit": limit}))
        req = urllib.request.Request(url, headers={
            "X-Internal-Token": INTERNAL_TOKEN,
            "X-User-Id": SKILL_USER_ID,
            "X-Username": "skill",
        })
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                body = json.loads(resp.read().decode())
            if body.get("code") == 0:
                bars = (body.get("data") or {}).get("bars") or []
                if bars:
                    return [{"ts": b["ts"], "o": b["o"], "h": b["h"], "l": b["l"], "c": b["c"], "v": b["v"]} for b in bars]
        except Exception:
            continue
    return []

class MarketData:
    def daily(self, symbol, n=60):
        try:
            return _klines(symbol, int(n))
        except Exception:
            return []

def main():
    payload = json.load(sys.stdin)
    inputs = payload.get("inputs") or {}
    with open("skill_script.py", "r", encoding="utf-8") as f:
        src = f.read()
    ns = {"__name__": "__main__"}
    exec(compile(src, "skill_script.py", "exec"), ns)
    run = ns.get("run")
    if run is None:
        print(json.dumps({"error": "skill script must define run(inputs, market_data)"}))
        sys.exit(3)
    result = run(inputs, MarketData())
    print(json.dumps(result, ensure_ascii=False, default=str))

main()
'''


def _skill_dict(row) -> dict:
    return {"id": row["id"], "name": row["name"], "description": row["description"],
            "category": row["category"], "inputs": json.loads(row["inputs"] or "[]")}


def list_skills(q: str = "", offset: int = 0, limit: int = 20) -> dict:
    where, args = "1=1", []
    if q:
        where += " AND (id LIKE ? OR name LIKE ? OR description LIKE ?)"
        args += [f"%{q}%"] * 3
    total = db.val(f"SELECT COUNT(*) FROM skills WHERE {where}", tuple(args))
    rows = db.all(f"SELECT * FROM skills WHERE {where} ORDER BY id LIMIT ? OFFSET ?",
                  tuple(args) + (limit, offset))
    return page([_skill_dict(r) for r in rows], total, offset, limit)


# ---------------------------------------------------------------- execution

def _limits():
    resource.setrlimit(resource.RLIMIT_CPU, (CPU_LIMIT, CPU_LIMIT))
    try:
        resource.setrlimit(resource.RLIMIT_AS, (MEM_LIMIT, MEM_LIMIT))
    except Exception:
        pass
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))


def _scan_artifacts(workspace: Path, skill_id: str, run_token: str) -> list[dict]:
    out = []
    for p in sorted(workspace.rglob("*")):
        if not p.is_file() or p.name in ("qa_runner.py", "skill_inputs.json"):
            continue
        rel = p.relative_to(workspace).as_posix()
        out.append({
            "path": rel,
            "size_bytes": p.stat().st_size,
            "media_type": _MEDIA_TYPES.get(p.suffix.lower(), "application/octet-stream"),
            "kind": "source" if p.name == "skill_script.py" else "generated",
            "download_url": f"{config.API_PREFIX}/quant-skill-runs/{skill_id}/{run_token}/files/{rel}",
        })
    return out


def _render_report(skill_name: str, status: str, exit_code: Optional[int], result) -> str:
    try:
        result_text = json.dumps(result, ensure_ascii=False, indent=2, default=str)
    except Exception:
        result_text = str(result)
    if len(result_text) > 8000:
        result_text = result_text[:8000] + "\n... (截断)"
    return f"# {skill_name} 执行报告\n\n- 状态：{status}（exit={exit_code}）\n- 生成时间：{now()}\n\n## 结果\n\n```json\n{result_text}\n```\n"


def execute_skill(user: dict, skill_id: str, conversation_id: Optional[str] = None,
                  chat_run_id: Optional[str] = None, inputs: Optional[dict] = None) -> dict:
    row = db.one("SELECT * FROM skills WHERE id=?", (skill_id,))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "技能不存在")
    srun_id = new_id("sr")
    run_token = new_id("sk")
    workspace = config.SKILL_WORKSPACES / run_token
    workspace.mkdir(parents=True, exist_ok=True)
    command = f"{sys.executable} qa_runner.py"
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO skill_runs(id, run_id, skill_id, conversation_id, chat_run_id, task_id, sandbox_id, user_id, status, command, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (srun_id, run_token, skill_id, conversation_id, chat_run_id, srun_id, run_token, user["id"], "running", command, now()),
        )
    try:
        (workspace / "qa_runner.py").write_text(_RUNNER, encoding="utf-8")
        (workspace / "skill_script.py").write_text(row["script"], encoding="utf-8")
        (workspace / "skill_inputs.json").write_text(json.dumps({"inputs": inputs or {}}, ensure_ascii=False), encoding="utf-8")
        import os
        env = dict(os.environ)
        env["QA_MARKET_URL"] = config.svc_url(config.PORT_MARKET)
        env["QA_INTERNAL_TOKEN"] = config.INTERNAL_TOKEN
        env["QA_SKILL_USER_ID"] = str(user.get("id") or "skill-runner")
        proc = subprocess.run(
            [sys.executable, "qa_runner.py"],
            input=json.dumps({"inputs": inputs or {}}), capture_output=True, text=True,
            cwd=str(workspace), env=env, timeout=SKILL_TIMEOUT, preexec_fn=_limits,
        )
        stdout, stderr, exit_code = proc.stdout, proc.stderr, proc.returncode
        status = "succeeded" if exit_code == 0 else "failed"
    except subprocess.TimeoutExpired:
        stdout, stderr, exit_code, status = "", "技能执行超时（30s）", None, "failed"
    except Exception as e:
        stdout, stderr, exit_code, status = "", f"{type(e).__name__}: {e}", None, "failed"

    result = None
    try:
        result = json.loads(stdout.strip().splitlines()[-1])
        validation_status = "passed"
    except Exception:
        validation_status = "unknown"
    (workspace / "report.md").write_text(
        _render_report(row["name"], status, exit_code,
                       result if result is not None else {"stdout": stdout[-2000:], "stderr": stderr[-1000:]}),
        encoding="utf-8")
    artifacts = _scan_artifacts(workspace, skill_id, run_token)
    with db.tx() as conn:
        conn.execute(
            "UPDATE skill_runs SET status=?, exit_code=?, validation_status=?, stdout=?, stderr=?, artifacts=?, error=?, finished_at=? WHERE id=?",
            (status, exit_code, validation_status, stdout[-20000:], stderr[-4000:], json.dumps(artifacts, ensure_ascii=False),
             None if status == "succeeded" else (stderr[-500:] or "unknown error"), now(), srun_id),
        )
    summary = f"技能「{row['name']}」执行{'完成' if status == 'succeeded' else '失败'}（exit={exit_code}，校验 {validation_status}，产物 {len(artifacts)} 个）"
    return {"status": status, "summary": summary,
            "skill_run_detail": skill_run_dict(db.one("SELECT * FROM skill_runs WHERE id=?", (srun_id,)))}


def skill_run_dict(row) -> dict:
    return {
        "id": row["id"], "run_id": row["run_id"], "skill_id": row["skill_id"],
        "conversation_id": row["conversation_id"], "chat_run_id": row["chat_run_id"],
        "task_id": row["task_id"], "sandbox_id": row["sandbox_id"], "status": row["status"],
        "exit_code": row["exit_code"], "validation_status": row["validation_status"],
        "command": row["command"], "stdout": row["stdout"], "stderr": row["stderr"],
        "artifacts": json.loads(row["artifacts"] or "[]"), "error": row["error"],
        "created_at": row["created_at"], "finished_at": row["finished_at"],
    }


def get_skill_run(user_id: str, srun_id: str):
    row = db.one("SELECT * FROM skill_runs WHERE id=? AND user_id=?", (srun_id, user_id))
    if not row:
        row = db.one("SELECT * FROM skill_runs WHERE run_id=? AND user_id=?", (srun_id, user_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "技能运行记录不存在")
    return row


def list_skill_runs(user_id: str, conversation_id: Optional[str], offset: int, limit: int) -> dict:
    where, args = "user_id=?", [user_id]
    if conversation_id:
        where += " AND conversation_id=?"
        args.append(conversation_id)
    total = db.val(f"SELECT COUNT(*) FROM skill_runs WHERE {where}", tuple(args))
    rows = db.all(f"SELECT * FROM skill_runs WHERE {where} ORDER BY created_at DESC LIMIT ? OFFSET ?",
                  tuple(args) + (limit, offset))
    return page([skill_run_dict(r) for r in rows], total, offset, limit)


def get_skill_file(user_id: str, skill_id: str, run_token: str, rel_path: str):
    from fastapi.responses import FileResponse
    row = db.one("SELECT * FROM skill_runs WHERE run_id=? AND user_id=? AND skill_id=?", (run_token, user_id, skill_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "技能运行记录不存在")
    workspace = (config.SKILL_WORKSPACES / run_token).resolve()
    target = (workspace / rel_path).resolve()
    if not str(target).startswith(str(workspace) + "/") or not target.is_file():
        raise ApiError(CODE_NOT_FOUND, "文件不存在或路径越权")
    media = _MEDIA_TYPES.get(target.suffix.lower(), "application/octet-stream")
    return FileResponse(target, media_type=media, filename=target.name)


# ==================================================================== HTTP routes

router = APIRouter()


@router.get(PREFIX + "/quant-skills")
def r_list_skills(user: dict = UserDep, q: str = "", offset: int = 0, limit: int = 20):
    return ok(list_skills(q=q, offset=offset, limit=min(limit, 100)))


@router.get(PREFIX + "/quant-skill-runs/page")
def r_list_skill_runs(user: dict = UserDep, conversation_id: Optional[str] = None,
                      offset: int = 0, limit: int = 20):
    return ok(list_skill_runs(user["id"], conversation_id, offset, min(limit, 100)))


@router.get(PREFIX + "/quant-skill-runs/{srun_id}")
def r_get_skill_run(srun_id: str, user: dict = UserDep):
    return ok(skill_run_dict(get_skill_run(user["id"], srun_id)))


@router.get(PREFIX + "/quant-skill-runs/{skill_id}/{run_token}/files/{rel_path:path}")
def r_get_skill_file(skill_id: str, run_token: str, rel_path: str, user: dict = UserDep):
    return get_skill_file(user["id"], skill_id, run_token, rel_path)
