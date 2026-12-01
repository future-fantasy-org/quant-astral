"""OpenAI-compatible Chat Completions client (Agnes). Non-streaming."""
from __future__ import annotations

import json
import os
import re
from typing import Any, Optional

import httpx

from qalib import config
from qalib.envelope import ApiError, CODE_LLM_UNAVAILABLE


def llm_available(api_key: Optional[str] = None) -> bool:
    if os.getenv("QA_LLM_DISABLE", "") == "1":
        return False
    return bool((api_key or "").strip() or getattr(config, "LLM_API_KEY", ""))


def chat(messages: list[dict], temperature: float = 0.3, timeout: float = 120.0,
         model: Optional[str] = None, base_url: Optional[str] = None,
         api_key: Optional[str] = None, max_tokens: Optional[int] = None) -> str:
    """One chat completion; returns assistant text content."""
    resolved_key = (api_key or "").strip() or getattr(config, "LLM_API_KEY", "")
    if not llm_available(resolved_key):
        raise ApiError(CODE_LLM_UNAVAILABLE, "LLM 未配置 API Key，无法调用")
    resolved_url = ((base_url or "").strip() or config.LLM_BASE_URL).rstrip("/")
    url = resolved_url + "/chat/completions"
    payload: dict[str, Any] = {
        "model": model or config.LLM_MODEL,
        "messages": messages,
        "temperature": temperature,
        "stream": False,
    }
    if max_tokens is not None:
        payload["max_tokens"] = int(max_tokens)
    headers = {"Authorization": f"Bearer {resolved_key}", "Content-Type": "application/json"}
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
    return parse_json_obj(chat(messages, **kw))
