# 应用装配：统一前缀 /pandaApi/agent_quant/api、信封中间件、异常处理、启动建表+种子
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from .core import auth, envelope
from .core.errors import ApiError, ERROR_CODES
from .models.db import db, now_iso

logger = logging.getLogger("quant-astral")


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_schema()
    auth.seed_demo_user()
    _seed_static()
    yield


def _seed_static():
    """静态种子：演示技能目录等（幂等）。"""
    from .models.db import new_id
    if not db.one("SELECT id FROM skill_runs LIMIT 1"):
        pass  # 技能目录为代码常量，无需入库


def create_app() -> FastAPI:
    app = FastAPI(title="quant-astral api", lifespan=lifespan)
    app.add_middleware(envelope.EnvelopeMiddleware)

    @app.exception_handler(ApiError)
    async def api_error_handler(request: Request, exc: ApiError):
        return JSONResponse(status_code=exc.http_status,
                            content=envelope.error_body(exc.code, exc.message, exc.data))

    @app.exception_handler(RequestValidationError)
    async def validation_handler(request: Request, exc: RequestValidationError):
        return JSONResponse(status_code=400, content=envelope.error_body(40001, "参数错误", {"errors": exc.errors()}))

    @app.exception_handler(StarletteHTTPException)
    async def http_error_handler(request: Request, exc: StarletteHTTPException):
        code = {401: 40101, 403: 40301, 404: 40401, 405: 40001, 409: 40901}.get(exc.status_code, 40001)
        return JSONResponse(status_code=exc.status_code, content=envelope.error_body(code, str(exc.detail)))

    @app.exception_handler(Exception)
    async def unhandled_handler(request: Request, exc: Exception):
        logger.exception("未处理异常: %s", exc)
        return JSONResponse(status_code=500, content=envelope.error_body(50001, "服务内部错误"))

    @app.get("/healthz")
    def healthz():
        return {"status": "ok", "data_version": "SYNTHETIC-v2"}

    from .api import auth as auth_api
    from .api import strategy as strategy_api
    from .api import factor as factor_api
    from .api import runs as runs_api
    from .api import chat as chat_api
    from .api import tuning as tuning_api
    from .api import simulation as sim_api
    from .api import market as market_api
    from .api import skill as skill_api
    from .api import system as system_api
    app.include_router(auth_api.router, prefix="/pandaApi/agent_quant/api")
    # 注意注册顺序：/strategy/versioned-page 等固定路径必须先于 /strategy/{id} 参数路由
    app.include_router(sim_api.router, prefix="/pandaApi/agent_quant/api")
    app.include_router(runs_api.router, prefix="/pandaApi/agent_quant/api")
    app.include_router(strategy_api.router, prefix="/pandaApi/agent_quant/api")
    app.include_router(factor_api.router, prefix="/pandaApi/agent_quant/api")
    app.include_router(chat_api.router, prefix="/pandaApi/agent_quant/api")
    app.include_router(tuning_api.router, prefix="/pandaApi/agent_quant/api")
    app.include_router(tuning_api.history, prefix="/pandaApi/agent_quant/api")
    app.include_router(sim_api.trade, prefix="/pandaApi")  # trade 路由自带 /poc/trade 前缀
    app.include_router(market_api.router, prefix="/pandaApi/agent_quant/api")
    app.include_router(skill_api.router, prefix="/pandaApi/agent_quant/api")
    app.include_router(system_api.system, prefix="/pandaApi")
    app.include_router(system_api.wallet_router, prefix="/pandaApi")

    return app


app = create_app()
