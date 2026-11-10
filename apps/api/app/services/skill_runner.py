"""技能执行器：受限子进程沙箱、执行快照、文件清单、冻结归档。

- 工作区 sandbox-{uuid}（临时目录），env 清空，超时 30s。
- stdout/stderr 超 4KB 截断并置 truncated 标志。
- 完成后扫描工作区生成文件清单（source=注入的脚本与数据，generated=脚本产物）。
- 校验输出文件存在且非空 → passed；exit_code≠0 → failed；否则 unknown。
- 执行终止后目录树只读（归档冻结）。
"""
from __future__ import annotations

import mimetypes
import os
import shutil
import subprocess
import sys
import tempfile
import uuid
from typing import Any

from sqlalchemy.orm import Session

from app.models import SkillRunModel, utcnow
from app.services.market_data import get_klines_period
from app.services.skills import build_data_context, render_script

MAX_OUTPUT_BYTES = 4096
MAX_ARTIFACTS = 200
TIMEOUT_SECONDS = 30
SOURCE_FILES = {"main.py", "data.json"}


def _truncate(text: str) -> tuple[str, bool]:
    raw = text.encode("utf-8")
    if len(raw) <= MAX_OUTPUT_BYTES:
        return text, False
    return raw[:MAX_OUTPUT_BYTES].decode("utf-8", errors="ignore") + "\n...[truncated]", True


def _data_context_json(skill_id: str) -> str:
    import json

    ctx = build_data_context(skill_id)
    series: dict[str, list[dict[str, Any]]] = {}
    for sym in ctx["symbols"]:
        series[sym] = get_klines_period("stock", sym, "1d")[-250:]
    return json.dumps({"series": series, "window": ctx["window"]}, ensure_ascii=False)


def _scan_artifacts(workdir: str) -> tuple[list[dict[str, Any]], bool]:
    artifacts: list[dict[str, Any]] = []
    truncated = False
    for root, _dirs, files in os.walk(workdir):
        for name in sorted(files):
            full = os.path.join(root, name)
            rel = os.path.relpath(full, workdir).replace(os.sep, "/")
            size = os.path.getsize(full)
            media = mimetypes.guess_type(name)[0] or "application/octet-stream"
            artifacts.append(
                {
                    "path": rel,
                    "size_bytes": size,
                    "media_type": media,
                    "kind": "source" if rel in SOURCE_FILES else "generated",
                }
            )
            if len(artifacts) >= MAX_ARTIFACTS:
                truncated = True
                return artifacts, truncated
    return artifacts, truncated


def _freeze(workdir: str) -> None:
    """执行终止后关闭写入：文件 0444、目录 0555。"""
    for root, dirs, files in os.walk(workdir):
        for d in dirs:
            os.chmod(os.path.join(root, d), 0o555)
        for f in files:
            os.chmod(os.path.join(root, f), 0o444)
    os.chmod(workdir, 0o555)


def validate_output(artifacts: list[dict[str, Any]], workdir: str, exit_code: int | None) -> str:
    if exit_code != 0:
        return "failed"
    for a in artifacts:
        if a["kind"] == "generated" and a["size_bytes"] > 0:
            full = os.path.join(workdir, a["path"])
            if os.path.exists(full) and os.path.getsize(full) > 0:
                return "passed"
    return "unknown"


def run_skill(
    session: Session,
    skill_id: str,
    *,
    user_id: int,
    conversation_id: int | None = None,
    chat_run_id: str | None = None,
    script_override: str | None = None,
    root_dir: str | None = None,
) -> SkillRunModel:
    """创建 SkillRun 并在受限子进程执行（同步，确定性）。"""
    sandbox_id = f"sandbox-{uuid.uuid4().hex[:12]}"
    run_id = uuid.uuid4().hex
    base = root_dir or tempfile.gettempdir()
    workdir = os.path.join(base, sandbox_id)
    os.makedirs(workdir, exist_ok=True)

    script = script_override if script_override is not None else render_script(skill_id)
    with open(os.path.join(workdir, "main.py"), "w", encoding="utf-8") as f:
        f.write(script)
    with open(os.path.join(workdir, "data.json"), "w", encoding="utf-8") as f:
        f.write(_data_context_json(skill_id))

    run = SkillRunModel(
        run_id=run_id,
        skill_id=skill_id,
        user_id=user_id,
        conversation_id=conversation_id,
        chat_run_id=chat_run_id,
        task_id=f"task-{uuid.uuid4().hex[:8]}",
        sandbox_id=sandbox_id,
        workdir=workdir,
        status="running",
        command=f"{os.path.basename(sys.executable)} main.py",
    )
    session.add(run)
    session.commit()

    timed_out = False
    try:
        from app.engine.sandbox_limits import SKILL_CPU_SECONDS, make_preexec_fn

        proc = subprocess.run(
            [sys.executable, "main.py"],
            cwd=workdir,
            env={},  # 环境清空：stdout/stderr 不含环境变量，且无网络/凭证注入
            capture_output=True,
            text=True,
            timeout=TIMEOUT_SECONDS,
            preexec_fn=make_preexec_fn(SKILL_CPU_SECONDS),
        )
        returncode, stdout_raw, stderr_raw = proc.returncode, proc.stdout or "", proc.stderr or ""
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        returncode = None
        stdout_raw = (exc.stdout or b"").decode("utf-8", errors="ignore") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        stderr_raw = (exc.stderr or b"").decode("utf-8", errors="ignore") if isinstance(exc.stderr, bytes) else (exc.stderr or "执行超时")

    stdout, stdout_tr = _truncate(stdout_raw)
    stderr, stderr_tr = _truncate(stderr_raw)
    artifacts, art_tr = _scan_artifacts(workdir)
    run.status = "timeout" if timed_out else ("completed" if returncode == 0 else "failed")
    run.exit_code = returncode
    run.stdout = stdout
    run.stderr = stderr
    run.stdout_truncated = stdout_tr
    run.stderr_truncated = stderr_tr
    run.artifacts = artifacts
    run.artifacts_truncated = art_tr
    run.validation_status = validate_output(artifacts, workdir, returncode)
    if timed_out:
        run.error = f"执行超时（>{TIMEOUT_SECONDS}s）"
    run.finished_at = utcnow()
    session.commit()

    _freeze(workdir)
    return run


def cleanup_workdir(run: SkillRunModel) -> None:
    """测试/运维清理（冻结目录可删）。"""
    if run.workdir and os.path.isdir(run.workdir):
        shutil.rmtree(run.workdir, ignore_errors=True)
