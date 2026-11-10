"""LLM 抽象层：provider 无关接口与错误类型。"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


class LLMError(Exception):
    """LLM 调用失败。code 机器可识别；message 不包含 api key。"""

    def __init__(self, code: str, message: str):
        self.code = code
        self.message = message
        super().__init__(message)


@dataclass
class LLMResponse:
    text: str
    usage: dict[str, Any] = field(default_factory=dict)
    finish_reason: str | None = None


class LLMClient:
    """provider 无关接口。消息形如 [{"role": ..., "content": ...}]。"""

    def complete(
        self,
        messages: list[dict[str, str]],
        *,
        model: str | None = None,
        temperature: float | None = None,
    ) -> LLMResponse:
        raise NotImplementedError

    async def stream(
        self,
        messages: list[dict[str, str]],
        *,
        model: str | None = None,
        temperature: float | None = None,
    ) -> Any:  # pragma: no cover - 流式为后续切片
        """异步流式接口预留；当前实现返回 NotImplementedError。"""
        raise NotImplementedError("stream 尚未实现")
