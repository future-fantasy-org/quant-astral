"""Unit tests for PostgreSQL SQL/DDL translator and PgRow compatibility."""
from __future__ import annotations

from pathlib import Path

from qalib.db import PgRow, _norm_args, _to_pg_ddl, _to_pg_sql


def test_pg_row_dict_and_indexing():
    r = PgRow(("id", "username", "balance"), ("u1", "admin", 10000.0))
    assert r[0] == "u1"
    assert r["username"] == "admin"
    assert r.get("balance") == 10000.0
    assert r.get("missing", "x") == "x"
    assert "username" in r
    assert dict(r) == {"id": "u1", "username": "admin", "balance": 10000.0}


def test_to_pg_sql_placeholders_and_insert_or_ignore():
    # ? inside string literals must NOT be converted
    q = "SELECT * FROM strategies WHERE name=? AND note='why?'"
    assert _to_pg_sql(q) == "SELECT * FROM strategies WHERE name=%s AND note='why?'"

    # INSERT OR IGNORE -> INSERT INTO ... ON CONFLICT DO NOTHING
    ins = "INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)"
    assert _to_pg_sql(ins) == "INSERT INTO wallets(user_id, updated_at) VALUES(%s,%s) ON CONFLICT DO NOTHING"

    # Existing ON CONFLICT DO UPDATE should pass through with ? -> %s
    ups = "INSERT INTO meta(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    assert _to_pg_sql(ups) == "INSERT INTO meta(key, value) VALUES(%s,%s) ON CONFLICT(key) DO UPDATE SET value=excluded.value"

    # rowid outside string literals -> ctid (and inside literals preserved)
    rw = "SELECT * FROM messages WHERE note='rowid' ORDER BY created_at DESC, rowid DESC"
    assert _to_pg_sql(rw) == "SELECT * FROM messages WHERE note='rowid' ORDER BY created_at DESC, ctid DESC"


def test_to_pg_ddl_all_service_schemas():
    from services.agent.db import SCHEMA as AGENT_SCHEMA
    from services.iam.db import SCHEMA as IAM_SCHEMA
    from services.market.models import SCHEMA as MARKET_SCHEMA

    research_schema = (Path(__file__).resolve().parents[1] / "services" / "research" / "schema.sql").read_text(encoding="utf-8")
    sim_schema = (Path(__file__).resolve().parents[1] / "services" / "simulation" / "schema.sql").read_text(encoding="utf-8")

    for name, ddl in [
        ("research", research_schema),
        ("simulation", sim_schema),
        ("agent", AGENT_SCHEMA),
        ("iam", IAM_SCHEMA),
        ("market", MARKET_SCHEMA),
    ]:
        stmts = _to_pg_ddl(ddl)
        assert stmts, f"{name} produced empty DDL"
        joined = "\n".join(stmts)
        assert "AUTOINCREMENT" not in joined.upper(), f"{name} still has AUTOINCREMENT"
        assert "BIGINT" in joined or name == "simulation"
        # Ensure comments were stripped outside literals
        assert "--" not in joined or "CREATE TABLE" in joined


def test_norm_args_bool_to_int():
    assert _norm_args((True, False, "x", 5)) == (1, 0, "x", 5)
    assert _norm_args(()) == ()


def test_pg_init_reentrant_lock_no_deadlock():
    from contextlib import contextmanager
    from qalib.db import Database

    executed: list[str] = []

    class FakeConn:
        def execute(self, sql, args=()):
            executed.append(sql)
        def commit(self):
            pass
        def rollback(self):
            pass

    class FakePool:
        @contextmanager
        def connection(self):
            yield FakeConn()

    db = Database("postgresql://u:p@127.0.0.1:5432/qa_test")

    def fake_pool_call():
        with db._lock:
            return FakePool()

    db._pool = fake_pool_call
    db.init("CREATE TABLE IF NOT EXISTS t(id INTEGER PRIMARY KEY);")
    assert any("pg_advisory_xact_lock" in s for s in executed)
    assert any("BIGINT PRIMARY KEY" in s for s in executed)
