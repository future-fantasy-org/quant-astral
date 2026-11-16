"""SSE helper: build an EventSource-compatible streaming response from a poller."""
from __future__ import annotations

import asyncio
import json
from typing import AsyncIterator, Callable, Optional

from fastapi.responses import StreamingResponse


def sse_format(event: Optional[str], data: dict, seq: Optional[int] = None) -> str:
    lines = []
    if seq is not None:
        lines.append(f"id: {seq}")
    if event:
        lines.append(f"event: {event}")
    lines.append("data: " + json.dumps(data, ensure_ascii=False, default=str))
    return "\n".join(lines) + "\n\n"


def sse_response(gen: AsyncIterator[str]) -> StreamingResponse:
    return StreamingResponse(gen, media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no",
    })


def terminal(status: str) -> bool:
    return status in ("succeeded", "failed", "cancelled", "stopped", "deleted")
