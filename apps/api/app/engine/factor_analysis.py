"""Factor analysis engine: formula & python factor evaluation, IC / grouping / decay."""
from __future__ import annotations

import ast
import math
import statistics
from typing import Any, Optional

from .backtest import build_namespace

LOOKBACK = 120


# ---------------- formula language ----------------
class _FormulaEval(ast.NodeVisitor):
    ALLOWED_FUNCS_1 = {"rank", "log", "abs", "sign"}
    ALLOWED_FUNCS_2 = {"mean", "std", "ts_max", "ts_min", "ts_rank", "delay"}

    def __init__(self, fields: dict[str, list[float]]):
        self.fields = fields

    def visit_Expression(self, node):  # noqa: N802
        return self.visit(node.body)

    def visit_Constant(self, node):  # noqa: N802
        return float(node.value)

    def visit_Name(self, node):  # noqa: N802
        if node.id in self.fields:
            return self.fields[node.id]
        raise ValueError(f"未知字段: {node.id}")

    def visit_BinOp(self, node):  # noqa: N802
        a, b = self.visit(node.left), self.visit(node.right)
        scalar_a, scalar_b = isinstance(a, float), isinstance(b, float)
        import operator as op
        binops = {ast.Add: op.add, ast.Sub: op.sub, ast.Mult: op.mul, ast.Div: op.truediv, ast.Pow: op.pow}
        fn = binops.get(type(node.op))
        if fn is None:
            raise ValueError("不支持的运算符")
        if scalar_a and scalar_b:
            return fn(a, b)
        if scalar_a:
            return [fn(a, x) for x in b]
        if scalar_b:
            return [fn(x, b) for x in a]
        return [fn(x, y) for x, y in zip(a, b)]

    def visit_UnaryOp(self, node):  # noqa: N802
        v = self.visit(node.operand)
        if isinstance(node.op, ast.USub):
            return [-x for x in v] if isinstance(v, list) else -v
        return v

    def visit_Call(self, node):  # noqa: N802
        if not isinstance(node.func, ast.Name):
            raise ValueError("不支持该调用")
        name = node.func.id
        args = [self.visit(a) for a in node.args]
        arr = args[0]
        n = int(args[1]) if len(args) > 1 else None

        def as_list(x):
            return x if isinstance(x, list) else [x]

        if name == "log":
            return [math.log(max(x, 1e-12)) for x in as_list(arr)]
        if name == "abs":
            return [abs(x) for x in as_list(arr)]
        if name == "sign":
            return [float((x > 0) - (x < 0)) for x in as_list(arr)]
        if name == "rank":
            s = sorted(as_list(arr))
            m = len(s)
            return [s.index(x) / max(m - 1, 1) for x in as_list(arr)]
        if name in ("mean", "std", "ts_max", "ts_min", "ts_rank", "delay"):
            src = as_list(arr)
            if name == "delay":
                d = n or 1
                return [src[i - d] if i - d >= 0 else src[0] for i in range(len(src))]
            win = n or len(src)
            out = []
            for i in range(len(src)):
                seg = src[max(0, i - win + 1): i + 1]
                if name == "mean":
                    out.append(statistics.mean(seg) if seg else 0.0)
                elif name == "std":
                    out.append(statistics.pstdev(seg) if len(seg) > 1 else 0.0)
                elif name == "ts_max":
                    out.append(max(seg) if seg else 0.0)
                elif name == "ts_min":
                    out.append(min(seg) if seg else 0.0)
                elif name == "ts_rank":
                    s = sorted(seg)
                    out.append(s.index(seg[-1]) / max(len(s) - 1, 1) if seg else 0.0)
            return out
        raise ValueError(f"不支持的函数: {name}")

    def generic_visit(self, node):  # noqa: N802
        raise ValueError(f"公式中不支持的语法: {type(node).__name__}")


def eval_formula(code: str, bars: list[dict]) -> Optional[float]:
    closes = [b["c"] for b in bars]
    opens = [b["o"] for b in bars]
    highs = [b["h"] for b in bars]
    lows = [b["l"] for b in bars]
    vols = [float(b["v"]) for b in bars]
    amounts = [float(b["a"]) for b in bars]
    rets = [0.0] + [closes[i] / closes[i - 1] - 1 if closes[i - 1] else 0.0 for i in range(1, len(closes))]
    fields = {"close": closes, "open": opens, "high": highs, "low": lows, "volume": vols, "amount": amounts, "returns": rets}
    try:
        tree = ast.parse(code.strip(), mode="eval")
        val = _FormulaEval(fields).visit(tree)
        return float(val[-1] if isinstance(val, list) else val)
    except Exception:
        return None


class Factor:
    """Base class for python factors."""
    def compute(self, data: dict) -> dict:
        raise NotImplementedError


def eval_python_factor(code: str, bars_by_symbol: dict[str, list[dict]]) -> Optional[dict[str, float]]:
    ns = build_namespace()
    ns["Factor"] = Factor
    exec(compile(code, "<factor>", "exec"), ns)  # noqa: S102 - validated
    cls = None
    for v in ns.values():
        if isinstance(v, type) and issubclass(v, Factor) and v is not Factor:
            cls = v
    if cls is None:
        return None
    data = {}
    for sym, bars in bars_by_symbol.items():
        data[sym] = {
            "close": [b["c"] for b in bars], "open": [b["o"] for b in bars],
            "high": [b["h"] for b in bars], "low": [b["l"] for b in bars],
            "volume": [b["v"] for b in bars], "amount": [b["a"] for b in bars],
            "ts": [b["ts"] for b in bars],
        }
    try:
        result = cls().compute(data)
    except Exception:
        return None
    if isinstance(result, dict):
        return {str(k): float(v) for k, v in result.items()}
    syms = list(data)
    return {s: float(v) for s, v in zip(syms, result) if v is not None}


def _pearson(a: list[float], b: list[float]) -> Optional[float]:
    if len(a) != len(b) or len(a) < 3:
        return None
    ma, mb = statistics.mean(a), statistics.mean(b)
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    den = math.sqrt(sum((x - ma) ** 2 for x in a) * sum((y - mb) ** 2 for y in b))
    return num / den if den > 1e-12 else None


def _rank_vals(a: list[float]) -> list[float]:
    order = sorted(range(len(a)), key=lambda i: a[i])
    ranks = [0.0] * len(a)
    for r, i in enumerate(order):
        ranks[i] = r / max(len(a) - 1, 1)
    return ranks


def run_factor_analysis(*, code: str, code_type: str, params: dict,
                        bars_by_symbol: dict[str, list[dict]], instrument_names: dict[str, str]) -> dict:
    from datetime import date as _date

    start = _date.fromisoformat(str(params.get("period_start", "2024-01-01")))
    end = _date.fromisoformat(str(params.get("period_end", "2025-12-31")))
    cycle = int(params.get("adjustment_cycle", 5) or 5)
    groups_n = int(params.get("group_number", 5) or 5)
    direction = int(params.get("factor_direction", 1) or 1)

    symbols = [s for s, bars in bars_by_symbol.items() if bars]
    # rebalance dates
    dates_set = set()
    for bars in bars_by_symbol.values():
        for b in bars:
            dates_set.add(b["ts"])
    all_dates = sorted(d for d in dates_set if start <= _date.fromisoformat(d) <= end)
    if not all_dates:
        raise ValueError("样本区间内无数据")
    rebalance_dates = all_dates[::cycle]
    n_reb = len(rebalance_dates)
    if n_reb < 6:
        raise ValueError(f"样本不足：区间内仅 {n_reb} 个调仓期（需 ≥ 6），请扩大区间或缩短调仓周期")

    # factor value series per rebalance date
    factor_series: dict[str, dict[str, float]] = {}
    for d in rebalance_dates:
        values: dict[str, float] = {}
        if code_type == "formula":
            for sym in symbols:
                bars = bars_by_symbol[sym]
                hist = [b for b in bars if b["ts"] <= d][-LOOKBACK:]
                if len(hist) < 5:
                    continue
                v = eval_formula(code, hist)
                if v is not None and math.isfinite(v):
                    values[sym] = v * direction
        else:
            for sym in symbols:
                bars = bars_by_symbol[sym]
                hist = [b for b in bars if b["ts"] <= d][-LOOKBACK:]
                if len(hist) < 5:
                    continue
            sub = {sym: [b for b in bars_by_symbol[sym] if b["ts"] <= d][-LOOKBACK:] for sym in symbols}
            res = eval_python_factor(code, sub)
            if res:
                for sym, v in res.items():
                    if math.isfinite(v):
                        values[sym] = v * direction
        factor_series[d] = values

    # forward returns & IC
    ic_series = []
    group_cum: list[dict] = [{"group": g, "cumulative": []} for g in range(1, groups_n + 1)]
    long_curve, short_curve, ls_curve = [], [], []
    ic_vals, rank_ic_vals = [], []
    group_acc = {g: 0.0 for g in range(1, groups_n + 1)}
    long_acc = short_acc = 0.0
    close_map = {s: {b["ts"]: b["c"] for b in bars} for s, bars in bars_by_symbol.items()}
    for i, d in enumerate(rebalance_dates[:-1]):
        next_d = rebalance_dates[i + 1]
        vals = factor_series[d]
        syms = [s for s in vals if s in close_map and next_d in close_map[s] and d in close_map[s]]
        if len(syms) < 3:
            continue
        fwd = [close_map[s][next_d] / close_map[s][d] - 1 for s in syms]
        fv = [vals[s] for s in syms]
        ic = _pearson(fv, fwd)
        ric = _pearson(_rank_vals(fv), _rank_vals(fwd))
        ic_series.append({"ts": d, "ic": round(ic, 4) if ic is not None else None,
                          "rank_ic": round(ric, 4) if ric is not None else None})
        if ic is not None:
            ic_vals.append(ic)
        if ric is not None:
            rank_ic_vals.append(ric)
        # grouping
        order = sorted(range(len(syms)), key=lambda k: fv[k])
        n_groups = min(groups_n, len(syms))
        group_map: dict[int, list[float]] = {g: [] for g in range(1, groups_n + 1)}
        for rank_i, idx in enumerate(order):
            g = min(rank_i * n_groups // max(len(order), 1), n_groups - 1) + 1
            group_map[g].append(fwd[idx])
        for g in range(1, groups_n + 1):
            mean_r = statistics.mean(group_map[g]) if group_map[g] else 0.0
            group_acc[g] = (1 + group_acc[g]) * (1 + mean_r) - 1
            group_cum[g - 1]["cumulative"].append({"ts": d, "value": round(group_acc[g] * 100, 4)})
        top_r = statistics.mean(group_map[n_groups]) if group_map[n_groups] else 0.0
        bot_r = statistics.mean(group_map[1]) if group_map[1] else 0.0
        long_acc = (1 + long_acc) * (1 + top_r) - 1
        short_acc = (1 + short_acc) * (1 + bot_r) - 1
        ls_acc = (1 + long_acc) * (1 + 0) - 1 + (top_r - bot_r)
        long_curve.append({"ts": d, "value": round(long_acc * 100, 4)})
        short_curve.append({"ts": d, "value": round(short_acc * 100, 4)})
        ls_curve.append({"ts": d, "value": round((long_acc - short_acc) * 100, 4)})

    # metrics
    ic_mean = statistics.mean(ic_vals) if ic_vals else None
    ic_std = statistics.pstdev(ic_vals) if len(ic_vals) > 1 else None
    icir = (ic_mean / ic_std) if ic_std and ic_std > 1e-12 else None
    rank_ic_mean = statistics.mean(rank_ic_vals) if rank_ic_vals else None
    sig_p = None
    if ic_vals and len(ic_vals) > 2:
        m = statistics.mean(ic_vals)
        s = statistics.pstdev(ic_vals)
        if s > 1e-12:
            import math as _m
            # two-tailed normal approx
            z = m / (s / math.sqrt(len(ic_vals)))
            sig_p = round(2 * (1 - 0.5 * (1 + _m.erf(abs(z) / _m.sqrt(2)))), 4)
    # monotonicity: spearman between group index and mean group return
    mono = None
    try:
        group_means = []
        for g in range(1, groups_n + 1):
            pts = group_cum[g - 1]["cumulative"]
            group_means.append(pts[-1]["value"] if pts else 0.0)
        mono = _pearson([float(g) for g in range(1, groups_n + 1)], group_means)
    except Exception:
        pass
    ls_rets = [(ls_curve[i]["value"] - ls_curve[i - 1]["value"]) / 100 for i in range(1, len(ls_curve))]
    ls_ann = statistics.mean(ls_rets) * 252 / cycle if ls_rets else None
    ls_std = statistics.pstdev(ls_rets) if len(ls_rets) > 1 else None
    ls_sharpe = (ls_ann / ls_std) if ls_std and ls_std > 1e-9 else None
    peak = 0.0
    ls_dd = 0.0
    for p in ls_curve:
        peak = max(peak, p["value"])
        ls_dd = min(ls_dd, p["value"] - peak)

    # distribution
    lo = min(ic_vals) if ic_vals else 0
    hi = max(ic_vals) if ic_vals else 0
    bins = 12
    counts = [0] * bins
    for v in ic_vals:
        b = int((v - lo) / (hi - lo + 1e-9) * bins)
        counts[min(b, bins - 1)] += 1
    ic_bins = [round(lo + (hi - lo) * (i + 0.5) / bins, 3) for i in range(bins)]

    # decay & autocorr
    decay = []
    for lag in range(1, 6):
        pairs_ic = []
        for i, d in enumerate(rebalance_dates[:-1]):
            if i + lag >= len(rebalance_dates):
                continue
            nd = rebalance_dates[i + lag]
            vals = factor_series[d]
            syms = [s for s in vals if s in close_map and nd in close_map[s] and d in close_map[s]]
            if len(syms) < 3:
                continue
            fwd = [close_map[s][nd] / close_map[s][d] - 1 for s in syms]
            ic = _pearson([vals[s] for s in syms], fwd)
            if ic is not None:
                pairs_ic.append(ic)
        decay.append({"lag": lag, "ic": round(statistics.mean(pairs_ic), 4) if pairs_ic else None})
    autocorr = []
    dates_list = list(factor_series)
    for lag in range(1, 6):
        corrs = []
        for key in range(lag, len(dates_list) - 0):
            d0, d1 = dates_list[key - lag], dates_list[key]
            common = [s for s in symbols if s in factor_series[d0] and s in factor_series[d1]]
            if len(common) >= 3:
                c = _pearson([factor_series[d0][s] for s in common], [factor_series[d1][s] for s in common])
                if c is not None:
                    corrs.append(c)
        autocorr.append({"lag": lag, "value": round(statistics.mean(corrs), 4) if corrs else None})

    # last date top factors
    last_d = rebalance_dates[-1]
    last_vals = factor_series.get(last_d, {})
    top = sorted(last_vals.items(), key=lambda kv: kv[1], reverse=True)
    last_top = [{"symbol": s, "name": instrument_names.get(s, s), "value": round(v, 6)} for s, v in top]

    def fmt(x, pct=False):
        if x is None:
            return "不可得"
        return f"{x * 100:.2f}%" if pct else f"{x:.4f}"

    factor_data = {
        "ic_mean": round(ic_mean, 4) if ic_mean is not None else None,
        "ic_std": round(ic_std, 4) if ic_std is not None else None,
        "icir": round(icir, 4) if icir is not None else None,
        "rank_ic_mean": round(rank_ic_mean, 4) if rank_ic_mean is not None else None,
        "significance_p": sig_p,
        "monotonicity": round(mono, 4) if mono is not None else None,
        "long_short_annual": round(ls_ann, 6) if ls_ann is not None else None,
        "long_short_sharpe": round(ls_sharpe, 4) if ls_sharpe is not None else None,
        "long_short_max_dd": round(ls_dd / 100, 6),
        "display": {
            "ic_mean": fmt(ic_mean), "ic_std": fmt(ic_std), "icir": fmt(icir),
            "rank_ic_mean": fmt(rank_ic_mean), "significance_p": fmt(sig_p),
            "monotonicity": fmt(mono), "long_short_annual": fmt(ls_ann, True),
            "long_short_sharpe": fmt(ls_sharpe), "long_short_max_dd": f"{ls_dd:.2f}%",
        },
    }
    group_return_series = [{"group": gc["group"], "label": f"第{gc['group']}组", "cumulative": gc["cumulative"]} for gc in group_cum]
    return {
        "factor_data": factor_data,
        "group_return": group_return_series,
        "last_date_top_factor": last_top,
        "return_chart": {"long": long_curve, "short": short_curve, "long_short": ls_curve},
        "ic_charts": {
            "series": ic_series,
            "distribution": {"ic_bins": ic_bins, "ic_counts": counts},
            "decay": decay,
            "autocorr": autocorr,
        },
        "sample": {"rebalance_count": n_reb, "symbols": len(symbols), "period_start": rebalance_dates[0], "period_end": rebalance_dates[-1]},
    }
