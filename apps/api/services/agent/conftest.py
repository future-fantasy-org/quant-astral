"""agent-service test config: marker registration + chat DB isolation."""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

os.environ.setdefault("QA_CHAT_DB", os.path.join(tempfile.mkdtemp(prefix="qa-agent-svc-"), "chat.sqlite3"))
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))


def pytest_addoption(parser):
    parser.addoption("--run-llm", action="store_true", default=False,
                     help="run real-LLM tests")


def pytest_configure(config):
    config.addinivalue_line("markers", "llm: real LLM API tests (run with --run-llm)")
