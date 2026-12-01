"""Deterministic offline orchestrator: keyword intent routing + template generation."""
from __future__ import annotations

import re
from typing import Optional

from .templates import (INSTRUMENTS, detect_instrument, get_instrument,
                        ma_strategy_code, momentum_factor_code, volatility_factor_python)


def detect_symbol(text: str, default: str = "600519.SH", context_text: str = "") -> str:
    inst = detect_instrument(text) or (detect_instrument(context_text) if context_text else None)
    return inst["symbol"] if inst else default


def _futures_requested(text: str) -> bool:
    if any(k in text for k in ("期货", "螺纹", "沪铜", "股指", "沪金", "主力", "合约", "开空", "做空")):
        return True
    inst = detect_instrument(text)
    return bool(inst and inst.get("market") == "futures")


def build_strategy_draft(text: str, context_text: str = "") -> dict:
    inst = detect_instrument(text) or (detect_instrument(context_text) if context_text else None)
    note = None
    futures = _futures_requested(text) or (bool(context_text) and _futures_requested(context_text))
    if inst is None:
        inst = next(i for i in INSTRUMENTS if i["symbol"] == ("RB" if futures else "600519.SH"))
        note = f"未能解析用户标的（行情服务未命中），已使用默认标的 {inst['symbol']}（{inst['name']}）"
    symbol = inst["symbol"]
    if inst.get("asset_type") == "etf":
        market, reference = "stock", "etf"
    elif inst.get("market") == "futures":
        market, reference = "futures", "futures"
    else:
        market, reference = "stock", "stock"
    name = f"{inst.get('name', symbol)}双均线策略"
    return {
        "name": name,
        "description": f"基于快慢均线交叉的{inst.get('name', symbol)}趋势策略（Agent 离线模板生成）",
        "market": market,
        "reference_market": reference,
        "symbols": [symbol],
        "code": ma_strategy_code(symbol, name),
        "_note": note,
    }


def build_factor_draft(text: str, context_text: str = "") -> dict:
    m = re.search(r"(\d+)\s*日", text) or (re.search(r"(\d+)\s*日", context_text) if context_text else None)
    window = int(m.group(1)) if m else 20
    inst = detect_instrument(text) or (detect_instrument(context_text) if context_text else None)
    market = inst.get("market") if inst else ("futures" if _futures_requested(text) else "stock")
    python_mode = "python" in text.lower() or "波动" in text or "类" in text
    if python_mode:
        return {
            "name": f"{window}日滚动波动率因子",
            "description": "Agent 离线模板生成的 Python 波动率因子",
            "market": market, "code_type": "python",
            "code": volatility_factor_python(window),
        }
    return {
        "name": f"{window}日动量因子",
        "description": "Agent 离线模板生成的动量公式因子",
        "market": market, "code_type": "formula",
        "code": momentum_factor_code(window=window),
    }


# ---------------------------------------------------------------- translate intent

_SYMBOL_PATTERNS = [
    re.compile(r"\b(\d{6})\.(SH|SZ)\b"),
    re.compile(r"\b([A-Z]{1,2}\d{3,4})\b"),
    re.compile(r"\b(RB|CU|IF|AU)\b"),
]
_LIFECYCLE_KW = ("初始化", "init", "bar", "tick", "on_bar", "start", "stop", "每根", "每日", "收盘")
_SIGNAL_KW = ("均线", "ma", "cross", "金叉", "死叉", "突破", "macd", "kdj", "rsi", "boll", "signal")
_ORDER_KW = ("buy", "sell", "order", "开多", "开空", "下单", "买入", "卖出", "open_long", "close_long")
_RISK_KW = ("止损", "止盈", "仓位", "风险", "stop", "risk", "position", "资金管理")


def extract_translate_intent(code: str, platform: str = "auto") -> dict:
    code = code or ""
    low = code.lower()
    symbols: list[str] = []
    for pat in _SYMBOL_PATTERNS:
        for m in pat.finditer(code):
            s = m.group(0).upper()
            if len(s) == 6 and s.isdigit() and s.startswith("6"):
                s += ".SH"
            elif len(s) == 6 and s.isdigit():
                s += ".SZ"
            if s not in symbols:
                symbols.append(s)
    mapped = [s if get_instrument(s) else s for s in symbols]
    signals = [k for k in _SIGNAL_KW if k in low]
    lifecycle = [k for k in _LIFECYCLE_KW if k in low]
    orders = [k for k in _ORDER_KW if k in low]
    risk = [k for k in _RISK_KW if k in low]
    missing = []
    if not mapped:
        missing.append("交易标的（未在源码中识别出合约/代码）")
    if not signals:
        missing.append("入场/出场信号规则")
    return {"symbols": mapped, "lifecycle": lifecycle, "signals": signals,
            "orders": orders, "risk": risk, "missing": missing, "platform": platform}


def translate_strategy_draft(intent: dict) -> Optional[dict]:
    symbols = intent.get("symbols") or []
    if not symbols:
        return None
    symbol = symbols[0]
    inst = get_instrument(symbol)
    if inst is None:
        return None
    if inst.get("asset_type") == "etf":
        market, reference = "stock", "etf"
    elif inst.get("market") == "futures":
        market, reference = "futures", "futures"
    else:
        market, reference = "stock", "stock"
    name = f"{inst['name']}转写策略"
    return {
        "name": name,
        "description": f"由 {intent.get('platform', 'auto')} 平台源码转写（Agent 离线模板）",
        "market": market, "reference_market": reference, "symbols": [symbol],
        "code": ma_strategy_code(symbol, name),
    }
