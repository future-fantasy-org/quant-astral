# M4 LLM 层测试：无 key offline 全链路；有 key 的真实调用仅一个条件跳过测试
import os
import sys
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.core.errors import ApiError  # noqa: E402
from app.llm import client as llm_client  # noqa: E402
from app.llm import offline  # noqa: E402


def test_offline_provider_used_without_key():
    with mock.patch.dict(os.environ, {"LLM_API_KEY": ""}):
        assert not llm_client.has_key()
        models = llm_client.available_models()
        assert [m["id"] for m in models] == ["offline"]


def test_models_with_key_config():
    with mock.patch.dict(os.environ, {"LLM_API_KEY": "sk-test", "LLM_MODEL": "test-model"}):
        assert llm_client.has_key()
        models = llm_client.available_models()
        assert models[0]["id"] == "test-model" and models[0]["provider"] == "openai-compat"
        assert any(m["id"] == "offline" for m in models)


def test_client_50301_on_http_error():
    import httpx
    with mock.patch.dict(os.environ, {"LLM_API_KEY": "sk-test"}):
        def boom(*a, **kw):
            raise httpx.ConnectError("no network")
        with mock.patch.object(llm_client.httpx, "post", side_effect=boom):
            try:
                llm_client.chat_completion([{"role": "user", "content": "hi"}])
                assert False, "应抛 50301"
            except ApiError as e:
                assert e.code == 50301


def test_offline_intent_routing():
    r = offline.route_intent("帮我生成一个股票策略")
    assert r["intent"] == "create_strategy" and r["market"] == "stock"
    r = offline.route_intent("生成一个期货策略，RB 螺纹钢")
    assert r["intent"] == "create_strategy" and r["market"] == "futures"
    assert offline.route_intent("回测一下")["intent"] == "backtest"
    assert offline.route_intent("做个因子分析")["intent"] == "factor_analysis"
    assert offline.route_intent("帮我写一个动量因子")["intent"] == "create_factor"
    assert offline.route_intent("600519.SH 现在多少钱")["intent"] == "market"
    assert offline.route_intent("你好")["intent"] == "chat"
    assert offline.route_intent("把这个 vnpy 策略转写过来")["intent"] == "translate"


def test_offline_generated_code_valid():
    from app.services import validator
    draft = offline.gen_strategy_draft({"market": "stock", "symbols": ["600000.SH"]}, "")
    v = validator.validate_strategy_code(draft["code"], "stock")
    assert v["ok"], v["errors"]
    fdraft = offline.gen_factor_draft({"factor_kind": "momentum"}, "")
    v = validator.validate_factor_code(fdraft["code"], "formula", "stock")
    assert v["ok"], v["errors"]
    v = validator.validate_factor_code(offline.gen_python_factor(), "python", "stock")
    assert v["ok"], v["errors"]


def test_translate_extraction():
    from app.services.orchestrator import tool_translate_strategy
    r = tool_translate_strategy("def initialize(ctx): pass\ndef handle_bar(ctx, d): ma5 = mean(close,5); buy(...)")
    assert "symbols" in r["missing"]
    r2 = tool_translate_strategy("600000.SH def initialize(ctx): if ma5>ma20: buy('600000.SH',100)")
    assert r2["missing"] == []


def test_real_llm_call_skip_without_key():
    """有 key 时才执行的真实调用冒烟测试（CI 无 key 自动跳过）。"""
    r = os.environ.get("LLM_API_KEY")
    if not r:
        import pytest
        pytest.skip("未配置 LLM_API_KEY，跳过真实 LLM 调用")
    resp = llm_client.chat_completion([{"role": "user", "content": "回复 ok 两个字母"}])
    assert resp["choices"][0]["message"]["content"]
