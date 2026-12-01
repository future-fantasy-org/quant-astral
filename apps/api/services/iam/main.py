"""IAM service :8106 — users, roles, menu permissions, model authorizations, audit log."""
from __future__ import annotations

from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError

from qalib.config import API_PREFIX, HOST, PORT_IAM
from qalib.envelope import (
    CODE_BAD_PARAM,
    ApiError,
    api_error_handler,
    err_response,
    unhandled_error_handler,
)

from .db import init_db
from .routes import router


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(title="QuantAstral IAM", lifespan=lifespan)
app.add_exception_handler(ApiError, api_error_handler)
app.add_exception_handler(Exception, unhandled_error_handler)


@app.exception_handler(RequestValidationError)
async def _ve(_r, exc: RequestValidationError):
    return err_response(CODE_BAD_PARAM, f"请求参数错误: {exc.errors()[:3]}")


app.include_router(router, prefix=API_PREFIX)


@app.get("/healthz")
def healthz():
    return {"ok": True, "service": "iam"}


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT_IAM)
