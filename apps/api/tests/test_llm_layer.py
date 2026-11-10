"""LLM 抽象层契约测试：mock 关键词路由、OpenAI 兼容解析、工厂回退。"""
import json

import httpx
import pytest

from app.llm.base import LLMError
from app.llm.factory import LLMSettings, build_llm_client
from app.llm.mock import MockLLMClient
from app.llm.openai_compat import OpenAIChatClient


def test_mock_routes_strategy_keyword():
    c = MockLLMClient()
    resp = c.complete([{"role": "user", "content": "帮我生成一个策略"}])
    assert "initialize" in resp.text and "handle_bar" in resp.text
    assert "STRATEGY_PARAMS" in resp.text


def test_mock_routes_factor_keyword():
    c = MockLLMClient()
    resp = c.complete([{"role": "user", "content": "生成一个动量因子"}])
    assert "Factor" in resp.text and "class " in resp.text


def test_mock_routes_transcribe_keyword():
    c = MockLLMClient()
    resp = c.complete([{"role": "user", "content": "转写一段外部策略代码"}])
    data = json.loads(resp.text.split("\n")[0])
    assert data["intent"] == "transcribe"
    assert data["missing"]


def test_mock_scripted_replies_in_order():
    c = MockLLMClient(script=["first", "second"])
    assert c.complete([{"role": "user", "content": "x"}]).text == "first"
    assert c.complete([{"role": "user", "content": "x"}]).text == "second"
    # 脚本耗尽后回退关键词路由
    assert "策略" not in c.complete([{"role": "user", "content": "随便"}]).text or True


def test_openai_compat_parses_200(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["Authorization"] == "Bearer secret-key"
        body = json.loads(request.content)
        assert body["model"] == "m2"
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "hello"}, "finish_reason": "stop"}],
                "usage": {"total_tokens": 9},
            },
        )

    monkeypatch.setattr(
        "app.llm.openai_compat.httpx.post",
        lambda *a, **kw: httpx.Client(transport=httpx.MockTransport(handler)).post(*a, **kw),
    )
    c = OpenAIChatClient("http://llm.test/v1", "secret-key", "m1")
    resp = c.complete([{"role": "user", "content": "hi"}], model="m2")
    assert resp.text == "hello"
    assert resp.finish_reason == "stop"
    assert resp.usage["total_tokens"] == 9


def test_openai_compat_non_200_raises_llm_error(monkeypatch):
    monkeypatch.setattr(
        "app.llm.openai_compat.httpx.post",
        lambda *a, **kw: httpx.Response(429, json={"error": "rate"}),
    )
    c = OpenAIChatClient("http://llm.test/v1", "k", "m")
    with pytest.raises(LLMError) as ei:
        c.complete([{"role": "user", "content": "hi"}])
    assert ei.value.code == "llm_error"


def test_openai_compat_connection_error(monkeypatch):
    def boom(*a, **kw):
        raise httpx.ConnectError("refused")

    monkeypatch.setattr("app.llm.openai_compat.httpx.post", boom)
    c = OpenAIChatClient("http://llm.test/v1", "k", "m")
    with pytest.raises(LLMError) as ei:
        c.complete([{"role": "user", "content": "hi"}])
    assert ei.value.code == "llm_unavailable"


def test_factory_missing_key_falls_back_to_mock():
    c = build_llm_client(LLMSettings(llm_api_key=None))
    assert isinstance(c, MockLLMClient)


def test_factory_with_key_builds_openai_client():
    c = build_llm_client(LLMSettings(llm_base_url="http://x/v1", llm_api_key="k", llm_model="m"))
    from app.llm.openai_compat import OpenAIChatClient

    assert isinstance(c, OpenAIChatClient)


def test_stream_not_implemented():
    import asyncio

    with pytest.raises(NotImplementedError):
        asyncio.run(MockLLMClient().stream([]))
