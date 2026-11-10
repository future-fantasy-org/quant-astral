"""可插拔 Mock LLM：关键词路由确定性回复，可注入脚本化回复序列供测试。"""
from __future__ import annotations

import json

from app.llm.base import LLMClient, LLMResponse

STRATEGY_TEMPLATE = '''```python
STRATEGY_PARAMS = {
    "symbols": ["上证指数"],
    "fast": 5,
    "slow": 20,
}

def initialize(ctx):
    ctx.log("策略初始化")

def handle_bar(ctx):
    for symbol in STRATEGY_PARAMS["symbols"]:
        ctx.buy(symbol, 100)
```'''

FACTOR_TEMPLATE = '''```python
from factor_api import Factor

class MomentumFactor(Factor):
    def compute(self, data):
        return data["close"] / data["close"].shift(5) - 1
```'''

TRANSCRIBE_INTENT = {
    "intent": "transcribe",
    "source_platform": None,
    "symbols": None,
    "lifecycle": None,
    "signal": None,
    "order": None,
    "risk": None,
    "missing": ["source_platform", "symbols", "signal"],
    "confirm_hint": "请补充来源平台、标的与信号逻辑后回复确认，我将生成策略草稿。",
}


class MockLLMClient(LLMClient):
    """按提示关键词返回确定性文本；script 非空时按序弹出脚本回复。"""

    def __init__(self, script: list[str] | None = None):
        self._script = list(script or [])
        self.calls: list[list[dict[str, str]]] = []

    def complete(
        self,
        messages: list[dict[str, str]],
        *,
        model: str | None = None,
        temperature: float | None = None,
    ) -> LLMResponse:
        self.calls.append(list(messages))
        if self._script:
            return LLMResponse(text=self._script.pop(0), usage={"mock": True}, finish_reason="stop")
        prompt = "\n".join(m.get("content", "") for m in messages)
        if "转写" in prompt:
            return LLMResponse(
                text=json.dumps(TRANSCRIBE_INTENT, ensure_ascii=False)
                + f"\n{TRANSCRIBE_INTENT['confirm_hint']}",
                usage={"mock": True},
                finish_reason="stop",
            )
        if "修复" in prompt:
            return LLMResponse(
                text="以下是针对质量错误的修复草稿：\n" + STRATEGY_TEMPLATE,
                usage={"mock": True},
                finish_reason="stop",
            )
        if "策略" in prompt:
            return LLMResponse(
                text="已生成双均线策略草稿：\n" + STRATEGY_TEMPLATE,
                usage={"mock": True},
                finish_reason="stop",
            )
        if "因子" in prompt:
            return LLMResponse(
                text="已生成动量因子草稿：\n" + FACTOR_TEMPLATE,
                usage={"mock": True},
                finish_reason="stop",
            )
        return LLMResponse(
            text="这是通用研究回复：可以帮你生成策略、因子、回测或转写外部策略。",
            usage={"mock": True},
            finish_reason="stop",
        )
