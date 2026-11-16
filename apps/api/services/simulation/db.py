"""Simulation service database (owns sim.sqlite3)."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path

from qalib.config import SIM_DB
from qalib.db import Database

db = Database(SIM_DB)


def init_db() -> None:
    schema = (Path(__file__).parent / "schema.sql").read_text(encoding="utf-8")
    db.init(schema)


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str = "") -> str:
    return f"{prefix}{uuid.uuid4().hex[:20]}"


def j(obj) -> str:
    return json.dumps(obj, ensure_ascii=False)


def uj(s, default=None):
    if not s:
        return default
    try:
        return json.loads(s)
    except Exception:
        return default
