"""QuantAstral gateway :8000 — transparent reverse proxy to v3 services (frontend contract unchanged)."""
from __future__ import annotations

import asyncio

import httpx
import uvicorn
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse

from qalib.config import (API_PREFIX, HOST, INTERNAL_TOKEN, PORT_AGENT, PORT_EXECUTION,
                          PORT_GATEWAY, PORT_IAM, PORT_MARKET, PORT_RESEARCH, PORT_SIMULATION, svc_url)
from qalib.envelope import CODE_BAD_PARAM, CODE_FORBIDDEN, CODE_NOT_FOUND, CODE_UNAUTHENTICATED, err_response
from qalib.jwt_auth import verify_jwt

MARKET = svc_url(PORT_MARKET)
RESEARCH = svc_url(PORT_RESEARCH)
EXECUTION = svc_url(PORT_EXECUTION)
AGENT = svc_url(PORT_AGENT)
SIMULATION = svc_url(PORT_SIMULATION)
IAM = svc_url(PORT_IAM)

# route table: (path_prefix -> upstream base)
ROUTES = [
    (TRADE_PREFIX := "/quantApi/poc/trade", SIMULATION),
    ("/quantApi/systemMessage", RESEARCH),
    ("/quantApi/userWallet", RESEARCH),
    (API_PREFIX + "/auth", IAM),
    (API_PREFIX + "/iam", IAM),
    (API_PREFIX + "/chat", AGENT),
    (API_PREFIX + "/quant-skills", AGENT),
    (API_PREFIX + "/quant-skill-runs", AGENT),
    (API_PREFIX + "/market", MARKET),
    (API_PREFIX + "/simulation-accounts", SIMULATION),
    (API_PREFIX, RESEARCH),   # catch-all: strategy/factor/runs/tuning/history
]

HOP_HEADERS = {"content-length", "transfer-encoding", "connection", "keep-alive",
               "proxy-authenticate", "proxy-authorization", "te", "trailers",
               "upgrade", "host", "accept-encoding", "content-encoding", "date", "server",
               # client-supplied identity/internal headers are NEVER trusted at the edge:
               # strip them, then re-inject identity from the verified JWT only
               "x-internal-token", "x-user-id", "x-username", "x-user-role"}

app = FastAPI(title="QuantAstral Gateway")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=False,
                   allow_methods=["*"], allow_headers=["*"], expose_headers=["*"])


@app.exception_handler(RequestValidationError)
async def _ve(_r, exc):
    return err_response(CODE_BAD_PARAM, f"请求参数错误: {exc.errors()[:3]}")


def upstream_for(path: str) -> str:
    for prefix, base in ROUTES:
        if path.startswith(prefix):
            return base
    return ""


_PRINCIPAL_TTL = 2.0
_PRINCIPAL_CACHE: dict[str, tuple[float, dict]] = {}


def _extract_bearer_claims(request: Request) -> dict | None:
    auth = request.headers.get("authorization") or ""
    if not auth.lower().startswith("bearer "):
        return None
    return verify_jwt(auth[7:].strip())


async def _fetch_principal(uid: str) -> tuple[dict | None, Response | None]:
    import time
    cached = _PRINCIPAL_CACHE.get(uid)
    now_ts = time.monotonic()
    if cached and (now_ts - cached[0]) < _PRINCIPAL_TTL:
        return cached[1], None
    try:
        async with httpx.AsyncClient(timeout=2.0) as c:
            resp = await c.get(
                f"{IAM}{API_PREFIX}/int/iam/principal/{uid}",
                headers={"X-Internal-Token": INTERNAL_TOKEN},
            )
        if resp.status_code == 404:
            return None, err_response(CODE_UNAUTHENTICATED, "账号不存在或已失效")
        body = resp.json()
        if body.get("code") == CODE_NOT_FOUND:
            return None, err_response(CODE_UNAUTHENTICATED, "账号不存在或已失效")
        if resp.status_code == 200 and body.get("code") == 0 and isinstance(body.get("data"), dict):
            principal = body["data"]
            _PRINCIPAL_CACHE[uid] = (now_ts, principal)
            return principal, None
    except httpx.HTTPError:
        return None, None
    except Exception:
        return None, None
    return None, None


def forward_headers(request: Request, claims: dict | None = None, principal: dict | None = None) -> dict:
    headers = {k: v for k, v in request.headers.items() if k.lower() not in HOP_HEADERS}
    if claims:
        headers["X-User-Id"] = claims["sub"]
        headers["X-Username"] = claims.get("username", "")
        headers["X-User-Role"] = str(
            (principal.get("role") if principal else claims.get("role")) or "user"
        )
    return headers


async def proxy(request: Request) -> Response:
    path = request.url.path
    if "/int/" in path or path.endswith("/int"):
        return err_response(CODE_NOT_FOUND, f"网关未路由该路径: {path}")
    query = request.url.query
    base = upstream_for(path)
    if not base:
        return err_response(CODE_NOT_FOUND, f"网关未路由该路径: {path}")
    claims = _extract_bearer_claims(request)
    principal: dict | None = None
    if claims:
        principal, err = await _fetch_principal(claims["sub"])
        if err is not None:
            return err
        if principal is not None:
            if principal.get("status") != "active":
                return err_response(CODE_FORBIDDEN, "账号已被禁用，请联系管理员")
            if "tv" in claims and int(claims["tv"]) != int(principal.get("token_version", 1)):
                return err_response(CODE_UNAUTHENTICATED, "登录凭证已失效，请重新登录")
    url = base + path + ("?" + query if query else "")
    body = await request.body()
    headers = forward_headers(request, claims, principal)
    accept = request.headers.get("accept", "")
    client = httpx.AsyncClient(timeout=httpx.Timeout(300.0, connect=10.0))
    try:
        upstream_req = client.build_request(request.method, url, content=body,
                                            headers=headers, params=None)
        upstream_resp = await client.send(upstream_req, stream=True)
        # SSE passthrough
        if upstream_resp.headers.get("content-type", "").startswith("text/event-stream"):
            async def gen():
                try:
                    async for chunk in upstream_resp.aiter_raw():
                        yield chunk
                finally:
                    await upstream_resp.aclose()
                    await client.aclose()
            return StreamingResponse(gen(), media_type="text/event-stream",
                                     headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
        content = await upstream_resp.aread()
        await upstream_resp.aclose()
        await client.aclose()
        if request.method != "GET" and (
            path.startswith(API_PREFIX + "/auth") or path.startswith(API_PREFIX + "/iam")
        ):
            _PRINCIPAL_CACHE.clear()
        resp_headers = {k: v for k, v in upstream_resp.headers.items()
                        if k.lower() not in HOP_HEADERS and k.lower() != "set-cookie"}
        return Response(content=content, status_code=upstream_resp.status_code,
                        headers=resp_headers, media_type=upstream_resp.headers.get("content-type"))
    except httpx.HTTPError as e:
        await client.aclose()
        return err_response(50001, f"上游服务不可达 ({path.split('/')[3] if path.count('/') > 3 else 'service'}): {e}")


@app.api_route("/quantApi/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
async def quantastral_proxy(rest: str, request: Request):
    return await proxy(request)


@app.get("/healthz")
async def healthz():
    async def check(base: str) -> str:
        try:
            async with httpx.AsyncClient(timeout=3.0) as c:
                r = await c.get(base + "/healthz")
                return "ok" if r.status_code == 200 else f"http {r.status_code}"
        except Exception:
            return "down"
    results = await asyncio.gather(
        check(MARKET), check(RESEARCH), check(EXECUTION), check(AGENT), check(SIMULATION), check(IAM)
    )
    status = "ok" if all(s == "ok" for s in results) else "degraded"
    return JSONResponse({"status": status, "services": {
        "market": results[0], "research": results[1], "execution": results[2],
        "agent": results[3], "simulation": results[4], "iam": results[5]}})


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT_GATEWAY, log_level="warning")
