"""因子分析引擎：IC / Rank IC / ICIR / IC 序列·分布·衰减·自相关 / 分组收益 / 多空 / 最新因子值。

口径标注：
- IC：因子值与未来 adjustment_cycle 交易日收益的 Pearson 相关，乘以 factor_direction。
- Rank IC：Spearman（秩相关）。
- ICIR：IC 序列均值 / 标准差（样本标准差）。
- 分组收益：每调仓日按因子值降序分组等权持有 future 收益，按复利累计。
- 输出带单位/口径说明（factor_data.units）。
"""
from __future__ import annotations

import ast
import math
import traceback
from typing import Any

from app.engine.factor_base import Factor
from app.services import market_data


# ---------------------------------------------------------------------------
# 统计工具
# ---------------------------------------------------------------------------


def pearson(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < 2 or n != len(ys):
        return None
    mx, my = sum(xs) / n, sum(ys) / n
    cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    vx = sum((x - mx) ** 2 for x in xs)
    vy = sum((y - my) ** 2 for y in ys)
    if vx <= 0 or vy <= 0:
        return None
    return cov / math.sqrt(vx * vy)


def spearman(xs: list[float], ys: list[float]) -> float | None:
    return pearson(_ranks(xs), _ranks(ys))


def _ranks(xs: list[float]) -> list[float]:
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    ranks = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        avg = (i + j) / 2 + 1
        for k in range(i, j + 1):
            ranks[order[k]] = avg
        i = j + 1
    return ranks


def _std(xs: list[float]) -> float | None:
    n = len(xs)
    if n < 2:
        return None
    m = sum(xs) / n
    return math.sqrt(sum((x - m) ** 2 for x in xs) / (n - 1))


# ---------------------------------------------------------------------------
# 公式解析：受限算子集 rank/zscore/ts_mean/std/delta/corr/abs/log
# ---------------------------------------------------------------------------

_ALLOWED_FUNCS = {"rank", "zscore", "ts_mean", "std", "delta", "corr", "abs", "log"}
_ALLOWED_VARS = {"close", "open", "high", "low", "volume", "amount"}


class _FormulaValidator(ast.NodeVisitor):
    def visit_Call(self, node: ast.Call) -> None:
        if isinstance(node.func, ast.Name):
            if node.func.id not in _ALLOWED_FUNCS:
                raise ValueError(f"不支持的算子: {node.func.id}")
        else:
            raise ValueError("公式仅支持白名单算子调用")
        for arg in node.args:
            self.visit(arg)
        for kw in node.keywords:
            self.visit(kw.value)

    def visit_Name(self, node: ast.Name) -> None:
        if isinstance(node.ctx, ast.Load) and node.id not in _ALLOWED_VARS:
            raise ValueError(f"未知变量: {node.id}")

    def visit_Attribute(self, node: ast.Attribute) -> None:
        raise ValueError("公式不支持属性访问")

    def generic_visit(self, node: ast.AST) -> None:
        super().generic_visit(node)


Series = dict[str, list[float]]  # symbol -> 历史序列（旧→新）
Panel = dict[str, Series]  # var -> Series


def _ts(f: list[float], n: int) -> list[float]:
    return f[-n:]


def _eval_formula_node(node: ast.AST, panel: Panel, symbols: list[str]) -> Any:
    """返回 dict[symbol, float]（逐标的）或 dict[symbol, dict] 的标量面板。"""
    if isinstance(node, ast.Expression):
        return _eval_formula_node(node.body, panel, symbols)
    if isinstance(node, ast.Name):
        return {s: list(panel[node.id][s]) for s in symbols if panel[node.id][s]}
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.BinOp):
        left = _eval_formula_node(node.left, panel, symbols)
        right = _eval_formula_node(node.right, panel, symbols)
        op = type(node.op)
        return {s: _apply_op(op, left[s], right[s]) for s in symbols if isinstance(left.get(s), (int, float)) and isinstance(right.get(s), (int, float))}
    if isinstance(node, ast.UnaryOp):
        v = _eval_formula_node(node.operand, panel, symbols)
        neg = isinstance(node.op, ast.USub)
        return {s: (-x if neg else x) for s, x in v.items() if isinstance(x, (int, float))}
    if isinstance(node, ast.Call):
        args = [_eval_formula_node(a, panel, symbols) for a in node.args]
        name = node.func.id  # type: ignore[attr-defined]
        return _call_op(name, args, symbols)
    raise ValueError(f"不支持的语法: {type(node).__name__}")


def _apply_op(op: type, a: Any, b: Any) -> float:
    if op is ast.Add:
        return a + b
    if op is ast.Sub:
        return a - b
    if op is ast.Mult:
        return a * b
    if op is ast.Div:
        return a / b if b else float("nan")
    raise ValueError("不支持的二元运算")


def _call_op(name: str, args: list[Any], symbols: list[str]) -> dict[str, float] | dict[str, list[float]]:
    if name in ("rank", "zscore"):
        values = args[0]
        keys = [s for s in symbols if isinstance(values.get(s), (int, float)) and math.isfinite(values[s])]
        if name == "rank":
            ranked = _ranks([values[s] for s in keys])
            n = len(keys)
            return {s: (r - 1) / (n - 1) if n > 1 else 0.0 for s, r in zip(keys, ranked)}
        m = sum(values[s] for s in keys) / len(keys) if keys else 0.0
        sd = _std([values[s] for s in keys]) if keys else None
        if sd in (None, 0):
            return {s: 0.0 for s in keys}
        return {s: (values[s] - m) / sd for s in keys}
    # 时序算子：输入 panel {symbol: list}
    series = args[0]
    n = int(args[1]) if len(args) > 1 and isinstance(args[1], int) else 2
    out: dict[str, Any] = {}
    for s, f in series.items():
        if not isinstance(f, list) or len(f) <= n:
            continue
        window = _ts(f, n)
        if name == "ts_mean":
            out[s] = sum(window) / len(window)
        elif name == "std":
            sd = _std(window)
            out[s] = sd if sd is not None else 0.0
        elif name == "delta":
            out[s] = f[-1] - f[-n - 1] if len(f) > n else float("nan")
        elif name == "corr" and len(args) >= 3 and isinstance(args[2], dict):
            other = args[2].get(s)
            if isinstance(other, list) and len(other) >= n:
                c = pearson(_ts(f, n), _ts(other, n))
                if c is not None:
                    out[s] = c
    if name == "corr" and len(args) >= 3 and all(isinstance(args[i], dict) for i in range(2)):
        pass  # 已处理
    return out


def eval_formula(formula: str, panel: Panel, symbols: list[str]) -> dict[str, float]:
    tree = ast.parse(formula, mode="eval")
    _FormulaValidator().visit(tree)
    result = _eval_formula_node(tree, panel, symbols)
    if not isinstance(result, dict):
        raise ValueError("公式结果必须是逐标的的因子值")
    return {s: float(v) for s, v in result.items() if isinstance(v, (int, float)) and math.isfinite(float(v))}


# ---------------------------------------------------------------------------
# 因子分析主流程
# ---------------------------------------------------------------------------


def build_panel(data: dict[str, list[dict[str, Any]]], day: str) -> tuple[Panel, list[str]]:
    """构造截至 day 的变量面板。"""
    panel: Panel = {}
    for var in _ALLOWED_VARS:
        series: Series = {}
        for sym, bars in data.items():
            series[sym] = [float(b.get(var, 0.0) or 0.0) for b in bars if b["ts"] <= day]
        panel[var] = series
    symbols = [s for s, bars in data.items() if any(b["ts"] <= day for b in bars)]
    return panel, symbols


def compute_python_factor_values(code: str, bars: dict[str, list[dict[str, Any]]]) -> dict[str, float]:
    module: dict[str, Any] = {"__name__": "user_factor"}
    exec(compile(code, "<factor>", "exec"), module)  # noqa: S102
    factor_cls = None
    for obj in module.values():
        if isinstance(obj, type) and issubclass(obj, Factor) and obj is not Factor:
            factor_cls = obj
            break
    if factor_cls is None:
        raise ValueError("因子代码需定义唯一继承 Factor 的类")
    values = factor_cls().compute(bars)
    return {s: float(v) for s, v in values.items() if isinstance(v, (int, float)) and math.isfinite(float(v))}


def analyze_factor(
    code: str,
    code_type: str,
    params: dict[str, Any],
    market: str = "stock",
    data: dict[str, list[dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """执行因子分析；返回结果 dict（不含 ok/error 包装）。"""
    start = str(params.get("period_start", "20240101"))
    end = str(params.get("period_end", "20241231"))
    cycle = max(int(params.get("adjustment_cycle", 5) or 5), 1)
    group_number = max(int(params.get("group_number", 5) or 5), 2)
    direction = 1 if int(params.get("factor_direction", 1) or 1) >= 0 else -1
    pool = params.get("stock_pool")
    symbols = market_data.stock_pool(pool, market)

    if data is None:
        data = {s: market_data.get_klines(market, s, "1d", start, end) for s in symbols}
    all_days = market_data.trading_days(start, end)
    close_by_day: dict[str, dict[str, float]] = {}
    for sym, bars in data.items():
        for b in bars:
            close_by_day.setdefault(b["ts"], {})[sym] = b["close"]
    days = [d for d in all_days if d in close_by_day]

    rebalance_dates = days[cycle::cycle]
    if len(rebalance_dates) < 2:
        raise ValueError("样本不足：调仓期数量少于 2，无法计算 IC")

    ic_series: list[dict[str, Any]] = []
    group_cum: dict[int, float] = {g: 1.0 for g in range(1, group_number + 1)}
    group_curve: list[dict[str, Any]] = []
    long_short_curve: list[dict[str, Any]] = []
    last_values: dict[str, float] = {}
    last_date = ""

    for i, day in enumerate(rebalance_dates):
        bars = {
            sym: [b for b in data[sym] if b["ts"] <= day] for sym in data
        }
        if code_type == "python":
            values = compute_python_factor_values(code, bars)
        else:
            panel, syms_today = build_panel(data, day)
            values = eval_formula(code, panel, syms_today)
        fwd: dict[str, float] = {}
        for sym in values:
            c0 = close_by_day[day].get(sym)
            j = days.index(day) + cycle
            if j < len(days):
                c1 = close_by_day[days[j]].get(sym)
                if c0 and c1:
                    fwd[sym] = c1 / c0 - 1.0
        common = sorted(set(values) & set(fwd))
        if len(common) < 3:
            continue
        xs = [values[s] * direction for s in common]
        ys = [fwd[s] for s in common]
        ic = pearson(xs, ys)
        ric = spearman(xs, ys)
        ic_series.append(
            {
                "ts": day,
                "ic": ic,
                "rank_ic": ric,
                "n": len(common),
            }
        )
        # 分组
        ordered = sorted(common, key=lambda s: values[s] * direction, reverse=True)
        size = max(len(ordered) // group_number, 1)
        for g in range(1, group_number + 1):
            chunk = ordered[(g - 1) * size: g * size if g < group_number else len(ordered)]
            if not chunk:
                continue
            ret = sum(fwd[s] for s in chunk) / len(chunk)
            group_cum[g] *= 1 + ret
        group_curve.append({"ts": day, **{f"group_{g}": round(group_cum[g] - 1, 6) for g in group_cum}})
        ls = group_cum[1] / group_cum[group_number] - 1 if group_cum.get(group_number) else None
        if ls is not None:
            long_short_curve.append({"ts": day, "long_short": round(ls, 6)})
        last_values = values
        last_date = day

    ics = [p["ic"] for p in ic_series if p["ic"] is not None]
    rics = [p["rank_ic"] for p in ic_series if p["rank_ic"] is not None]
    ic_mean = sum(ics) / len(ics) if ics else None
    ric_mean = sum(rics) / len(rics) if rics else None
    ic_sd = _std(ics) if len(ics) >= 2 else None
    icir = ic_mean / ic_sd if (ic_mean is not None and ic_sd not in (None, 0)) else None
    ric_sd = _std(rics) if len(rics) >= 2 else None
    ricir = ric_mean / ric_sd if (ric_mean is not None and ric_sd not in (None, 0)) else None

    # IC 衰减：以 1..5 倍调仓周期的前瞻收益重算 IC 均值
    ic_decay: list[dict[str, Any]] = []
    max_lag = min(5, (len(days) - 1) // cycle)
    factor_cache: dict[str, dict[str, float]] = {}
    for lag in range(1, max_lag + 1):
        lag_ics: list[float] = []
        for day in rebalance_dates[:-1]:
            values = factor_cache.get(day)
            if values is None:
                bars = {sym: [b for b in data[sym] if b["ts"] <= day] for sym in data}
                try:
                    if code_type == "python":
                        values = compute_python_factor_values(code, bars)
                    else:
                        panel, syms_today = build_panel(data, day)
                        values = eval_formula(code, panel, syms_today)
                except Exception:
                    values = {}
                factor_cache[day] = values
            j = days.index(day) + cycle * lag
            if j >= len(days):
                continue
            c0 = close_by_day[day]
            c1 = close_by_day[days[j]]
            xs, ys = [], []
            for sym, v in values.items():
                if sym in c0 and sym in c1 and c0[sym] and c1[sym]:
                    xs.append(v * direction)
                    ys.append(c1[sym] / c0[sym] - 1.0)
            if len(xs) >= 3:
                c = pearson(xs, ys)
                if c is not None:
                    lag_ics.append(c)
        ic_decay.append(
            {
                "lag": lag,
                "ic_mean": sum(lag_ics) / len(lag_ics) if lag_ics else None,
                "unit": "相关系数",
            }
        )

    # IC 自相关（lag=1）
    ic_autocorr = pearson(ics[:-1], ics[1:]) if len(ics) >= 3 else None

    # IC 分布直方图（10 桶）
    distribution: list[dict[str, Any]] = []
    if len(ics) >= 2:
        lo, hi = min(ics), max(ics)
        if hi > lo:
            width = (hi - lo) / 10
            counts = [0] * 10
            for v in ics:
                idx = min(int((v - lo) / width), 9)
                counts[idx] += 1
            distribution = [
                {
                    "bucket": round(lo + width * (i + 0.5), 4),
                    "count": counts[i],
                }
                for i in range(10)
            ]

    top = sorted(last_values.items(), key=lambda kv: kv[1] * direction, reverse=True)[:10]
    last_date_top_factor = [
        {"ts": last_date, "symbol": s, "factor_value": round(v, 6)} for s, v in top
    ]

    group_return = [
        {
            "group": g,
            "cumulative_return": round(group_cum[g] - 1, 6),
            "annualized_unit": "区间复利累计收益率",
            "description": f"按因子值（方向 {direction:+d}）降序第 {g} 组，等权持有调仓周期收益",
        }
        for g in sorted(group_cum)
    ]

    return {
        "factor_data": {
            "ic_mean": ic_mean,
            "rank_ic_mean": ric_mean,
            "icir": icir,
            "rank_icir": ricir,
            "ic_std": ic_sd,
            "ic_count": len(ics),
            "units": {
                "ic_mean": "相关系数，因子值×factor_direction 与未来 adjustment_cycle 日收益的 Pearson 相关",
                "rank_ic_mean": "Spearman 秩相关",
                "icir": "IC 均值 / IC 样本标准差",
                "cumulative_return": "复利累计收益率（小数）",
                "factor_value": "原始因子值（无量纲依公式而定）",
            },
            "params_applied": {
                "adjustment_cycle": cycle,
                "group_number": group_number,
                "factor_direction": direction,
                "stock_pool": pool,
                "symbols": symbols,
            },
        },
        "ic_series": ic_series,
        "ic_distribution": distribution,
        "ic_decay": ic_decay,
        "ic_autocorr": ic_autocorr,
        "group_curve": group_curve,
        "group_return": group_return,
        "long_short_curve": long_short_curve,
        "last_date_top_factor": last_date_top_factor,
    }


def execute_factor_safe(
    code: str,
    code_type: str,
    params: dict[str, Any],
    market: str = "stock",
) -> dict[str, Any]:
    try:
        return {"ok": True, "result": analyze_factor(code, code_type, params, market)}
    except Exception as exc:
        tb = traceback.format_exc().strip().splitlines()
        return {"ok": False, "error": tb[-1] if tb else str(exc)}
