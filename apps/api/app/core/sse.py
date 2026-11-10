"""SSE 事件流辅助：text/event-stream 帧、Last-Event-ID 续传。"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any


def sse_frame(event_id: int, event: str, data: Any) -> str:
    payload = json.dumps(data, ensure_ascii=False, default=str)
    return f"id: {event_id}\nevent: {event}\ndata: {payload}\n\n"


async def event_stream(
    events: list[dict[str, Any]], after_seq: int | None
) -> AsyncIterator[str]:
    """按序号 > after_seq 输出事件；after_seq 缺省时从 Latest-Event-ID 或 0 开始。"""
    start = after_seq if after_seq is not None else 0
    for ev in events:
        if ev["seq"] > start:
            yield sse_frame(ev["seq"], ev["type"], ev["data"])


def parse_last_event_id(header_value: str | None) -> int | None:
    if not header_value:
        return None
    try:
        return int(header_value)
    except ValueError:
        return None
