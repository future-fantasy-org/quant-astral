# 离线确定性编排：关键词路由 + 模板生成合法策略/因子代码（无网络依赖）
import json

from ..core import synthetic_market as sm

STOCK_TEMPLATE = '''STRATEGY_PARAMS = {{"symbols": {symbols}, "fast": {fast}, "slow": {slow}, "max_position_pct": 0.9}}

def initialize(ctx):
    ctx.log("均线交叉策略初始化: fast={fast}, slow={slow}")

def handle_bar(ctx, data):
    for sym in ctx.params["symbols"]:
        bars = data.bars(sym, ctx.params["slow"] + 1)
        if len(bars) < ctx.params["slow"] + 1:
            continue
        f = sum(b["c"] for b in bars[-ctx.params["fast"]:]) / ctx.params["fast"]
        s = sum(b["c"] for b in bars[-ctx.params["slow"]:]) / ctx.params["slow"]
        pos = ctx.positions.get(sym)
        if f > s and not pos:
            qty = int(ctx.cash * ctx.params["max_position_pct"] / len(ctx.params["symbols"]) / bars[-1]["c"] / 100) * 100
            if qty > 0:
                ctx.buy(sym, qty, "金叉")
        elif f < s and pos:
            ctx.sell(sym, pos.qty, "死叉")
'''

FUTURES_TEMPLATE = '''STRATEGY_PARAMS = {{"contracts": ["RB"], "n": 5, "lots": 2}}

def initialize(ctx):
    ctx.log("期货突破策略初始化")

def handle_bar(ctx, data):
    for c in ctx.params["contracts"]:
        bars = data.bars(c, ctx.params["n"] + 1)
        if len(bars) < ctx.params["n"] + 1:
            continue
        ma = sum(b["c"] for b in bars[-ctx.params["n"]:]) / ctx.params["n"]
        pos = ctx.positions.get(c)
        if bars[-1]["c"] > ma and not pos:
            ctx.open_long(c, ctx.params["lots"], "上穿均线")
        elif bars[-1]["c"] < ma and pos:
            ctx.close_long(c, pos.qty, "下穿均线")
'''

FACTOR_FORMULAS = {
    "momentum": "close / delay(close, 20) - 1",
    "volume": "rank(volume)",
    "volatility": "std(returns, 20)",
    "reversal": "-(close / delay(close, 5) - 1)",
}

PYTHON_FACTOR_TEMPLATE = '''class {cls}Factor(Factor):
    def compute(self, data):
        out = {{}}
        for sym, closes in data["close"].items():
            out[sym] = [c / closes[i - 20] - 1 if i >= 20 and closes[i - 20] else 0.0
                        for i, c in enumerate(closes)]
        return out
'''


# ---------- 意图路由 ----------

def route_intent(text: str) -> dict:
    """确定性关键词路由：{intent, market, kind, symbols}。"""
    t = text.lower()
    symbols = [i["symbol"] for i in sm.INSTRUMENTS if i["symbol"].lower() in t or i["name"] in text]
    is_futures = ("期货" in text or "螺纹" in text or "rb" in t or "cu" in t or "if" in t.split()
                  or any(s in sm.FUTURES_SYMBOLS for s in symbols))
    if any(k in text for k in ("转写", "转换", "移植")) and any(k in text for k in ("策略", "代码", "平台")):
        return {"intent": "translate", "symbols": symbols}
    if any(k in text for k in ("回测", "跑一下", "运行一下")):
        return {"intent": "backtest", "symbols": symbols}
    if any(k in text for k in ("因子分析", "ic", "IC", "分组")):
        return {"intent": "factor_analysis", "symbols": symbols}
    if "因子" in text and any(k in text for k in ("生成", "写", "创建", "定义", "构建", "帮我")):
        return {"intent": "create_factor", "symbols": symbols,
                "factor_kind": "volume" if "量" in text else ("波动" if "波动" in text else "momentum")}
    if any(k in text for k in ("行情", "价格", "多少钱", "走势", "快照", "涨跌")):
        return {"intent": "market", "symbols": symbols}
    if any(k in text for k in ("策略", "量化", "选股", "均线", "动量")) and \
            any(k in text for k in ("生成", "写", "创建", "构建", "帮我", "设计", "来一个", "做一个")):
        return {"intent": "create_strategy", "market": "futures" if is_futures else "stock", "symbols": symbols}
    if any(k in text for k in ("修改", "优化", "修复", "调整一下")):
        return {"intent": "edit", "symbols": symbols}
    if "分析" in text:
        return {"intent": "factor_analysis", "symbols": symbols}
    return {"intent": "chat", "symbols": symbols}


# ---------- 模板生成 ----------

def gen_strategy_draft(route: dict, text: str) -> dict:
    market = route.get("market", "stock")
    if market == "futures":
        code = FUTURES_TEMPLATE
        name = "期货均线突破策略"
    else:
        symbols = route.get("symbols") or sm.STOCK_POOLS["沪深300"]
        symbols = [s for s in symbols if s in sm.INSTRUMENT_MAP and sm.INSTRUMENT_MAP[s]["asset_type"] == "stock"] \
            or sm.STOCK_POOLS["沪深300"]
        code = STOCK_TEMPLATE.format(symbols=json.dumps(symbols, ensure_ascii=False), fast=5, slow=20)
        name = "股票均线交叉策略"
    return {"name": name, "description": f"由对话生成的{market}策略（离线模板）",
            "market": market, "reference_market": market, "code": code}


def gen_factor_draft(route: dict, text: str) -> dict:
    kind = route.get("factor_kind", "momentum")
    formula = FACTOR_FORMULAS.get(kind, FACTOR_FORMULAS["momentum"])
    name = {"momentum": "20日动量因子", "volume": "成交量排名因子",
            "volatility": "20日波动率因子", "reversal": "5日反转因子"}[kind]
    return {"name": name, "description": f"由对话生成的因子（离线模板）",
            "market": "stock", "code_type": "formula", "code": formula}


def gen_python_factor(cls: str = "Momentum") -> str:
    return PYTHON_FACTOR_TEMPLATE.format(cls=cls)


def chat_reply(text: str) -> str:
    return (f"已收到你的消息：「{text[:80]}」。当前为离线确定性编排模式（provider=offline，未配置 LLM_API_KEY）。"
            "你可以让我：生成股票/期货策略、创建因子、发起回测或因子分析、查询行情、转写外部策略。"
            "配置 LLM_API_KEY 后将切换到真实大模型编排。")

