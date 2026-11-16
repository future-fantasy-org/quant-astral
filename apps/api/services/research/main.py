"""Research service :8102 — users/JWT, assets, runs orchestration, tuning, history, notifications, wallet."""
from __future__ import annotations

from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError

from qalib.config import HOST, PORT_RESEARCH
from qalib.envelope import (CODE_BAD_PARAM, ApiError, api_error_handler, err_response,
                            unhandled_error_handler)

from .db import init_db


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(title="QuantAstral Research", lifespan=lifespan)
app.add_exception_handler(ApiError, api_error_handler)
app.add_exception_handler(Exception, unhandled_error_handler)


@app.exception_handler(RequestValidationError)
async def _ve(_r, exc: RequestValidationError):
    return err_response(CODE_BAD_PARAM, f"请求参数错误: {exc.errors()[:3]}")


from . import auth, factors, history, runs, strategies, system, tuning  # noqa: E402
from qalib.config import API_PREFIX  # noqa: E402

app.include_router(runs.router)                       # bare mount: /int/** callbacks (service-to-service)
app.include_router(auth.router, prefix=API_PREFIX)
app.include_router(strategies.router, prefix=API_PREFIX)
app.include_router(factors.router, prefix=API_PREFIX)
app.include_router(runs.router, prefix=API_PREFIX)    # /strategy-runs/**, /factor-runs/** via gateway
app.include_router(tuning.router, prefix=API_PREFIX)
app.include_router(history.router, prefix=API_PREFIX)
app.include_router(system.router)                     # systemMessage / userWallet full prefixes


@app.get("/healthz")
def healthz():
    return {"status": "ok"}


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT_RESEARCH, log_level="warning")
