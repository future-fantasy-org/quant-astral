"""QuantAstral FastAPI assembly."""
from __future__ import annotations

import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .core.envelope import ApiError, CODE_BAD_PARAM, api_error_handler, err_response, unhandled_error_handler
from .core.config import API_PREFIX
from .models.db import init_db


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(title="QuantAstral API", version="2.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["*"],
)

app.add_exception_handler(ApiError, api_error_handler)
app.add_exception_handler(Exception, unhandled_error_handler)


@app.exception_handler(RequestValidationError)
async def validation_handler(_r: Request, exc: RequestValidationError):
    return err_response(CODE_BAD_PARAM, f"请求参数错误: {exc.errors()[:3]}")


# ---- core domain routers ----
from .api import auth, factor, market, run_history, runs, simulation, strategy, system, trade, tuning  # noqa: E402

for router in (auth.router, strategy.router, factor.router, runs.router, tuning.router,
               run_history.router, simulation.router, market.router):
    app.include_router(router, prefix=API_PREFIX)

app.include_router(trade.router)  # carries its own /pandaApi/poc/trade prefix
app.include_router(system.router)  # carries systemMessage/wallet prefixes


# ---- teammate domains (chat / skill) — tolerated if not yet present ----
def _try_include(modname: str) -> None:
    try:
        module = __import__(f"app.api.{modname}", fromlist=["router"])
    except ImportError:
        return
    router = getattr(module, "router", None)
    if router is not None:
        app.include_router(router, prefix=API_PREFIX)


_try_include("chat")
_try_include("skill")


@app.get("/healthz")
def healthz():
    return JSONResponse({"status": "ok"})
