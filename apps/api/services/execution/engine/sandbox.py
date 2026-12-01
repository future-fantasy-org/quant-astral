"""Parent-side sandbox: spawn runner subprocess with resource limits and timeout."""
from __future__ import annotations

import json
import os
import resource
import subprocess
import sys
import tempfile
from pathlib import Path

from qalib.config import BASE_DIR
from qalib.envelope import ApiError, CODE_INTERNAL

RUNNER_TIMEOUT = 60  # seconds


def _limits():
    cpu = resource.RLIMIT_CPU
    resource.setrlimit(cpu, (15, 15))
    try:
        resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))
    except Exception:
        pass
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))


def _sandbox_env() -> dict:
    """Minimal child environment: no LLM keys, no secrets, no proxy hints.
    Only what a Python process needs to boot and import stdlib/qalib."""
    path = os.environ.get("PATH", "/usr/bin:/bin")
    return {
        "PATH": path,
        "PYTHONPATH": str(BASE_DIR),          # services.* imports for the runner module
        "PYTHONIOENCODING": "utf-8",
        "HOME": "/tmp",                       # stray file writes land in temp, not user home
        "TMPDIR": tempfile.gettempdir(),
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),  # no-op on posix, harmless
        "LC_ALL": "C.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "__SANDBOXED__": "1",
    }


def run_in_sandbox(job: dict) -> dict:
    base = BASE_DIR
    try:
        proc = subprocess.run(
            [sys.executable, "-m", "services.execution.engine.runner"],
            input=json.dumps(job, ensure_ascii=False, default=str),
            capture_output=True, text=True, timeout=RUNNER_TIMEOUT,
            cwd=str(base), env=_sandbox_env(), preexec_fn=_limits,
        )
    except subprocess.TimeoutExpired:
        raise ApiError(CODE_INTERNAL, "回测执行超时（CPU 限制 15s），请简化策略逻辑或缩短区间")
    if proc.returncode != 0 or not proc.stdout.strip():
        raise ApiError(CODE_INTERNAL, f"沙箱执行失败 (exit={proc.returncode}): {proc.stderr[-800:]}")
    try:
        out = json.loads(proc.stdout.strip().splitlines()[-1])
    except Exception:
        raise ApiError(CODE_INTERNAL, f"沙箱输出解析失败: {proc.stdout[-400:]}")
    if not out.get("ok"):
        raise ApiError(CODE_INTERNAL, f"用户代码执行错误: {out.get('error')}")
    return out["result"]
