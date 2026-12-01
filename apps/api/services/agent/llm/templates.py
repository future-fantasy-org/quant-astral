"""Chat prompt templates and deterministic (offline) strategy/factor code generators.

v3: no synthetic-market import; instrument list is a static catalog (market service
enriches the LLM prompt at runtime; resolution falls back to this list)."""
from __future__ import annotations

from typing import Optional

# static catalog subset (contract §1) used for symbol resolution and prompt fallback
INSTRUMENTS: list[dict] = [
    {"symbol": "600000.SH", "name": "浦发银行", "market": "stock", "asset_type": "stock"},
    {"symbol": "600519.SH", "name": "贵州茅台", "market": "stock", "asset_type": "stock"},
    {"symbol": "000001.SZ", "name": "平安银行", "market": "stock", "asset_type": "stock"},
    {"symbol": "600036.SH", "name": "招商银行", "market": "stock", "asset_type": "stock"},
    {"symbol": "000858.SZ", "name": "五粮液", "market": "stock", "asset_type": "stock"},
    {"symbol": "601318.SH", "name": "中国平安", "market": "stock", "asset_type": "stock"},
    {"symbol": "510300.SH", "name": "沪深300ETF", "market": "stock", "asset_type": "etf"},
    {"symbol": "510050.SH", "name": "上证50ETF", "market": "stock", "asset_type": "etf"},
    {"symbol": "159915.SZ", "name": "创业板ETF", "market": "stock", "asset_type": "etf"},
    {"symbol": "RB", "name": "螺纹钢", "market": "futures", "asset_type": "futures"},
    {"symbol": "CU", "name": "沪铜", "market": "futures", "asset_type": "futures"},
    {"symbol": "IF", "name": "沪深300股指", "market": "futures", "asset_type": "futures"},
    {"symbol": "AU", "name": "沪金", "market": "futures", "asset_type": "futures"},
    {"symbol": "SH000001", "name": "上证指数", "market": "stock", "asset_type": "index"},
]


# ------------------------------------------------------------------ chat templates

CHAT_TEMPLATES: list[dict] = [
    {"id": "tpl-stock-ma", "group": "策略-股票", "name": "双均线趋势策略", "market": "stock",
     "description": "生成经典快慢均线金叉买入、死叉卖出的股票策略，并可直接回测",
     "prompt": "帮我写一个双均线趋势跟踪策略，快线5日、慢线20日，标的用贵州茅台，生成后直接回测。",
     "auto_backtest": True},
    {"id": "tpl-stock-momentum", "group": "策略-股票", "name": "动量轮动策略", "market": "stock",
     "description": "按近20日动量在银行与白酒龙头间轮动持有",
     "prompt": "帮我写一个动量轮动策略：在招商银行和贵州茅台之间，每月持有近20日涨幅更高的一只。",
     "auto_backtest": False},
    {"id": "tpl-futures-dual", "group": "策略-期货", "name": "螺纹钢双均线策略", "market": "futures",
     "description": "螺纹钢主力快慢均线交叉开平仓（含多空双向）",
     "prompt": "写一个螺纹钢主力合约的双均线策略，金叉开多、死叉平多并开空，每次2手。",
     "auto_backtest": True},
    {"id": "tpl-futures-breakout", "group": "策略-期货", "name": "沪铜通道突破策略", "market": "futures",
     "description": "20日唐奇安通道突破入场、反向退出",
     "prompt": "写一个沪铜的20日通道突破策略：突破上轨开多，跌破下轨开空，回到中轨平仓。",
     "auto_backtest": False},
    {"id": "tpl-etf-ma", "group": "策略-ETF", "name": "沪深300ETF择时", "market": "etf",
     "description": "510300ETF 均线择时，趋势之上持有、之下空仓",
     "prompt": "写一个沪深300ETF(510300.SH)的均线择时策略：价格在20日线上方持有，跌破卖出。",
     "auto_backtest": True},
    {"id": "tpl-etf-pair", "group": "策略-ETF", "name": "ETF动量配对", "market": "etf",
     "description": "在上证50ETF与创业板ETF间按动量切换",
     "prompt": "写一个ETF动量策略：比较510050和159915近一月涨幅，持有强者。",
     "auto_backtest": False},
    {"id": "tpl-factor-momentum", "group": "因子", "name": "20日动量因子", "market": "stock",
     "description": "close / delay(close, 20) - 1 动量公式因子",
     "prompt": "帮我构建一个20日动量因子，公式用 close / delay(close, 20) - 1，并跑一次因子分析。"},
    {"id": "tpl-factor-vol", "group": "因子", "name": "波动率因子", "market": "futures",
     "description": "20日收益波动率 Python 因子",
     "prompt": "构建一个20日滚动波动率因子（Python 因子类），用于期货品种，并做因子分析。"},
    {"id": "tpl-market-snapshot", "group": "数据查询", "name": "标的行情快照",
     "description": "查询某标的最新价格与涨跌",
     "prompt": "查一下贵州茅台最新行情。"},
    {"id": "tpl-market-scan", "group": "数据查询", "name": "自选行情扫描",
     "description": "一次查询多只标的的涨跌与波动",
     "prompt": "帮我看一下600519、000858、510300最近的涨跌情况。"},
    {"id": "tpl-skill-risk", "group": "QuantSkill", "name": "市场风险雷达",
     "description": "运行 market_risk_radar 技能扫描组合年化波动与回撤",
     "prompt": "运行市场风险雷达技能，扫描600519、000858、600036的风险水平。"},
    {"id": "tpl-skill-cross", "group": "QuantSkill", "name": "均线交叉扫描",
     "description": "运行 ma_cross_scan 技能检测金叉/死叉",
     "prompt": "用均线交叉扫描技能看看600000和510300现在是什么信号。"},
    {"id": "tpl-tool-backtest", "group": "常用工具", "name": "回测当前策略",
     "description": "对当前激活策略发起一次回测",
     "prompt": "回测一下当前策略。"},
    {"id": "tpl-tool-translate", "group": "常用工具", "name": "外部策略转写",
     "description": "把通达信/文华/VN.py/MT5 代码转写为本平台策略",
     "prompt": "我有一段通达信公式，帮我转写成平台策略。"},
]


def templates_payload() -> list[dict]:
    return [dict(t) for t in CHAT_TEMPLATES]


# ------------------------------------------------------------------ symbol routing

import re as _re

# injectable remote resolver: fn(q) -> [{symbol, name}, ...] (default: market /market/instruments?q=)
_RESOLVER = None


def set_resolver(fn) -> None:
    global _RESOLVER
    _RESOLVER = fn


def _query_resolver(q: str) -> list[dict]:
    try:
        return [h for h in (_RESOLVER(q) or []) if isinstance(h, dict) and h.get("symbol")][:5]
    except Exception:
        return []


def _default_resolver(q: str) -> list[dict]:
    """Default resolver via market service (short timeout, empty on failure)."""
    from qalib import config
    from qalib.rpc import Rpc, RpcError
    rpc = Rpc(config.svc_url(config.PORT_MARKET), timeout=5.0)
    data = rpc.get(config.API_PREFIX + "/market/instruments",
                   params={"q": q, "limit": 5})
    return (data or {}).get("items") or []


def resolve_remote(q: str) -> list[dict]:
    """Resolve via injected resolver (tests/orchestrator) or the default market RPC."""
    if _RESOLVER is not None:
        return _query_resolver(q)
    try:
        return _default_resolver(q)
    except Exception:
        return []


_CODE_RE = _re.compile(r"\b(\d{6})(?:\.(SH|SZ|sh|sz))?\b")
_CJK_RUN_RE = _re.compile(r"[\u4e00-\u9fa5]{2,}")
_GENERIC_WORDS = {
    "策略", "均线", "双均线", "因子", "回测", "行情", "价格", "帮我", "写一个", "一个", "趋势",
    "跟踪", "量化", "金叉", "死叉", "转写", "分析", "查询", "查一下", "运行", "技能", "市场",
    "风险", "雷达", "平台", "代码", "标的", "生成", "创建", "动量", "轮动", "突破", "波动",
    "平台", "股票", "期货", "指数", "最新", "涨跌", "一下", "直接", "即可", "例如", "比如",
}
_FUTURES = {"RB", "CU", "IF", "AU"}


def normalize_symbol(token: str) -> Optional[str]:
    """Normalize a raw token to a platform symbol; None when not a valid format."""
    t = (token or "").strip().upper()
    if not t:
        return None
    if t in _FUTURES:
        return t
    if t.endswith(".SH") or t.endswith(".SZ"):
        head = t[:-3]
        return t if len(head) == 6 and head.isdigit() else None
    if len(t) == 6 and t.isdigit():
        return f"{t}.SH" if t.startswith("6") else f"{t}.SZ"
    return None


def extract_code_tokens(text: str) -> list[str]:
    """All normalized symbols appearing as 6-digit codes in the text."""
    out = []
    for m in _CODE_RE.finditer(text or ""):
        s = normalize_symbol(m.group(1))
        if s and s not in out:
            out.append(s)
    return out


def _name_candidates(run: str) -> list[str]:
    """Plausible stock-name fragments of a CJK run: strip generic quant words first,
    then whole segments, prefixes/suffixes and sliding windows (A-share names are 2-4 chars)."""
    stripped = run
    for w in sorted(_GENERIC_WORDS, key=len, reverse=True):
        stripped = stripped.replace(w, "\x00")
    segments = [s for s in _re.split("\x00+", stripped) if s and len(s) >= 2]
    segments = [s for s in segments if s not in _GENERIC_WORDS]
    cands: list[str] = []
    for seg in segments:
        cands.append(seg)
        for L in (4, 3, 2):
            if len(seg) > L:
                cands.append(seg[:L])
                cands.append(seg[-L:])
        for L in (4, 3):
            for i in range(len(seg) - L + 1):
                cands.append(seg[i:i + L])
    seen, out = set(), []
    for c in cands:
        if c and c not in seen and c not in _GENERIC_WORDS:
            seen.add(c)
            out.append(c)
    return out[:8]


def extract_cjk_candidates(text: str, max_runs: int = 2) -> list[str]:
    """CJK runs worth resolving, longest-prefix-first."""
    out = []
    for run in _CJK_RUN_RE.findall(text or ""):
        if not run or run in _GENERIC_WORDS:
            continue
        out.append(run)
    return out[:max_runs]


def resolve_name(name_or_code: str) -> Optional[dict]:
    """Resolve a name or raw code to {symbol, name} via the resolver."""
    q = (name_or_code or "").strip()
    if not q:
        return None
    code = normalize_symbol(q)
    if code:
        static = get_instrument(code)
        if static:
            return static
        return {"symbol": code, "name": code, "market": "stock", "asset_type": "stock", "source": "code"}
    hits = resolve_remote(q)
    if hits:
        return {**hits[0], "source": "remote"}
    for run in ([q] if _CJK_RUN_RE.fullmatch(q) else []):
        for cand in _name_candidates(run):
            hits = resolve_remote(cand)
            if hits:
                return {**hits[0], "source": "remote"}
    return None


def get_instrument(symbol: str) -> Optional[dict]:
    s = normalize_symbol(symbol) or (symbol or "").strip().upper()
    static = next((i for i in INSTRUMENTS if i["symbol"] == s), None)
    if static:
        return static
    if s in _FUTURES or (s and len(s) == 9 and s[6] == "." and s[:6].isdigit()):
        market = "futures" if s in _FUTURES else "stock"
        return {"symbol": s, "name": s, "market": market,
                "asset_type": "futures" if market == "futures" else "stock", "source": "code"}
    return None


def detect_instrument(text: str, remote: bool = True) -> Optional[dict]:
    """Static match first (earliest occurrence in text); then 6-digit codes; then remote name search."""
    if not text:
        return None
    best_pos: Optional[int] = None
    best_inst: Optional[dict] = None
    for inst in INSTRUMENTS:
        positions = [text.find(k) for k in (inst["symbol"], inst.get("name", "")) if k and k in text]
        if positions:
            pos = min(positions)
            if best_pos is None or pos < best_pos:
                best_pos, best_inst = pos, inst
    if best_inst is not None:
        return best_inst
    codes = extract_code_tokens(text)
    if codes:
        return get_instrument(codes[0])
    if remote:
        for run in extract_cjk_candidates(text):
            resolved = resolve_name(run)
            if resolved:
                return resolved
    return None


# ------------------------------------------------------------------ offline generators

STRATEGY_DOC = """策略代码规范（必须严格遵守，否则校验不通过）：
- 顶部定义 STRATEGY_PARAMS 字典字面量（如 {"symbols": ["600519.SH"], "fast": 5, "slow": 20}）。
- 必须定义 initialize(ctx) 与 handle_bar(ctx, data) 两个函数。
- 仅允许 import math / statistics，禁止 open/exec/eval/__import__/os./sys.。
- ctx API：ctx.params（STRATEGY_PARAMS 合并后的参数字典）、ctx.history(symbol, n)（返回最近 n 根日bar，
  每根 {"ts","o","h","l","c","v","a"}，按时间升序、不含当日）、ctx.buy(symbol, qty, reason)、
  ctx.sell(symbol, qty, reason)、ctx.positions（{symbol: {"qty","avg_cost",...}}）、ctx.log(msg)、ctx.date。
- data API：data.close(symbol) 取当日收盘价（可能为 None）。
- 期货用 ctx.open_long(contract, lots, reason) / ctx.close_long / ctx.open_short / ctx.close_short。
- 股票买入 qty 为股数（引擎自动取整到100股），期货 lots 为手数。下单次日开盘成交（T+1）。"""

STRATEGY_EXAMPLE = '''STRATEGY_PARAMS = {
    "symbols": ["600519.SH"],
    "fast": 5,
    "slow": 20,
    "lots": 1000,
}

def initialize(ctx):
    ctx.log("双均线策略初始化")

def handle_bar(ctx, data):
    p = ctx.params
    symbol = p["symbols"][0]
    fast = int(p["fast"])
    slow = int(p["slow"])
    hist = ctx.history(symbol, slow + 1)
    if len(hist) < slow + 1:
        return
    ma_f = sum(b["c"] for b in hist[-fast:]) / fast
    ma_s = sum(b["c"] for b in hist[-slow:]) / slow
    prev_f = sum(b["c"] for b in hist[-fast - 1:-1]) / fast
    prev_s = sum(b["c"] for b in hist[-slow - 1:-1]) / slow
    pos = ctx.positions.get(symbol)
    if prev_f <= prev_s and ma_f > ma_s and not pos:
        ctx.buy(symbol, int(p["lots"]), "金叉买入")
    elif prev_f >= prev_s and ma_f < ma_s and pos:
        ctx.sell(symbol, pos["qty"], "死叉卖出")'''


def ma_strategy_code(symbol: str, name: str, fast: int = 5, slow: int = 20, lots: Optional[int] = None) -> str:
    inst = get_instrument(symbol) or {}
    futures = inst.get("market") == "futures"
    if lots is None:
        lots = 2 if futures else 1000
    if futures:
        body = '''def handle_bar(ctx, data):
    p = ctx.params
    symbol = p["symbols"][0]
    fast = int(p["fast"])
    slow = int(p["slow"])
    lots = int(p["lots"])
    hist = ctx.history(symbol, slow + 1)
    if len(hist) < slow + 1:
        return
    ma_f = sum(b["c"] for b in hist[-fast:]) / fast
    ma_s = sum(b["c"] for b in hist[-slow:]) / slow
    prev_f = sum(b["c"] for b in hist[-fast - 1:-1]) / fast
    prev_s = sum(b["c"] for b in hist[-slow - 1:-1]) / slow
    long_pos = ctx.positions.get(symbol)
    short_pos = ctx.positions.get(symbol + "#S")
    if prev_f <= prev_s and ma_f > ma_s and not long_pos:
        if short_pos:
            ctx.close_short(symbol, short_pos["qty"], "金叉平空")
        ctx.open_long(symbol, lots, "金叉开多")
    elif prev_f >= prev_s and ma_f < ma_s and not short_pos:
        if long_pos:
            ctx.close_long(symbol, long_pos["qty"], "死叉平多")
        ctx.open_short(symbol, lots, "死叉开空")'''
    else:
        body = '''def handle_bar(ctx, data):
    p = ctx.params
    symbol = p["symbols"][0]
    fast = int(p["fast"])
    slow = int(p["slow"])
    hist = ctx.history(symbol, slow + 1)
    if len(hist) < slow + 1:
        return
    ma_f = sum(b["c"] for b in hist[-fast:]) / fast
    ma_s = sum(b["c"] for b in hist[-slow:]) / slow
    prev_f = sum(b["c"] for b in hist[-fast - 1:-1]) / fast
    prev_s = sum(b["c"] for b in hist[-slow - 1:-1]) / slow
    pos = ctx.positions.get(symbol)
    if prev_f <= prev_s and ma_f > ma_s and not pos:
        ctx.buy(symbol, int(p["lots"]), "金叉买入")
    elif prev_f >= prev_s and ma_f < ma_s and pos:
        ctx.sell(symbol, pos["qty"], "死叉卖出")'''
    return f'''STRATEGY_PARAMS = {{
    "symbols": ["{symbol}"],
    "fast": {fast},
    "slow": {slow},
    "lots": {lots},
}}

def initialize(ctx):
    ctx.log("{name} 初始化完成")

{body}'''


def momentum_factor_code(symbol: str = "", window: int = 20) -> str:
    return f"close / delay(close, {window}) - 1"


def volatility_factor_python(window: int = 20) -> str:
    return f'''import statistics

class VolatilityFactor(Factor):
    def compute(self, data):
        rets = data["returns"]
        if len(rets) < {window}:
            return [None] * len(rets)
        out = []
        for i in range(len(rets)):
            if i < {window}:
                out.append(None)
            else:
                out.append(statistics.pstdev(rets[i - {window} + 1:i + 1]))
        return out'''
