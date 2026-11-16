"""Unified response envelope and business error codes."""
from __future__ import annotations

import uuid
import time
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse

CODE_OK = 0
CODE_BAD_PARAM = 40001
CODE_UNAUTHENTICATED = 40101
CODE_FORBIDDEN = 40301
CODE_NOT_FOUND = 40401
CODE_CONFLICT = 40901
CODE_STATE_CONFLICT = 40902
CODE_QUOTA = 41001
CODE_DATA_INSUFFICIENT = 42001
CODE_VALIDATION = 43001
CODE_INTERNAL = 50001
CODE_LLM_UNAVAILABLE = 50301
CODE_VALIDATOR_UNAVAILABLE = 50302

HTTP_BY_CODE = {
    CODE_BAD_PARAM: 400,
    CODE_UNAUTHENTICATED: 401,
    CODE_FORBIDDEN: 403,
    CODE_NOT_FOUND: 404,
    CODE_CONFLICT: 409,
    CODE_STATE_CONFLICT: 409,
    CODE_QUOTA: 402,
    CODE_DATA_INSUFFICIENT: 422,
    CODE_VALIDATION: 422,
    CODE_INTERNAL: 500,
    CODE_LLM_UNAVAILABLE: 503,
    CODE_VALIDATOR_UNAVAILABLE: 503,
}


class ApiError(Exception):
    def __init__(self, code: int, message: str, data: Any = None):
        self.code = code
        self.message = message
        self.data = data
        super().__init__(message)


def ok(data: Any = None, status_code: int = 200) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={
            "code": CODE_OK,
            "message": "ok",
            "data": data,
            "request_id": str(uuid.uuid4()),
            "timestamp": int(time.time() * 1000),
        },
    )


def err_response(code: int, message: str, data: Any = None) -> JSONResponse:
    return JSONResponse(
        status_code=HTTP_BY_CODE.get(code, 500),
        content={
            "code": code,
            "message": message,
            "data": data,
            "request_id": str(uuid.uuid4()),
            "timestamp": int(time.time() * 1000),
        },
    )


async def api_error_handler(_request: Request, exc: ApiError) -> JSONResponse:
    return err_response(exc.code, exc.message, exc.data)


async def unhandled_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    return err_response(CODE_INTERNAL, f"服务内部错误: {exc}")


def page(items: list, total: int, offset: int, limit: int) -> dict:
    return {
        "items": items,
        "total": total,
        "has_more": offset + limit < total,
        "next_offset": offset + limit if offset + limit < total else None,
    }
