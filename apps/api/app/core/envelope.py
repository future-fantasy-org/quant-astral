"""统一响应约定：错误包装、分页、追踪标识。

响应包装：{"code": <int 0=ok>, "message": <str>, "data": ..., "trace_id": <str>}
分页约定：offset/limit 入参；items/total/has_more/next_offset 出参。
"""
from __future__ import annotations

import uuid
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Generic, Sequence, TypeVar

from fastapi import Request
from fastapi.responses import JSONResponse

trace_id_var: ContextVar[str] = ContextVar("trace_id", default="")

T = Gen = TypeVar("T")


def new_trace_id() -> str:
    return uuid.uuid4().hex


class ApiError(Exception):
    """业务错误。code 采用机器可识别的错误码枚举。"""

    status_map = {
        "invalid_param": 400,
        "unauthenticated": 401,
        "forbidden": 403,
        "not_found": 404,
        "conflict": 409,
        "quota_exceeded": 402,
        "insufficient_data": 422,
        "timeout": 504,
        "unavailable": 503,
    }

    def __init__(self, code: str, message: str, status: int | None = None):
        self.code = code
        self.message = message
        self.status = status or self.status_map.get(code, 400)
        super().__init__(message)


def ok(data: Any = None, trace_id: str | None = None) -> dict:
    return {
        "code": 0,
        "message": "ok",
        "data": data,
        "trace_id": trace_id or trace_id_var.get(""),
    }


def error_response(exc: ApiError, trace_id: str | None = None) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status,
        content={
            "code": exc.code,
            "message": exc.message,
            "data": None,
            "trace_id": trace_id or trace_id_var.get(""),
        },
    )


@dataclass
class Page(Generic[T]):
    items: Sequence[T]
    total: int
    offset: int
    limit: int

    def as_dict(self) -> dict:
        has_more = self.offset + len(self.items) < self.total
        return {
            "items": list(self.items),
            "total": self.total,
            "has_more": has_more,
            "next_offset": self.offset + len(self.items) if has_more else None,
        }


def page_params(offset: int = 0, limit: int = 20) -> tuple[int, int]:
    """规范化分页参数；越界值按契约约束。"""
    if offset < 0:
        raise ApiError("invalid_param", "offset 必须 >= 0")
    if limit < 1 or limit > 100:
        raise ApiError("invalid_param", "limit 必须在 1..100")
    return offset, limit


async def trace_middleware(request: Request, call_next):
    tid = request.headers.get("X-Trace-Id") or new_trace_id()
    trace_id_var.set(tid)
    response = await call_next(request)
    response.headers["X-Trace-Id"] = tid
    return response
