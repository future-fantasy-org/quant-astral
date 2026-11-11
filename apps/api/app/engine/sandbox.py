# 沙箱执行：subprocess + resource.setrlimit（CPU 10s、内存 256MB、fsize 8MB、进程数 1）
import json
import os
import resource
import subprocess
import sys
import threading
import time
from pathlib import Path

API_DIR = Path(__file__).resolve().parent.parent.parent  # apps/api
RUNNER = ["-m", "app.engine.runner"]
CPU_SECONDS = 10
MEMORY_MB = 256
TIMEOUT_SECONDS = 30


def _set_rlimits():
    """preexec_fn：在子进程内设置资源限制；逐项容错（macOS 不支持 RLIMIT_AS 等）。"""
    def _try(fn):
        try:
            fn()
        except (ValueError, OSError):
            pass

    if hasattr(resource, "RLIMIT_CPU"):
        _try(lambda: resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS)))
    if hasattr(resource, "RLIMIT_AS"):
        _try(lambda: resource.setrlimit(resource.RLIMIT_AS, (MEMORY_MB * 1024 * 1024,) * 2))
    if hasattr(resource, "RLIMIT_FSIZE"):
        _try(lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (8 * 1024 * 1024,) * 2))
    if hasattr(resource, "RLIMIT_NPROC"):
        _try(lambda: resource.setrlimit(resource.RLIMIT_NPROC, (64, 64)))


def run_job(job: dict, on_progress=None, cancel_event: threading.Event | None = None,
            timeout: int = TIMEOUT_SECONDS) -> dict:
    """在受限子进程中执行任务；返回 {result} / {error} / {data_insufficient} / {cancelled}。
    通过 watchdog 线程在阻塞读取期间也能响应取消与超时。"""
    import queue as _queue

    env = dict(os.environ)
    env.pop("LLM_API_KEY", None)  # 沙箱内不暴露凭据
    proc = subprocess.Popen(
        [sys.executable] + RUNNER,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        cwd=str(API_DIR), env=env, text=True, preexec_fn=_set_rlimits if os.name == "posix" else None)

    def _kill():
        if proc.poll() is None:
            proc.kill()

    lines: "queue.Queue[str]" = _queue.Queue()
    reader_error: list[str] = []

    def _reader():
        try:
            for line in proc.stdout:
                lines.put(line)
        except Exception as e:  # noqa: BLE001
            reader_error.append(str(e))
        finally:
            lines.put(None)  # EOF 哨兵

    reader = threading.Thread(target=_reader, daemon=True)
    reader.start()
    proc.stdin.write(json.dumps(job, ensure_ascii=False, default=str))
    proc.stdin.close()

    reason = None  # "cancelled" | "timeout"
    output_lines: list[dict] = []
    deadline = time.time() + timeout
    try:
        while True:
            try:
                line = lines.get(timeout=0.1)
            except _queue.Empty:
                if cancel_event is not None and cancel_event.is_set():
                    reason = "cancelled"
                    _kill()
                    break
                if time.time() > deadline and proc.poll() is None:
                    reason = "timeout"
                    _kill()
                    break
                if proc.poll() is not None and lines.empty():
                    break
                continue
            if line is None:
                break
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if "progress" in msg and on_progress:
                p = msg["progress"]
                on_progress(p.get("stage"), p.get("percent"), p.get("message"))
            else:
                output_lines.append(msg)
        code = proc.wait(timeout=5)
        if reason == "cancelled":
            return {"cancelled": True}
        if reason == "timeout":
            return {"error": "沙箱执行超时"}
        if output_lines:
            last = output_lines[-1]
            if "error" in last:
                return {"error": last["error"]}
            if "data_insufficient" in last:
                return {"data_insufficient": last["data_insufficient"]}
            return {"result": last.get("result")}
        stderr = proc.stderr.read() if proc.poll() is not None else ""
        if code != 0:
            return {"error": f"沙箱进程退出码 {code}: {stderr[:2000]}"}
        return {"error": "沙箱无输出"}
    finally:
        if proc.poll() is None:
            _kill()
