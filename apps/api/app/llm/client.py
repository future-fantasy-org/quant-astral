# OpenAI 兼容 Chat Completions 客户端：.env/env 配置，超时/重试/50301
import json
import os
import time
from pathlib import Path

import httpx

from ..core.errors import ApiError
from ..models.db import API_DIR

_ENV_PATH = API_DIR / ".env"


def _load_env():
    if _ENV_PATH.exists():
        for line in _ENV_PATH.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, _, v = line.partition("=")
                os.environ.setdefault(k.strip(), v.strip())


_load_env()

DEFAULT_BASE_URL = "https://api.deepseek.com/v1"
DEFAULT_MODEL = "deepseek-chat"
TIMEOUT_SECONDS = 60
RETRIES = 2


def config() -> dict:
    return {
        "base_url": os.environ.get("LLM_BASE_URL", DEFAULT_BASE_URL),
        "api_key": os.environ.get("LLM_API_KEY", ""),
        "model": os.environ.get("LLM_MODEL", DEFAULT_MODEL),
    }


def has_key() -> bool:
    return bool(config()["api_key"])


def available_models() -> list[dict]:
    """供 GET /chat/models：来自 LLM 配置；无 key 时仅 offline。"""
    cfg = config()
    models = [{"id": "offline", "provider": "offline", "label": "离线确定性编排器（无需密钥）"}]
    if cfg["api_key"]:
        models.insert(0, {"id": cfg["model"], "provider": "openai-compat", "label": cfg["model"]})
    return models


def chat_completion(messages: list[dict], tools: list[dict] | None = None,
                    model: str | None = None, temperature: float = 0.3) -> dict:
    """调用 OpenAI 兼容 /chat/completions；失败重试后抛 50301。"""
    cfg = config()
    url = cfg["base_url"].rstrip("/") + "/chat/completions"
    headers = {"Authorization": f"Bearer {cfg['api_key']}", "Content-Type": "application/json"}
    payload = {"model": model or cfg["model"], "messages": messages, "temperature": temperature}
    if tools:
        payload["tools"] = [{"type": "function", "function": t} for t in tools]
    last_err = None
    for attempt in range(RETRIES + 1):
        try:
            r = httpx.post(url, headers=headers, json=payload, timeout=TIMEOUT_SECONDS)
            if r.status_code >= 500 and attempt < RETRIES:
                last_err = f"上游 {r.status_code}"
                time.sleep(0.5 * (attempt + 1))
                continue
            if r.status_code != 200:
                raise ApiError(50301, f"LLM 服务返回 {r.status_code}: {r.text[:200]}")
            return r.json()
        except httpx.HTTPError as e:
            last_err = str(e)
            if attempt < RETRIES:
                time.sleep(0.5 * (attempt + 1))
    raise ApiError(50301, f"LLM 服务不可用: {last_err}")


def extract_choice(response: dict) -> dict:
    """返回 {content, tool_calls:[{name, arguments}]}。"""
    msg = response["choices"][0]["message"]
    calls = []
    for tc in msg.get("tool_calls") or []:
        fn = tc.get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except json.JSONDecodeError:
            args = {}
        calls.append({"name": fn.get("name"), "arguments": args})
    return {"content": msg.get("content") or "", "tool_calls": calls}
