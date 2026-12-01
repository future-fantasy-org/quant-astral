"""agent-service owned SQLite (chat.sqlite3): conversations/messages/agent_runs/approvals/
conversation_artifacts/skills/skill_runs + skill catalog seed."""
from __future__ import annotations

from qalib.config import CHAT_DB
from qalib.db import Database

db = Database(CHAT_DB)

SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_message_at TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  parts TEXT NOT NULL DEFAULT '[]',
  feedback TEXT,
  status TEXT NOT NULL DEFAULT 'done',
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  input TEXT NOT NULL,
  model TEXT,
  reasoning_effort TEXT,
  approval_mode TEXT NOT NULL DEFAULT 'ask',
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  provider TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decision_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_artifacts (
  conversation_id TEXT NOT NULL,
  asset_type TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(conversation_id, asset_type, asset_id)
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  script TEXT NOT NULL,
  inputs TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS skill_runs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  conversation_id TEXT,
  chat_run_id TEXT,
  task_id TEXT NOT NULL,
  sandbox_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  exit_code INTEGER,
  validation_status TEXT NOT NULL DEFAULT 'unknown',
  command TEXT,
  stdout TEXT NOT NULL DEFAULT '',
  stderr TEXT NOT NULL DEFAULT '',
  artifacts TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS llm_models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'openai-compat',
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  reasoning_efforts TEXT NOT NULL DEFAULT '["low","medium","high"]',
  cost_per_call INTEGER NOT NULL DEFAULT 5,
  access_level TEXT NOT NULL DEFAULT 'public',
  enabled INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"""

# skill catalog + sandbox scripts (migrated from v2 app/models/seed.py)
SKILL_SCRIPTS: dict[str, str] = {
    "market_risk_radar": '''
import json, math, statistics
def _norm_syms(inputs, default):
    raw = inputs.get("symbols") or inputs.get("symbol") or default
    if isinstance(raw, str):
        raw = [s.strip() for s in raw.replace("，", ",").split(",") if s.strip()]
    return list(raw) if isinstance(raw, (list, tuple)) and raw else list(default)
def run(inputs, market_data):
    symbols = _norm_syms(inputs, ["600519.SH", "000858.SZ", "600036.SH"])
    rows = []
    for sym in symbols:
        bars = market_data.daily(sym, 120)
        if len(bars) < 3:
            rows.append({"symbol": sym, "note": "行情数据缺失"})
            continue
        rets = [(bars[i]["c"] / bars[i-1]["c"] - 1) for i in range(1, len(bars)) if bars[i-1]["c"]]
        vol = statistics.pstdev(rets) * math.sqrt(252) if rets else 0
        dd = 0; peak = -1
        for b in bars:
            peak = max(peak, b["c"]); dd = min(dd, b["c"] / peak - 1)
        rows.append({"symbol": sym, "annual_vol": round(vol, 4), "drawdown": round(dd, 4),
                     "last": bars[-1]["c"] if bars else None})
    levels = [r for r in rows if r.get("annual_vol", 0) > 0.35]
    return {"rows": rows, "high_risk": [r["symbol"] for r in levels],
            "missing_data": [r["symbol"] for r in rows if "note" in r]}
''',
    "ma_cross_scan": '''
import json
def _norm_syms(inputs, default):
    raw = inputs.get("symbols") or inputs.get("symbol") or default
    if isinstance(raw, str):
        raw = [s.strip() for s in raw.replace("，", ",").split(",") if s.strip()]
    return list(raw) if isinstance(raw, (list, tuple)) and raw else list(default)
def run(inputs, market_data):
    symbols = _norm_syms(inputs, ["600000.SH", "600519.SH", "000001.SZ", "510300.SH"])
    fast = int(inputs.get("fast", 5)); slow = int(inputs.get("slow", 20))
    out = []
    for sym in symbols:
        bars = market_data.daily(sym, slow + 5)
        if len(bars) < slow + 1:
            out.append({"symbol": sym, "signal": "no_data"})
            continue
        ma_f = sum(b["c"] for b in bars[-fast:]) / fast
        ma_s = sum(b["c"] for b in bars[-slow:]) / slow
        ma_f_p = sum(b["c"] for b in bars[-fast-1:-1]) / fast
        ma_s_p = sum(b["c"] for b in bars[-slow-1:-1]) / slow
        state = "golden" if ma_f > ma_s and ma_f_p <= ma_s_p else ("death" if ma_f < ma_s and ma_f_p >= ma_s_p else "none")
        out.append({"symbol": sym, "ma_fast": round(ma_f, 3), "ma_slow": round(ma_s, 3), "signal": state})
    return {"rows": out, "crossed": [r["symbol"] for r in out if r["signal"] not in ("none", "no_data")]}
''',
    "rolling_beta": '''
import math, statistics
def run(inputs, market_data):
    raw = inputs.get("symbol") or inputs.get("symbols") or "600519.SH"
    sym = raw[0] if isinstance(raw, list) and raw else str(raw).split(",")[0].strip()
    raw_w = inputs.get("window", 60)
    window = int(raw_w) if str(raw_w).isdigit() else 60
    bars = market_data.daily(sym, window + 30)
    bench = market_data.daily("SH000001", window + 30)
    if len(bars) < 10 or len(bench) < 10:
        return {"symbol": sym, "note": "行情数据缺失"}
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
    syms = inputs.get("symbols") if isinstance(inputs.get("symbols"), list) else []
    a = inputs.get("a") or (syms[0] if len(syms) > 0 else "600519.SH")
    b = inputs.get("b") or (syms[1] if len(syms) > 1 else "000858.SZ")
    raw_w = inputs.get("window", 90)
    window = int(raw_w) if str(raw_w).isdigit() else 90
    ba = market_data.daily(a, window + 10); bb = market_data.daily(b, window + 10)
    if len(ba) < 10 or len(bb) < 10:
        return {"pair": [a, b], "note": "行情数据缺失"}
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
def _norm_syms(inputs, default):
    raw = inputs.get("symbols") or inputs.get("symbol") or default
    if isinstance(raw, str):
        raw = [s.strip() for s in raw.replace("，", ",").split(",") if s.strip()]
    return list(raw) if isinstance(raw, (list, tuple)) and raw else list(default)
def run(inputs, market_data):
    symbols = _norm_syms(inputs, ["600036.SH", "601318.SH", "000001.SZ", "600000.SH"])
    rows = []
    for sym in symbols:
        bars = market_data.daily(sym, 60)
        if len(bars) < 30:
            rows.append({"symbol": sym, "crowding": "no_data"})
            continue
        vols = [b["v"] for b in bars[-20:]]
        base = statistics.mean([b["v"] for b in bars[-60:-20]] or [1])
        ratio = statistics.mean(vols) / base if base else 0
        ret = bars[-1]["c"] / bars[-21]["c"] - 1 if len(bars) > 21 else 0
        rows.append({"symbol": sym, "vol_ratio": round(ratio, 3), "ret_20d": round(ret, 4),
                     "crowding": "high" if ratio > 1.6 and ret > 0.1 else ("watch" if ratio > 1.2 else "normal")})
    return {"rows": rows, "high": [r["symbol"] for r in rows if r["crowding"] == "high"],
            "missing_data": [r["symbol"] for r in rows if r["crowding"] == "no_data"]}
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


def init_chat_db() -> None:
    import json
    from qalib import config
    db.init(SCHEMA)
    ts = now()
    with db.tx() as conn:
        for sid, name, desc, cat, inputs in SKILLS:
            conn.execute(
                "INSERT INTO skills(id, name, description, category, script, inputs) VALUES(?,?,?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, "
                "category=excluded.category, script=excluded.script, inputs=excluded.inputs",
                (sid, name, desc, cat, SKILL_SCRIPTS[sid], json.dumps(inputs, ensure_ascii=False)),
            )
        cnt = conn.execute("SELECT COUNT(*) FROM llm_models").fetchone()[0]
        if cnt == 0:
            default_id = config.LLM_MODEL or "agnes-3.0-flash"
            conn.execute(
                "INSERT INTO llm_models(id, name, provider, base_url, api_key, reasoning_efforts, cost_per_call, access_level, enabled, is_default, description, sort_order, created_at, updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    default_id,
                    default_id,
                    "openai-compat",
                    "",
                    "",
                    json.dumps(["low", "medium", "high"]),
                    int(config.COST_LLM_CALL),
                    "public",
                    1,
                    1,
                    "默认全员可用推理模型，支持标准策略生成与多轮工具调用",
                    10,
                    ts,
                    ts,
                ),
            )
            if default_id != "agnes-3.0-pro":
                conn.execute(
                    "INSERT INTO llm_models(id, name, provider, base_url, api_key, reasoning_efforts, cost_per_call, access_level, enabled, is_default, description, sort_order, created_at, updated_at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        "agnes-3.0-pro",
                        "agnes-3.0-pro",
                        "openai-compat",
                        "",
                        "",
                        json.dumps(["low", "medium", "high"]),
                        15,
                        "restricted",
                        1,
                        0,
                        "高阶量化研究与复杂代码推演模型（需管理员单独授权）",
                        20,
                        ts,
                        ts,
                    ),
                )


def now() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str = "") -> str:
    import uuid
    return f"{prefix}{uuid.uuid4().hex[:20]}"
