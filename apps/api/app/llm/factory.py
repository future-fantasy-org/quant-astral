"""LLM 客户端工厂：读 LLM_ 前缀环境变量；缺 key 回退 Mock 并日志标注。"""
from __future__ import annotations

import logging
import threading

from pydantic_settings import BaseSettings, SettingsConfigDict

from app.llm.base import LLMClient
from app.llm.mock import MockLLMClient


class LLMSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="LLM_", extra="ignore")

    llm_base_url: str = "https://api.openai.com/v1"
    llm_api_key: str | None = None
    llm_model: str | None = None


_client: LLMClient | None = None
_lock = threading.Lock()


def build_llm_client(settings: LLMSettings | None = None) -> LLMClient:
    s = settings or LLMSettings()
    if not s.llm_api_key:
        logging.getLogger(__name__).warning(
            "LLM_API_KEY 缺失，回退 MockLLMClient（确定性回复）"
        )
        return MockLLMClient()
    from app.llm.openai_compat import OpenAIChatClient

    return OpenAIChatClient(s.llm_base_url, s.llm_api_key, s.llm_model)


def get_llm_client() -> LLMClient:
    global _client
    with _lock:
        if _client is None:
            _client = build_llm_client()
        return _client


def set_llm_client(client: LLMClient | None) -> None:
    """测试注入/重置。"""
    global _client
    with _lock:
        _client = client
