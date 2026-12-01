#!/usr/bin/env python
"""Start all QuantAstral v3 services (dev orchestrator)."""
from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
SERVICES = ["iam", "market", "research", "execution", "agent", "simulation", "gateway"]
PORTS = {"iam": 8106, "market": 8101, "research": 8102, "execution": 8103, "agent": 8104, "simulation": 8105, "gateway": 8000}

import httpx


def alive(port: int) -> bool:
    try:
        with httpx.Client(timeout=1.0) as c:
            return c.get(f"http://127.0.0.1:{port}/healthz").status_code == 200
    except Exception:
        return False


def main() -> None:
    (BASE / ".logs").mkdir(parents=True, exist_ok=True)
    procs: list[tuple[str, subprocess.Popen]] = []
    for name in SERVICES:
        env = dict(os.environ)
        log = open(BASE / f".logs/{name}.log", "a")
        p = subprocess.Popen([sys.executable, "-m", f"services.{name}.main"],
                             cwd=str(BASE), stdout=log, stderr=subprocess.STDOUT, env=env)
        procs.append((name, p))
        print(f"[dev] started {name} (pid {p.pid}, port {PORTS[name]})", flush=True)
        for _ in range(60):
            if alive(PORTS[name]):
                break
            if p.poll() is not None:
                print(f"[dev] {name} exited early — see .logs/{name}.log", flush=True)
                break
            time.sleep(0.5)

    def shutdown(*_):
        print("\n[dev] stopping all services...", flush=True)
        for name, p in procs:
            if p.poll() is None:
                p.terminate()
        for name, p in procs:
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()
        sys.exit(0)

    signal.signal(signal.SIGINT, shutdown)
    signal.signal(signal.SIGTERM, shutdown)
    print("[dev] all services up. gateway: http://127.0.0.1:8000/healthz", flush=True)
    try:
        for name, p in procs:
            p.wait()
    except KeyboardInterrupt:
        shutdown()


if __name__ == "__main__":
    main()
