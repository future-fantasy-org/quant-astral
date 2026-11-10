"""FastAPI 应用装配：统一前缀、错误包装、追踪、鉴权示例路由。"""
from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.core.auth import require_user
from app.core.envelope import ApiError, error_response, ok, trace_middleware

API_PREFIX = "/pandaApi/agent_quant/api"


def create_app() -> FastAPI:
    app = FastAPI(title="quant-astral API", version="0.1.0")

    @app.middleware("http")
    async def _trace(request: Request, call_next):
        return await trace_middleware(request, call_next)

    @app.exception_handler(ApiError)
    async def _api_error(request: Request, exc: ApiError):
        return error_response(exc)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError):
        return error_response(
            ApiError("invalid_param", f"参数错误: {exc.errors()[:3]}")
        )

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception):
        return error_response(ApiError("unavailable", f"服务内部错误: {exc}"))

    @app.get(f"{API_PREFIX}/health")
    async def health():
        return ok({"status": "up"})

    @app.get(f"{API_PREFIX}/secure/ping")
    async def secure_ping(user_id: int = Depends_dep(require_user)):
        return ok({"user_id": user_id})

    # 后续切片在此注册资源路由。
    from app.api.routes_auth import router as auth_router  # noqa: F401
    from app.api.routes_assets import router as assets_router  # noqa: F401
    from app.api.routes_factors import router as factors_router  # noqa: F401
    from app.api.routes_runs import router as runs_router  # noqa: F401
    from app.api.routes_chat import router as chat_router  # noqa: F401
    from app.api.routes_tunings import router as tunings_router  # noqa: F401
    from app.api.routes_simulation import router as simulation_router  # noqa: F401
    from app.api.routes_sim_trade import router as sim_trade_router  # noqa: F401
    from app.api.routes_market import router as market_router  # noqa: F401
    from app.api.routes_skills import router as skills_router  # noqa: F401
    from app.api.routes_system import system_router, wallet_router  # noqa: F401

    # 先注册仿真路由：/strategy/versioned-page 须先于 /strategy/{asset_id} 匹配
    app.include_router(simulation_router, prefix=API_PREFIX)
    # 交易数据接口：独立前缀（设计 §7.7），同样走统一信封
    app.include_router(sim_trade_router, prefix="/pandaApi/poc/trade")
    app.include_router(auth_router, prefix=API_PREFIX)
    app.include_router(assets_router, prefix=API_PREFIX)
    app.include_router(factors_router, prefix=API_PREFIX)
    app.include_router(runs_router, prefix=API_PREFIX)
    app.include_router(chat_router, prefix=API_PREFIX)
    app.include_router(tunings_router, prefix=API_PREFIX)
    app.include_router(market_router, prefix=API_PREFIX)
    app.include_router(skills_router, prefix=API_PREFIX)
    # 通知与钱包：主站独立前缀（设计 §7.10）
    app.include_router(system_router)
    app.include_router(wallet_router)

    # 兜底：未匹配路径统一为 not_found 信封
    @app.exception_handler(404)
    async def _not_found(request: Request, exc):
        return error_response(ApiError("not_found", "资源不存在"))

    return app


def Depends_dep(dep):
    # 延迟导入避免顶层循环依赖（fastapi Depends 直接可用）
    from fastapi import Depends

    return Depends(dep)


app = create_app()
