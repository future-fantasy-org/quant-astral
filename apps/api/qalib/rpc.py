"""Internal service-to-service HTTP client (sync httpx, short timeouts)."""
from __future__ import annotations

from typing import Any, Optional

import httpx

from .config import INTERNAL_TOKEN


class RpcError(Exception):
    def __init__(self, message: str, code: int = 0, status: int = 0):
        self.message = message
        self.code = code
        self.status = status
        super().__init__(message)


class Rpc:
    """Tiny client for /int/** and service-to-service calls. Unwraps the envelope."""

    def __init__(self, base_url: str, timeout: float = 90.0):
        self.base = base_url.rstrip("/")
        self.timeout = timeout

    def _headers(self, user: Optional[dict]) -> dict:
        h = {"X-Internal-Token": INTERNAL_TOKEN}
        if user:
            h["X-User-Id"] = user["id"]
            h["X-Username"] = user.get("username", "")
        return h

    def call(self, method: str, path: str, user: Optional[dict] = None,
             json_body: Any = None, params: Any = None, timeout: Optional[float] = None) -> Any:
        url = self.base + path
        try:
            with httpx.Client(timeout=timeout or self.timeout) as client:
                resp = client.request(method, url, json=json_body, params=params, headers=self._headers(user))
        except httpx.HTTPError as e:
            raise RpcError(f"服务不可达 {url}: {e}")
        if resp.status_code == 204:
            return None
        try:
            body = resp.json()
        except Exception:
            raise RpcError(f"服务响应非 JSON {url}: HTTP {resp.status_code}: {resp.text[:200]}")
        if body.get("code") != 0:
            raise RpcError(body.get("message", "unknown"), code=body.get("code", 0), status=resp.status_code)
        return body.get("data")

    def get(self, path: str, **kw) -> Any:
        return self.call("GET", path, **kw)

    def post(self, path: str, json_body: Any = None, **kw) -> Any:
        return self.call("POST", path, json_body=json_body, **kw)
