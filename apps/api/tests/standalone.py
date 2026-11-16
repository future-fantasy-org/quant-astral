"""Standalone app entry for the Agent domain: mounts chat + skill routers and minimal auth.

Used by tests when app/main.py (owned by backend-core) is not assembled yet, and for
manual demo: `.venv/bin/python -m tests.standalone` then visit http://127.0.0.1:8100/docs
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import Body, FastAPI  # noqa: E402

from app.api import chat, skill  # noqa: E402
from app.core.auth import UserDep, hash_password, issue_token, verify_password  # noqa: E402
from app.core.config import API_PREFIX  # noqa: E402
from app.core.envelope import ApiError, api_error_handler, ok, unhandled_error_handler  # noqa: E402
from app.models import db as models_db  # noqa: E402
from app.models.db import db  # noqa: E402
from app.services.runs_service import new_id, now  # noqa: E402


def create_app() -> FastAPI:
    app = FastAPI(title="QuantAstral Agent-Domain Standalone")
    app.add_exception_handler(ApiError, api_error_handler)
    app.add_exception_handler(Exception, unhandled_error_handler)
    app.include_router(chat.router, prefix=API_PREFIX)
    app.include_router(skill.router, prefix=API_PREFIX)

    @app.get("/healthz")
    def healthz():
        return ok({"status": "up", "domain": "agent"})

    @app.post(API_PREFIX + "/auth/register")
    def register(body: dict = Body(...)):
        username, password = str(body.get("username") or ""), str(body.get("password") or "")
        if not username or not password:
            raise ApiError(40001, "username/password 不能为空")
        if db.one("SELECT id FROM users WHERE username=?", (username,)):
            raise ApiError(40901, "用户名已存在")
        uid = new_id("u")
        import secrets
        token = "qa_" + secrets.token_hex(20)
        with db.tx() as conn:
            conn.execute("INSERT INTO users(id, username, password, created_at) VALUES(?,?,?,?)",
                         (uid, username, hash_password(password), now()))
            conn.execute("INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (uid, now()))
            # local insert: core.auth.issue_token omits tokens.created_at (NOT NULL)
            conn.execute("INSERT INTO tokens(token, user_id, created_at) VALUES(?,?,?)", (token, uid, now()))
        return ok({"token": token, "user": {"id": uid, "username": username}})

    @app.post(API_PREFIX + "/auth/login")
    def login(body: dict = Body(...)):
        username, password = str(body.get("username") or ""), str(body.get("password") or "")
        row = db.one("SELECT * FROM users WHERE username=?", (username,))
        if not row or not verify_password(password, row["password"]):
            raise ApiError(40101, "用户名或密码错误")
        import secrets
        token = "qa_" + secrets.token_hex(20)
        with db.tx() as conn:
            conn.execute("INSERT INTO tokens(token, user_id, created_at) VALUES(?,?,?)", (token, row["id"], now()))
        return ok({"token": token, "user": {"id": row["id"], "username": row["username"]}})

    @app.get(API_PREFIX + "/whoami")
    def whoami(user: dict = UserDep):
        return ok(user)

    models_db.init_db()
    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8100)
