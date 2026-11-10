"""契约测试：统一错误包装、分页约定、幂等键、鉴权依赖、SSE 帧。"""
import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.auth import check_ownership, issue_token
from app.core.envelope import ApiError, Page, page_params
from app.core.idempotency import (
    check_idempotency,
    request_fingerprint,
    reset_store,
    save_idempotency,
)
from app.core.sse import parse_last_event_id, sse_frame


@pytest.fixture()
def client():
    from app.main import create_app

    return TestClient(create_app())


def test_error_envelope_shape(client):
    r = client.get("/pandaApi/agent_quant/api/nonexistent")
    assert r.status_code == 404
    body = r.json()
    assert body["code"] == "not_found"
    assert body["data"] is None
    assert body["trace_id"]
    assert r.headers["X-Trace-Id"] == body["trace_id"]


def test_trace_id_echoed(client):
    r = client.get(
        "/pandaApi/agent_quant/api/nonexistent", headers={"X-Trace-Id": "t-123"}
    )
    assert r.headers["X-Trace-Id"] == "t-123"
    assert r.json()["trace_id"] == "t-123"


def test_health_ok(client):
    r = client.get("/pandaApi/agent_quant/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["code"] == 0 and body["message"] == "ok"


def test_page_shape():
    p = Page(items=[1, 2, 3], total=7, offset=0, limit=3).as_dict()
    assert p == {
        "items": [1, 2, 3],
        "total": 7,
        "has_more": True,
        "next_offset": 3,
    }
    last = Page(items=[1], total=7, offset=6, limit=3).as_dict()
    assert last["has_more"] is False and last["next_offset"] is None


def test_page_params_bounds():
    assert page_params(0, 20) == (0, 20)
    with pytest.raises(ApiError):
        page_params(-1, 20)
    with pytest.raises(ApiError):
        page_params(0, 0)
    with pytest.raises(ApiError):
        page_params(0, 101)


def test_idempotency_same_fingerprint_returns_first_result():
    reset_store()
    fp = request_fingerprint("POST", "/x", {"a": 1})
    save_idempotency("k1", fp, {"run_id": "r1"})
    assert check_idempotency("k1", fp) == {"run_id": "r1"}


def test_idempotency_different_fingerprint_conflicts():
    reset_store()
    save_idempotency("k2", "fp-a", {"x": 1})
    with pytest.raises(ApiError) as e:
        check_idempotency("k2", "fp-b")
    assert e.value.code == "conflict"


def test_auth_requires_bearer(client):
    r = client.get("/pandaApi/agent_quant/api/secure/ping")
    assert r.status_code == 401
    assert r.json()["code"] == "unauthenticated"
    r2 = client.get(
        "/pandaApi/agent_quant/api/secure/ping",
        headers={"Authorization": f"Bearer {issue_token(1)}"},
    )
    assert r2.status_code == 200


def test_ownership_mismatch_is_not_found():
    with pytest.raises(ApiError) as e:
        check_ownership(resource_user_id=2, current=1)
    assert e.value.code == "not_found"


def test_sse_frame_format():
    frame = sse_frame(3, "progress", {"pct": 50})
    assert frame.startswith("id: 3\nevent: progress\ndata: ")
    assert frame.endswith("\n\n")
    assert parse_last_event_id("7") == 7
    assert parse_last_event_id(None) is None
    assert parse_last_event_id("junk") is None


def test_event_stream_resumes_after_seq():
    from app.core.sse import event_stream

    events = [
        {"seq": 1, "type": "a", "data": {"v": 1}},
        {"seq": 2, "type": "b", "data": {"v": 2}},
        {"seq": 3, "type": "c", "data": {"v": 3}},
    ]

    async def collect():
        return [f async for f in event_stream(events, 1)]

    frames = asyncio.run(collect())
    assert len(frames) == 2
    assert "id: 2" in frames[0]
