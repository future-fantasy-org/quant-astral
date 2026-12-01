"""agent service: conversations / LLM orchestration / approvals / QuantSkill on :8104."""
from __future__ import annotations

import uvicorn
from fastapi import FastAPI

from qalib.config import HOST, PORT_AGENT
from qalib.envelope import ApiError, api_error_handler, ok, unhandled_error_handler

from .chat import router as chat_router
from .db import init_chat_db
from .models_admin import router as models_admin_router
from .skills import router as skills_router

app = FastAPI(title="QuantAstral Agent Service", version="3.0")
app.add_exception_handler(ApiError, api_error_handler)
app.add_exception_handler(Exception, unhandled_error_handler)
app.include_router(chat_router)
app.include_router(models_admin_router)
app.include_router(skills_router)


@app.get("/healthz")
def healthz():
    return ok({"status": "up", "service": "agent"})


init_chat_db()

if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT_AGENT)
