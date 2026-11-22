"""Simulation service :8105 — simulation accounts, state machine, trading data.

Owns two route groups:
  - /quantApi/agent_quant/api/simulation-accounts/**   (research-prefix style; gateway routes it here)
  - /quantApi/poc/trade/simulation-accounts/{id}/**    (trade data)
"""
from __future__ import annotations

from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError

from qalib.config import API_PREFIX, HOST, PORT_SIMULATION
from qalib.envelope import (CODE_BAD_PARAM, ApiError, api_error_handler, err_response,
                            unhandled_error_handler)

from .db import init_db


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(title="QuantAstral Simulation", lifespan=lifespan)
app.add_exception_handler(ApiError, api_error_handler)
app.add_exception_handler(Exception, unhandled_error_handler)


@app.exception_handler(RequestValidationError)
async def _ve(_r, exc: RequestValidationError):
    return err_response(CODE_BAD_PARAM, f"请求参数错误: {exc.errors()[:3]}")


from . import accounts_api, trade_api  # noqa: E402

app.include_router(accounts_api.router, prefix=API_PREFIX)
app.include_router(trade_api.router)  # carries its own /quantApi/poc/trade prefix


@app.get("/healthz")
def healthz():
    return {"status": "ok"}


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT_SIMULATION, log_level="warning")
