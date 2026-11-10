"""OpenAI 兼容 Chat Completions 客户端。"""
from __future__ import annotations

import httpx

from app.llm.base import LLMClient, LLMError, LLMResponse

_TIMEOUT = 120.0


class OpenAIChatClient(LLMClient):
    def __init__(self, base_url: str, api_key: str, default_model: str | None = None):
        self._base_url = base_url.rstrip("/")
        self._api_key = api_key
        self._default_model = default_model

    def complete(
        self,
        messages: list[dict[str, str]],
        *,
        model: str | None = None,
        temperature: float | None = None,
    ) -> LLMResponse:
        payload: dict = {
            "model": model or self._default_model or "default",
            "messages": messages,
        }
        if temperature is not None:
            payload["temperature"] = temperature
        try:
            resp = httpx.post(
                f"{self._base_url}/chat/completions",
                json=payload,
                headers={"Authorization": f"Bearer {self._api_key}"},
                timeout=_TIMEOUT,
            )
        except httpx.HTTPError as exc:
            raise LLMError("llm_unavailable", f"LLM 连接失败: {type(exc).__name__}") from exc
        if resp.status_code != 200:
            raise LLMError("llm_error", f"LLM 返回非 200 状态: {resp.status_code}")
        try:
            body = resp.json()
            text = body["choices"][0]["message"]["content"]
            finish = body["choices"][0].get("finish_reason")
            usage = body.get("usage") or {}
        except (KeyError, IndexError, ValueError) as exc:
            raise LLMError("llm_error", "LLM 响应格式无法解析") from exc
        return LLMResponse(text=text or "", usage=usage, finish_reason=finish)
