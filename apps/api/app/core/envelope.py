# 统一响应信封：{code, message, data, request_id, timestamp}
# 通过中间件包裹普通 JSON 响应；SSE / 文件下载 / 204 空响应直接透传。
import contextvars
import json
import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse, Response

# 当前请求的 request_id（信封与异常响应共用）
request_id_var = contextvars.ContextVar("request_id", default=None)

# 不包裹信封的前缀/路径（第三方风格接口、健康检查）
ENVELOPE_EXEMPT_PREFIXES = ()


def new_request_id() -> str:
    return str(uuid.uuid4())


def envelope(payload=None, code: int = 0, message: str = "ok") -> dict:
    return {
        "code": code,
        "message": message,
        "data": payload,
        "request_id": request_id_var.get() or new_request_id(),
        "timestamp": int(time.time() * 1000),
    }


def error_body(code: int, message: str, data=None) -> dict:
    body = envelope(data, code, message)
    return body


class EnvelopeMiddleware(BaseHTTPMiddleware):
    """给所有 JSON 响应套统一信封；文件流/SSE/空响应透传。"""

    async def dispatch(self, request, call_next):
        token = request_id_var.set(new_request_id())
        try:
            response = await call_next(request)
        finally:
            request_id_var.reset(token)
        if request.url.path.startswith(ENVELOPE_EXEMPT_PREFIXES):
            return response
        content_type = response.headers.get("content-type", "")
        if response.status_code == 204 or "application/json" not in content_type:
            return response
        # 已经是信封结构（异常处理器产出）则不重复包裹
        body = b"".join([chunk async for chunk in response.body_iterator])
        try:
            payload = json.loads(body)
        except Exception:
            return Response(content=body, status_code=response.status_code,
                            media_type="application/json", headers=dict(response.headers))
        if isinstance(payload, dict) and "code" in payload and "request_id" in payload:
            return Response(content=body, status_code=response.status_code,
                            media_type="application/json", headers=dict(response.headers))
        wrapped = envelope(payload)
        return JSONResponse(content=wrapped, status_code=response.status_code)
