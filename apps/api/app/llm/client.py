"""OpenAI-compatible Chat Completions client (Agnes). Non-streaming."""
from __future__ import annotations

import json
import os
import re
from typing import Any, Optional

import httpx

from ..core import config
from ..core.envelope import ApiError, CODE_LLM_UNAVAILABLE


def llm_available() -> bool:
    if os.getenv("QA_LLM_DISABLE", "") == "1":
        return False
    return bool(getattr(config, "LLM_API_KEY", ""))


def chat(messages: list[dict], temperature: float = 0.3, timeout: float = 60.0,
         model: Optional[str] = None) -> str:
    """One chat completion; returns assistant text content."""
    if not llm_available():
        raise ApiError(CODE_LLM_UNAVAILABLE, "LLM 未配置 API Key，无法调用")
    url = config.LLM_BASE_URL.rstrip("/") + "/chat/completions"
    payload = {
        "model": model or config.LLM_MODEL,
        "messages": messages,
        "temperature": temperature,
        "stream": False,
    }
    headers = {"Authorization": f"Bearer {config.LLM_API_KEY}", "Content-Type": "application/json"}
    try:
        resp = httpx.post(url, json=payload, headers=headers, timeout=timeout)
    except httpx.HTTPError as e:
        raise ApiError(CODE_LLM_UNAVAILABLE, f"LLM 网络错误: {e}")
    if resp.status_code != 200:
        raise ApiError(CODE_LLM_UNAVAILABLE, f"LLM 服务返回 HTTP {resp.status_code}: {resp.text[:200]}")
    try:
        data = resp.json()
        return data["choices"][0]["message"]["content"] or ""
    except Exception as e:
        raise ApiError(CODE_LLM_UNAVAILABLE, f"LLM 响应解析失败: {e}")


_JSON_FENCE = re.compile(r"```(?:json)?\s*(.*?)```", re.S)


def parse_json_obj(text: str) -> Optional[dict]:
    """Extract the first JSON object from an LLM reply (tolerates code fences / prose)."""
    if not text:
        return None
    candidates: list[str] = []
    m = _JSON_FENCE.search(text)
    if m:
        candidates.append(m.group(1).strip())
    candidates.append(text.strip())
    # brute-force substring scan for balanced object
    start = text.find("{")
    if start >= 0:
        depth = 0
        for i in range(start, len(text)):
            if text[i] == "{":
                depth += 1
            elif text[i] == "}":
                depth -= 1
                if depth == 0:
                    candidates.append(text[start:i + 1])
                    break
    for cand in candidates:
        try:
            obj = json.loads(cand)
            if isinstance(obj, dict):
                return obj
        except Exception:
            continue
    return None


def chat_json(messages: list[dict], **kw: Any) -> Optional[dict]:
    """Chat and parse a JSON object reply; returns None when the reply is not valid JSON."""
    return parse_json_obj(chat(messages, **kw))
