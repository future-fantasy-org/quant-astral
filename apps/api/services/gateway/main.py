"""QuantAstral gateway :8000 — transparent reverse proxy to v3 services (frontend contract unchanged)."""
from __future__ import annotations

import asyncio

import httpx
import uvicorn
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse

from qalib.config import API_PREFIX, HOST, PORT_AGENT, PORT_GATEWAY, PORT_MARKET, PORT_RESEARCH, PORT_SIMULATION, svc_url
from qalib.envelope import CODE_BAD_PARAM, CODE_NOT_FOUND, err_response
from qalib.jwt_auth import verify_jwt

MARKET = svc_url(PORT_MARKET)
RESEARCH = svc_url(PORT_RESEARCH)
AGENT = svc_url(PORT_AGENT)
SIMULATION = svc_url(PORT_SIMULATION)

# route table: (path_prefix -> upstream base)
ROUTES = [
    (TRADE_PREFIX := "/quantApi/poc/trade", SIMULATION),
    ("/quantApi/systemMessage", RESEARCH),
    ("/quantApi/userWallet", RESEARCH),
    (API_PREFIX + "/chat", AGENT),
    (API_PREFIX + "/quant-skills", AGENT),
    (API_PREFIX + "/quant-skill-runs", AGENT),
    (API_PREFIX + "/market", MARKET),
    (API_PREFIX + "/simulation-accounts", SIMULATION),
    (API_PREFIX, RESEARCH),   # catch-all: auth/strategy/factor/runs/tuning/history
]

HOP_HEADERS = {"content-length", "transfer-encoding", "connection", "keep-alive",
               "proxy-authenticate", "proxy-authorization", "te", "trailers",
               "upgrade", "host", "accept-encoding", "content-encoding"}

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


def forward_headers(request: Request) -> dict:
    headers = {k: v for k, v in request.headers.items() if k.lower() not in HOP_HEADERS}
    # translate bearer JWT into trusted identity headers for internal services
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
        claims = verify_jwt(token)
        if claims:
            headers["X-User-Id"] = claims["sub"]
            headers["X-Username"] = claims.get("username", "")
    return headers


async def proxy(request: Request) -> Response:
    path = request.url.path
    query = request.url.query
    base = upstream_for(path)
    if not base:
        return err_response(CODE_NOT_FOUND, f"网关未路由该路径: {path}")
    url = base + path + ("?" + query if query else "")
    body = await request.body()
    headers = forward_headers(request)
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
        resp_headers = {k: v for k, v in upstream_resp.headers.items()
                        if k.lower() not in HOP_HEADERS and k.lower() != "set-cookie"}
        return Response(content=content, status_code=upstream_resp.status_code,
                        headers=resp_headers, media_type=upstream_resp.headers.get("content-type"))
    except httpx.HTTPError as e:
        await client.aclose()
        return err_response(50301, f"上游服务不可达 ({path.split('/')[3] if path.count('/') > 3 else 'service'}): {e}")


@app.api_route("/quantApi/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
async def panda_proxy(rest: str, request: Request):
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
    results = await asyncio.gather(check(MARKET), check(RESEARCH), check(AGENT), check(SIMULATION))
    status = "ok" if all(s == "ok" for s in results) else "degraded"
    return JSONResponse({"status": status, "services": {
        "market": results[0], "research": results[1], "agent": results[2], "simulation": results[3]}})


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT_GATEWAY, log_level="warning")
