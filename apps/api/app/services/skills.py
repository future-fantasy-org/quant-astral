"""QuantSkill 内置目录与脚本模板。

技能 = 内置 Python 脚本模板：由 runner 注入 data.json（合成行情），脚本计算并产出文件。
脚本模板可注入（测试可用坏脚本验证失败路径）。
"""
from __future__ import annotations

import json
from typing import Any

SKILL_CATALOG: list[dict[str, str]] = [
    {
        "id": "market-risk-radar",
        "name": "市场风险雷达",
        "description": "对多标的计算年化波动率、最大回撤与夏普比率，输出风险指标表。",
    },
    {
        "id": "ma-cross",
        "name": "均线交叉",
        "description": "计算 MA5/MA20 金叉死叉信号序列，输出信号表。",
    },
    {
        "id": "rolling-beta",
        "name": "滚动 Beta",
        "description": "计算两标的 60 日滚动 Beta 序列并输出。",
    },
    {
        "id": "pair-correlation",
        "name": "配对相关性",
        "description": "计算多标的收盘价收益率相关矩阵。",
    },
    {
        "id": "money-crowding",
        "name": "资金拥挤监控",
        "description": "计算成交额在滚动窗口中的分位，识别拥挤区间。",
    },
]


def find_skill(skill_id: str) -> dict[str, str] | None:
    for s in SKILL_CATALOG:
        if s["id"] == skill_id:
            return s
    return None


def search_skills(q: str | None) -> list[dict[str, str]]:
    if not q:
        return list(SKILL_CATALOG)
    ql = q.lower()
    return [
        s
        for s in SKILL_CATALOG
        if ql in s["name"].lower() or ql in s["description"].lower() or ql in s["id"].lower()
    ]


# 默认数据上下文：各技能取的标的与窗口
DEFAULT_CONTEXT: dict[str, Any] = {
    "symbols": ["600000.SH", "600036.SH", "000001.SZ", "000002.SZ"],
    "benchmark": "000001.SH",
    "start": "20240101",
    "end": "20241231",
    "window": 60,
}

_SKILL_DATA_SPEC: dict[str, dict[str, Any]] = {
    "market-risk-radar": {"symbols": DEFAULT_CONTEXT["symbols"]},
    "ma-cross": {"symbols": ["600000.SH"]},
    "rolling-beta": {"symbols": ["600000.SH", "000001.SH"]},
    "pair-correlation": {"symbols": DEFAULT_CONTEXT["symbols"]},
    "money-crowding": {"symbols": ["600000.SH"]},
}


def build_data_context(skill_id: str) -> dict[str, Any]:
    spec = _SKILL_DATA_SPEC.get(skill_id, {})
    ctx = dict(DEFAULT_CONTEXT)
    ctx.update(spec)
    return ctx


# ---------------------------------------------------------------------------
# 脚本模板：读取 data.json，计算，输出 CSV / Markdown。不访问网络与环境。
# ---------------------------------------------------------------------------

_COMMON_PRELUDE = r'''
import csv, json, math

def load():
    with open("data.json", "r", encoding="utf-8") as f:
        return json.load(f)

def closes_of(data, symbol):
    return [b["close"] for b in data["series"][symbol]]

def pct(x):
    return round(x * 100, 4)

def write_csv(path, header, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)

def write_report(path, lines):
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
'''


def _template_risk() -> str:
    return (
        _COMMON_PRELUDE
        + r'''

data = load()
lines = ["# 市场风险雷达", "", "| 标的 | 年化波动率 | 最大回撤 | 夏普 |", "|---|---|---|---|"]
rows = []
for sym, bars in data["series"].items():
    closes = [b["close"] for b in bars]
    rets = [(closes[i] / closes[i-1] - 1) for i in range(1, len(closes))]
    mean = sum(rets) / len(rets)
    var = sum((r - mean) ** 2 for r in rets) / max(1, len(rets) - 1)
    vol = math.sqrt(var) * math.sqrt(252)
    peak, mdd = closes[0], 0.0
    for c in closes:
        peak = max(peak, c)
        mdd = min(mdd, c / peak - 1)
    rf = 0.02
    sharpe = (mean * 252 - rf) / vol if vol > 0 else 0.0
    rows.append([sym, pct(vol), pct(mdd), round(sharpe, 4)])
    lines.append(f"| {sym} | {pct(vol)}% | {pct(mdd)}% | {round(sharpe,4)} |")
write_csv("risk_radar.csv", ["symbol", "annual_vol_pct", "max_drawdown_pct", "sharpe"], rows)
lines += ["", "口径：日收益率、252 交易日年化、夏普以 2% 无风险利率。"]
write_report("report.md", lines)
print("risk radar done:", len(rows), "symbols")
'''
    )


def _template_ma_cross() -> str:
    return (
        _COMMON_PRELUDE
        + r'''

def sma(xs, n):
    out = []
    for i in range(len(xs)):
        if i + 1 < n:
            out.append(None)
        else:
            out.append(sum(xs[i+1-n:i+1]) / n)
    return out

data = load()
rows, lines = [], ["# 均线交叉信号", "", "| 日期 | 信号 | MA5 | MA20 |", "|---|---|---|---|"]
for sym, bars in data["series"].items():
    closes = [b["close"] for b in bars]
    ma5, ma20 = sma(closes, 5), sma(closes, 20)
    prev_diff = None
    for i in range(len(closes)):
        if ma5[i] is None or ma20[i] is None:
            continue
        diff = ma5[i] - ma20[i]
        if prev_diff is not None and prev_diff <= 0 < diff:
            sig = "golden_cross"
        elif prev_diff is not None and prev_diff >= 0 > diff:
            sig = "death_cross"
        else:
            sig = None
        if sig:
            rows.append([bars[i]["ts"], sym, sig, round(ma5[i], 3), round(ma20[i], 3)])
            lines.append(f"| {bars[i]['ts']} | {sym} {sig} | {round(ma5[i],3)} | {round(ma20[i],3)} |")
        prev_diff = diff
write_csv("signals.csv", ["ts", "symbol", "signal", "ma5", "ma20"], rows)
write_report("report.md", lines)
print("ma cross done:", len(rows), "signals")
'''
    )


def _template_rolling_beta() -> str:
    return (
        _COMMON_PRELUDE
        + r'''

data = load()
syms = list(data["series"].keys())
if len(syms) < 2:
    raise SystemExit("rolling beta 需要两个标的")
asset, bench = syms[0], syms[1]
a = closes_of(data, asset)
b = closes_of(data, bench)
n_obs = min(len(a), len(b))
a, b = a[:n_obs], b[:n_obs]
ra = [(a[i]/a[i-1]-1) for i in range(1, n_obs)]
rb = [(b[i]/b[i-1]-1) for i in range(1, n_obs)]
ts = [bars["ts"] for bars in data["series"][asset]][1:][:len(ra)]
W = int(data.get("window", 60))
rows, lines = [], ["# 滚动 Beta（%d 日窗口）" % W, "", "| 日期 | beta |", "|---|---|"]
for i in range(W, len(ra) + 1):
    wa, wb = ra[i-W:i], rb[i-W:i]
    mb, ma_ = sum(wb)/W, sum(wa)/W
    cov = sum((wa[k]-ma_)*(wb[k]-mb) for k in range(W)) / (W-1)
    var = sum((wb[k]-mb)**2 for k in range(W)) / (W-1)
    beta = cov/var if var > 0 else 0.0
    rows.append([ts[i-1], round(beta, 4)])
    if i == W or (i-W) % 20 == 0:
        lines.append(f"| {ts[i-1]} | {round(beta,4)} |")
write_csv("rolling_beta.csv", ["ts", "beta"], rows)
write_report("report.md", lines)
print("rolling beta done:", len(rows), "points")
'''
    )


def _template_pair_corr() -> str:
    return (
        _COMMON_PRELUDE
        + r'''

data = load()
syms = list(data["series"].keys())
rets = {}
for sym in syms:
    cs = closes_of(data, sym)
    rets[sym] = [(cs[i]/cs[i-1]-1) for i in range(1, len(cs))]
n = min(len(v) for v in rets.values())
def corr(x, y):
    mx, my = sum(x)/len(x), sum(y)/len(y)
    cov = sum((x[k]-mx)*(y[k]-my) for k in range(len(x)))
    vx = sum((v-mx)**2 for v in x)
    vy = sum((v-my)**2 for v in y)
    return cov/math.sqrt(vx*vy) if vx > 0 and vy > 0 else 0.0
rows = []
lines = ["# 配对相关性（收益率）", "", "| | " + " | ".join(syms) + " |", "|---|" + "---|"*len(syms)]
for i, si in enumerate(syms):
    line = [si]
    for j, sj in enumerate(syms):
        c = round(corr(rets[si][:n], rets[sj][:n]), 4)
        rows.append([si, sj, c])
        line.append(str(c))
    lines.append("| " + " | ".join(line) + " |")
write_csv("corr_matrix.csv", ["symbol_a", "symbol_b", "corr"], rows)
write_report("report.md", lines)
print("pair corr done:", len(syms), "symbols")
'''
    )


def _template_crowding() -> str:
    return (
        _COMMON_PRELUDE
        + r'''

data = load()
W = int(data.get("window", 60))
rows, lines = [], ["# 资金拥挤监控", "", "| 日期 | 成交额分位 |", "|---|---|"]
for sym, bars in data["series"].items():
    amounts = [b["amount"] for b in bars]
    ts = [b["ts"] for b in bars]
    for i in range(W, len(amounts)+1):
        win = sorted(amounts[i-W:i])
        x = amounts[i-1]
        # 分位：窗口内严格小于 x 的比例
        q = sum(1 for v in win if v < x) / W
        rows.append([ts[i-1], sym, round(q, 4)])
        if q >= 0.9:
            lines.append(f"| {ts[i-1]} | {sym} {round(q,4)} |")
write_csv("crowding.csv", ["ts", "symbol", "amount_quantile"], rows)
lines = lines[:4] + [f"高分位（>=0.9）样本 {max(0, len(rows))} 行详见 crowding.csv"] + lines[4:]
write_report("report.md", lines)
print("crowding done:", len(rows), "rows")
'''
    )


TEMPLATES: dict[str, Any] = {
    "market-risk-radar": _template_risk,
    "ma-cross": _template_ma_cross,
    "rolling-beta": _template_rolling_beta,
    "pair-correlation": _template_pair_corr,
    "money-crowding": _template_crowding,
}


def render_script(skill_id: str) -> str:
    tmpl = TEMPLATES.get(skill_id)
    if tmpl is None:
        raise KeyError(f"未知技能 {skill_id}")
    return tmpl()


def skill_snapshot_dict(run: Any) -> dict[str, Any]:
    """SkillRunModel → 快照 dict（含 artifacts download_url）。"""
    artifacts = []
    for a in run.artifacts or []:
        item = dict(a)
        item["download_url"] = f"/quant-skill-runs/{run.skill_id}/{run.run_id}/files/{a['path']}"
        artifacts.append(item)
    return {
        "id": run.id,
        "run_id": run.run_id,
        "skill_id": run.skill_id,
        "conversation_id": run.conversation_id,
        "chat_run_id": run.chat_run_id,
        "task_id": run.task_id,
        "sandbox_id": run.sandbox_id,
        "status": run.status,
        "exit_code": run.exit_code,
        "validation_status": run.validation_status,
        "command": run.command,
        "stdout": run.stdout,
        "stderr": run.stderr,
        "stdout_truncated": bool(run.stdout_truncated),
        "stderr_truncated": bool(run.stderr_truncated),
        "artifacts": artifacts,
        "artifacts_truncated": bool(run.artifacts_truncated),
        "error": run.error,
        "created_at": run.created_at.isoformat(),
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
    }
