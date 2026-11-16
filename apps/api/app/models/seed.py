"""Startup seed: demo user, wallet, skill catalog."""
from __future__ import annotations

import sqlite3
import uuid
from datetime import datetime, timezone

from ..core.auth import hash_password

SKILL_SCRIPTS: dict[str, str] = {
    "market_risk_radar": '''
import json, math, statistics
def run(inputs, market_data):
    symbols = inputs.get("symbols", ["600519.SH", "000858.SZ", "600036.SH"])
    rows = []
    for sym in symbols:
        bars = market_data.daily(sym, 120)
        rets = [(bars[i]["c"] / bars[i-1]["c"] - 1) for i in range(1, len(bars)) if bars[i-1]["c"]]
        vol = statistics.pstdev(rets) * math.sqrt(252) if rets else 0
        dd = 0; peak = -1
        for b in bars:
            peak = max(peak, b["c"]); dd = min(dd, b["c"] / peak - 1)
        rows.append({"symbol": sym, "annual_vol": round(vol, 4), "drawdown": round(dd, 4),
                     "last": bars[-1]["c"] if bars else None})
    levels = [r for r in rows if r["annual_vol"] > 0.35]
    return {"rows": rows, "high_risk": [r["symbol"] for r in levels]}
''',
    "ma_cross_scan": '''
import json
def run(inputs, market_data):
    symbols = inputs.get("symbols", ["600000.SH", "600519.SH", "000001.SZ", "510300.SH"])
    fast = int(inputs.get("fast", 5)); slow = int(inputs.get("slow", 20))
    out = []
    for sym in symbols:
        bars = market_data.daily(sym, slow + 5)
        if len(bars) < slow + 1: continue
        ma_f = sum(b["c"] for b in bars[-fast:]) / fast
        ma_s = sum(b["c"] for b in bars[-slow:]) / slow
        ma_f_p = sum(b["c"] for b in bars[-fast-1:-1]) / fast
        ma_s_p = sum(b["c"] for b in bars[-slow-1:-1]) / slow
        state = "golden" if ma_f > ma_s and ma_f_p <= ma_s_p else ("death" if ma_f < ma_s and ma_f_p >= ma_s_p else "none")
        out.append({"symbol": sym, "ma_fast": round(ma_f, 3), "ma_slow": round(ma_s, 3), "signal": state})
    return {"rows": out, "crossed": [r["symbol"] for r in out if r["signal"] != "none"]}
''',
    "rolling_beta": '''
import math, statistics
def run(inputs, market_data):
    sym = inputs.get("symbol", "600519.SH"); window = int(inputs.get("window", 60))
    bars = market_data.daily(sym, window + 30)
    bench = market_data.daily("SH000001", window + 30)
    n = min(len(bars), len(bench), window + 5)
    sr = [bars[-i]["c"] / bars[-i-1]["c"] - 1 for i in range(n, 1, -1)]
    br = [bench[-i]["c"] / bench[-i-1]["c"] - 1 for i in range(n, 1, -1)]
    cov = sum((a - statistics.mean(sr)) * (b - statistics.mean(br)) for a, b in zip(sr, br))
    var = sum((b - statistics.mean(br)) ** 2 for b in br)
    beta = cov / var if var else 0
    return {"symbol": sym, "window": window, "beta": round(beta, 4), "alpha_daily": round(statistics.mean(sr) - beta * statistics.mean(br), 6)}
''',
    "pair_correlation": '''
import math, statistics
def run(inputs, market_data):
    a = inputs.get("a", "600519.SH"); b = inputs.get("b", "000858.SZ"); window = int(inputs.get("window", 90))
    ba = market_data.daily(a, window + 10); bb = market_data.daily(b, window + 10)
    n = min(len(ba), len(bb), window + 5)
    ra = [math.log(ba[-i]["c"] / ba[-i-1]["c"]) for i in range(n, 1, -1)]
    rb = [math.log(bb[-i]["c"] / bb[-i-1]["c"]) for i in range(n, 1, -1)]
    ma, mb = statistics.mean(ra), statistics.mean(rb)
    num = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    den = math.sqrt(sum((x - ma) ** 2 for x in ra) * sum((y - mb) ** 2 for y in rb))
    corr = num / den if den else 0
    spread = [x - y for x, y in zip(ra, rb)]
    return {"pair": [a, b], "window": window, "correlation": round(corr, 4),
            "spread_mean": round(statistics.mean(spread), 6), "spread_std": round(statistics.pstdev(spread), 6),
            "zscore": round((spread[-1] - statistics.mean(spread)) / (statistics.pstdev(spread) or 1), 3)}
''',
    "crowding_monitor": '''
import statistics
def run(inputs, market_data):
    symbols = inputs.get("symbols", ["600036.SH", "601318.SH", "000001.SZ", "600000.SH"])
    rows = []
    for sym in symbols:
        bars = market_data.daily(sym, 60)
        if len(bars) < 30: continue
        vols = [b["v"] for b in bars[-20:]]
        base = statistics.mean([b["v"] for b in bars[-60:-20]] or [1])
        ratio = statistics.mean(vols) / base if base else 0
        ret = bars[-1]["c"] / bars[-21]["c"] - 1 if len(bars) > 21 else 0
        rows.append({"symbol": sym, "vol_ratio": round(ratio, 3), "ret_20d": round(ret, 4),
                     "crowding": "high" if ratio > 1.6 and ret > 0.1 else ("watch" if ratio > 1.2 else "normal")})
    return {"rows": rows, "high": [r["symbol"] for r in rows if r["crowding"] == "high"]}
''',
}

SKILLS = [
    ("market_risk_radar", "市场风险雷达", "扫描标的组合的年化波动、回撤与风险等级", "risk",
     [{"key": "symbols", "label": "标的列表", "type": "text"}]),
    ("ma_cross_scan", "均线交叉扫描", "检测标的快慢均线金叉/死叉信号", "signal",
     [{"key": "fast", "label": "快线周期", "type": "number"}, {"key": "slow", "label": "慢线周期", "type": "number"}, {"key": "symbols", "label": "标的列表", "type": "text"}]),
    ("rolling_beta", "滚动 Beta", "计算标的相对基准指数的滚动 Beta 与日 Alpha", "risk",
     [{"key": "symbol", "label": "标的", "type": "text"}, {"key": "window", "label": "窗口(日)", "type": "number"}]),
    ("pair_correlation", "配对相关性", "两标的对数收益相关性、价差统计与 Z 分数", "stats",
     [{"key": "a", "label": "标的 A", "type": "text"}, {"key": "b", "label": "标的 B", "type": "text"}, {"key": "window", "label": "窗口(日)", "type": "number"}]),
    ("crowding_monitor", "资金拥挤监控", "成交量放大 + 涨幅识别交易拥挤度", "flows",
     [{"key": "symbols", "label": "标的列表", "type": "text"}]),
]


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def run_seed(conn: sqlite3.Connection) -> None:
    demo = conn.execute("SELECT id FROM users WHERE username='demo'").fetchone()
    if not demo:
        uid = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO users(id, username, password, created_at) VALUES(?,?,?,?)",
            (uid, "demo", hash_password("demo123"), now()),
        )
        conn.execute(
            "INSERT OR IGNORE INTO wallets(user_id, updated_at) VALUES(?,?)", (uid, now())
        )
    for sid, name, desc, cat, inputs in SKILLS:
        row = conn.execute("SELECT id FROM skills WHERE id=?", (sid,)).fetchone()
        if not row:
            conn.execute(
                "INSERT INTO skills(id, name, description, category, script, inputs) VALUES(?,?,?,?,?,?)",
                (sid, name, desc, cat, SKILL_SCRIPTS[sid], __import__("json").dumps(inputs, ensure_ascii=False)),
            )
    conn.commit()
