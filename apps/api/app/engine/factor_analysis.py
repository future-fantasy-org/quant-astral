# 因子分析引擎（IC/RankIC/ICIR/分组/多空/衰减/自相关），在 runner 子进程内运行
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from app.core.synthetic_market import INSTRUMENT_MAP  # noqa: E402
from . import metrics as M  # noqa: E402

MIN_REBALANCE_SAMPLES = 20  # 调仓期少于 20 个 → 42001


# ---------- 公式求值：变量绑定为 {symbol: [时间序列]} ----------

def _emap(vals, fn):
    return {s: [fn(x) for x in series] for s, series in vals.items()}


def _zip2(a, b, fn):
    out = {}
    for s in a:
        if s in b:
            n = min(len(a[s]), len(b[s]))
            out[s] = [fn(a[s][i], b[s][i]) for i in range(n)]
    return out


def _rank_xs(vals):
    """横截面 rank：每个日期上，值 → 名次/(N-1) 归一到 [0,1]。"""
    symbols = list(vals.keys())
    if not symbols:
        return vals
    n = len(symbols)
    length = min(len(vals[s]) for s in symbols)
    out = {s: [0.0] * length for s in symbols}
    for t in range(length):
        order = sorted(symbols, key=lambda s: vals[s][t])
        for r, s in enumerate(order):
            out[s][t] = r / (n - 1) if n > 1 else 0.5
    return out


def _rolling(vals, n, fn):
    return {s: [fn(series[max(0, i - n + 1):i + 1]) for i in range(len(series))] for s, series in vals.items()}


def evaluate_formula(code: str, fields: dict[str, dict[str, list]]) -> dict[str, list]:
    """对 {symbol: series} 网格求值表达式；返回因子序列。"""
    import ast

    tree = ast.parse(code.strip(), mode="eval")
    env = {}

    def ev(node):
        if isinstance(node, ast.Expression):
            return ev(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            base = fields.get("close") or {}
            return {s: [float(node.value)] * len(base.get(s, [1])) for s in base}
        if isinstance(node, ast.Name):
            if node.id in fields:
                return fields[node.id]
            raise ValueError(f"未知变量 {node.id}")
        if isinstance(node, ast.BinOp):
            a, b = ev(node.left), ev(node.right)
            op = type(node.op)
            if op is ast.Add:
                return _zip2(a, b, lambda x, y: x + y)
            if op is ast.Sub:
                return _zip2(a, b, lambda x, y: x - y)
            if op is ast.Mult:
                return _zip2(a, b, lambda x, y: x * y)
            if op is ast.Div:
                return _zip2(a, b, lambda x, y: x / y if y else 0.0)
            if op is ast.Pow:
                return _zip2(a, b, lambda x, y: x ** y)
            raise ValueError("不支持的运算符")
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            return _emap(ev(node.operand), lambda x: -x)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            fname = node.func.id
            args = [ev(a) for a in node.args]
            n = None
            if len(args) == 2 and isinstance(node.args[1], ast.Constant):
                n = int(node.args[1].value)
            if fname == "rank":
                return _rank_xs(args[0])
            if fname == "mean":
                if n is not None:
                    return _rolling(args[0], n, lambda w: sum(w) / len(w))
                return _emap(args[0], lambda x: x)
            if fname == "std":
                return _rolling(args[0], n or 5, lambda w: (sum((y - sum(w) / len(w)) ** 2 for y in w) / max(len(w) - 1, 1)) ** 0.5)
            if fname == "ts_max":
                return _rolling(args[0], n or 5, max)
            if fname == "ts_min":
                return _rolling(args[0], n or 5, min)
            if fname == "ts_rank":
                def tsr(w):
                    if not w:
                        return 0.5
                    order = sorted(w)
                    return order.index(w[-1]) / max(len(w) - 1, 1)
                return _rolling(args[0], n or 5, tsr)
            if fname == "delay":
                d = n or 1
                return {s: [series[i - d] if i >= d else series[0] for i in range(len(series))] for s, series in args[0].items()}
            if fname == "log":
                return _emap(args[0], lambda x: math.log(x) if x > 0 else 0.0)
            if fname == "abs":
                return _emap(args[0], abs)
            if fname == "sign":
                return _emap(args[0], lambda x: (x > 0) - (x < 0))
            raise ValueError(f"未知函数 {fname}")
        raise ValueError("表达式包含不支持的节点")

    return ev(tree)


def evaluate_python_factor(code: str, fields: dict) -> dict:
    """执行 Python 因子：要求唯一 Factor 子类，compute(self, data)。"""
    class Factor:
        pass

    safe_builtins = {"min": min, "max": max, "sum": sum, "len": len, "abs": abs, "round": round,
                     "range": range, "sorted": sorted, "list": list, "dict": dict, "tuple": tuple,
                     "int": int, "float": float, "str": str, "enumerate": enumerate, "zip": zip,
                     "isinstance": isinstance, "print": lambda *a, **k: None, "__build_class__": __build_class__, "__name__": "usercode"}
    import math as _m
    import statistics as _st
    g = {"__builtins__": safe_builtins, "math": _m, "statistics": _st, "Factor": Factor}
    ns = {}
    exec(compile(code, "<factor>", "exec"), g, ns)  # noqa: S102（提交前已校验）
    cls = next(v for v in ns.values() if isinstance(v, type) and issubclass(v, Factor) and v is not Factor)
    result = cls().compute(fields)
    if isinstance(result, dict):
        return result  # {symbol: series or value}
    symbols = sorted((fields.get("close") or {}).keys())
    if isinstance(result, (list, tuple)):
        # 列表对齐排序后的 symbol；单值也允许
        if len(result) == len(symbols) and all(not isinstance(x, (list, tuple)) for x in result):
            return {s: [float(result[i])] for i, s in enumerate(symbols)}
        if len(result) == len(symbols) and all(isinstance(x, (list, tuple)) for x in result):
            return {s: [float(v) for v in result[i]] for i, s in enumerate(symbols)}
    raise ValueError("compute 返回必须为 {symbol: 序列/值} 或与股票池对齐的列表")


def _pearson(xs, ys):
    n = len(xs)
    if n < 3:
        return None
    mx, my = sum(xs) / n, sum(ys) / n
    cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    vx = sum((x - mx) ** 2 for x in xs) ** 0.5
    vy = sum((y - my) ** 2 for y in ys) ** 0.5
    if vx == 0 or vy == 0:
        return None
    return cov / (vx * vy)


def _spearman(xs, ys):
    def ranks(v):
        order = sorted(range(len(v)), key=lambda i: v[i])
        r = [0.0] * len(v)
        for rank, i in enumerate(order):
            r[i] = rank
        return r
    return _pearson(ranks(xs), ranks(ys))


def run_factor_analysis(job: dict, on_progress=None) -> dict:
    params = job["params"]
    code, code_type = job["code"], job["code_type"]
    cycle = int(params.get("adjustment_cycle", 5))
    groups = int(params.get("group_number", 5))
    direction = int(params.get("factor_direction", 1))
    history: dict[str, list[dict]] = job["history"]  # {symbol: bars}（区间内）
    dates: list[str] = job["dates"]
    if on_progress:
        on_progress("loading_data", 10, "行情加载完成")

    symbols = sorted(history.keys())
    dates = [d for d in dates if any(b["ts"] == d for b in history[symbols[0]])]
    n_dates = len(dates)

    def close_at(sym, t):
        b = next((x for x in history[sym] if x["ts"] == dates[t]), None)
        return b["c"] if b else None

    def close_series(sym):
        return [close_at(sym, t) for t in range(n_dates)]

    FIELD_KEY = {"close": "c", "open": "o", "high": "h", "low": "l", "volume": "v", "amount": "a"}

    def field_series(field):
        out = {}
        for sym in symbols:
            if field == "returns":
                cs = close_series(sym)
                out[sym] = [0.0] + [(cs[i] / cs[i - 1] - 1) if cs[i - 1] else 0.0 for i in range(1, n_dates)]
            else:
                key = FIELD_KEY[field]
                out[sym] = [next((b[key] for b in history[sym] if b["ts"] == dates[t]), 0.0) for t in range(n_dates)]
        return out

    if code_type == "formula":
        fields = {f: field_series(f) for f in ("close", "open", "high", "low", "volume", "amount", "returns")}
        factor_series = evaluate_formula(code, fields)
    else:
        fields = {f: field_series(f) for f in ("close", "open", "high", "low", "volume", "amount", "returns")}
        factor_series = evaluate_python_factor(code, fields)
    # 归一：{symbol: [序列]} 或 {symbol: 标量}
    factor_series = {s: (v if isinstance(v, (list, tuple)) else [float(v)]) for s, v in factor_series.items()}
    symbols = [s for s in symbols if s in factor_series] or symbols

    def factor_at(sym, t):
        series = factor_series.get(sym) or [0.0]
        return series[min(t, len(series) - 1)]

    if on_progress:
        on_progress("running", 30, "因子计算完成")

    # 调仓日与前瞻收益
    rebalance_idx = list(range(0, max(n_dates - cycle, 1), cycle))
    if len(rebalance_idx) < MIN_REBALANCE_SAMPLES:
        raise DataInsufficient(f"样本不足：区间内仅 {len(rebalance_idx)} 个调仓期（需 ≥{MIN_REBALANCE_SAMPLES}）")

    ic_series, rank_ic_series = [], []
    group_daily_returns: list[list[float]] = [[] for _ in range(groups)]  # 每组每调仓期收益
    ls_returns: list[float] = []
    for t in rebalance_idx:
        t2 = t + cycle
        if t2 >= n_dates:
            break
        vals, fwds = [], []
        for sym in symbols:
            c0, c1 = close_at(sym, t), close_at(sym, t2)
            if c0 and c1 is not None:
                vals.append(direction * factor_at(sym, t))
                fwds.append(c1 / c0 - 1)
        if len(vals) < 3:
            continue
        ic_series.append({"ts": dates[t2], "ic": _pearson(vals, fwds), "rank_ic": _spearman(vals, fwds)})
        # 分组：按因子值排序分 G 组（order 索引与 symbols 顺序一一对应）
        order = sorted(range(len(vals)), key=lambda i: vals[i])
        per = max(len(order) // groups, 1)
        group_syms = {g: [symbols[order[i]] for i in range(g * per, min((g + 1) * per, len(order)))]
                      for g in range(groups)}
        for g in range(groups):
            syms = group_syms[g]
            rets = [close_at(s, t2) / close_at(s, t) - 1 for s in syms if close_at(s, t)]
            group_daily_returns[g].append(sum(rets) / len(rets) if rets else 0.0)
        if group_daily_returns[0] and group_daily_returns[groups - 1]:
            ls_returns.append(group_daily_returns[groups - 1][-1] - group_daily_returns[0][-1])

    if on_progress:
        on_progress("calculating", 70, "计算 IC 与分组")

    ics = [x["ic"] for x in ic_series if x["ic"] is not None]
    rics = [x["ic"] and x["rank_ic"] for x in ic_series if x["rank_ic"] is not None]
    ic_mean = M.mean(ics)
    ic_std = M.std(ics)
    rank_ic_mean = M.mean([x["rank_ic"] for x in ic_series if x["rank_ic"] is not None])
    icir = (ic_mean / ic_std) if ic_mean is not None and ic_std not in (None, 0) else None
    # 显著性：正态近似 t 检验 p 值
    sig_p = None
    if ic_mean is not None and ic_std not in (None, 0) and len(ics) >= 3:
        t = ic_mean / ic_std * math.sqrt(len(ics))
        sig_p = 2 * (1 - 0.5 * (1 + math.erf(abs(t) / math.sqrt(2))))
    # 单调性：分组平均收益与组序号的 spearman
    group_means = [M.mean(g) for g in group_daily_returns]
    mono = _spearman(list(range(groups)), [g if g is not None else 0.0 for g in group_means])

    # 分组累计曲线
    group_return = []
    for g in range(groups):
        cum, curve = 1.0, []
        for r in group_daily_returns[g]:
            cum *= (1 + r)
            curve.append({"value": round(cum, 6)})
        group_return.append({"group": g + 1,
                             "cumulative": [{"ts": ic_series[i]["ts"] if i < len(ic_series) else "", "value": c["value"]}
                                            for i, c in enumerate(curve)]})
    # 多空曲线
    ls_curve, cum = [], 1.0
    for r in ls_returns:
        cum *= (1 + r)
        ls_curve.append(cum)
    ls_annual = M.annual_return([c * 1000 for c in [1.0] + ls_curve], 1000, periods=252 / cycle)
    ls_sharpe = M.sharpe([1.0] + ls_curve)
    ls_mdd = M.max_drawdown([1.0] + ls_curve)

    # 衰减（lag 1..5 个调仓期）与自相关（rank 因子滞后）
    decay = []
    ranked = _rank_xs({s: factor_series.get(s) or [0.0] for s in symbols})
    for lag in range(1, 6):
        ds = []
        for t in rebalance_idx:
            t2 = t + cycle * lag
            if t2 >= n_dates:
                break
            vals = [direction * factor_at(s, t) for s in symbols]
            fwds = []
            for s in symbols:
                c0, c1 = close_at(s, t), close_at(s, t2)
                fwds.append(c1 / c0 - 1 if c0 and c1 is not None else 0.0)
            c = _pearson(vals, fwds)
            if c is not None:
                ds.append(c)
        decay.append({"lag": lag, "ic": M.mean(ds)})
    autocorr = []
    for lag in range(1, 6):
        cs = []
        for ti in range(len(rebalance_idx) - lag):
            t, t2 = rebalance_idx[ti], rebalance_idx[ti + lag]
            v1 = [ranked[s][min(t, len(ranked[s]) - 1)] for s in symbols]
            v2 = [ranked[s][min(t2, len(ranked[s]) - 1)] for s in symbols]
            c = _pearson(v1, v2)
            if c is not None:
                cs.append(c)
        autocorr.append({"lag": lag, "value": M.mean(cs)})

    # IC 分布直方图
    bins = [-0.4 + i * 0.05 for i in range(17)]
    counts = [0] * (len(bins) - 1)
    for v in ics:
        if v is None:
            continue
        for bi in range(len(counts)):
            if bins[bi] <= v < bins[bi + 1]:
                counts[bi] += 1
                break
        else:
            if v >= bins[-1]:
                counts[-1] += 1
            elif v < bins[0]:
                counts[0] += 1

    # 最新一期 Top 因子值
    t_last = rebalance_idx[-1]
    top = sorted(symbols, key=lambda s: direction * factor_at(s, t_last), reverse=True)[:10]
    top_factor = [{"symbol": s, "name": INSTRUMENT_MAP.get(s, {}).get("name", s),
                   "value": round(factor_at(s, t_last), 6)} for s in top]

    if on_progress:
        on_progress("archiving", 95, "归档结果")

    long_curve, short_curve = [], []
    if group_return:
        long_curve = group_return[groups - 1]["cumulative"]
        short_curve = group_return[0]["cumulative"]

    def fmt(v, pct=False):
        if v is None:
            return "—"
        return f"{v * 100:.2f}%" if pct else f"{v:.4f}"

    factor_data = {
        "ic_mean": ic_mean, "ic_std": ic_std, "icir": icir, "rank_ic_mean": rank_ic_mean,
        "significance_p": sig_p, "monotonicity": mono,
        "long_short_annual": ls_annual, "long_short_sharpe": ls_sharpe, "long_short_max_dd": ls_mdd,
        "ic_mean_display": fmt(ic_mean, True), "rank_ic_mean_display": fmt(rank_ic_mean, True),
        "icir_display": fmt(icir), "significance_p_display": fmt(sig_p),
        "monotonicity_display": fmt(mono),
        "long_short_annual_display": fmt(ls_annual, True),
        "long_short_sharpe_display": fmt(ls_sharpe),
        "long_short_max_dd_display": fmt(ls_mdd, True),
    }
    return {
        "factor_data": factor_data,
        "group_return": group_return,
        "last_date_top_factor": top_factor,
        "return_chart": {"long": long_curve, "short": short_curve,
                         "long_short": [{"ts": ic_series[i]["ts"], "value": round(v, 6)}
                                        for i, v in enumerate(ls_curve)]},
        "ic_charts": {"series": ic_series, "distribution": {"ic_bins": bins, "ic_counts": counts},
                      "decay": decay, "autocorr": autocorr},
    }


class DataInsufficient(Exception):
    """样本不足 → 42001。"""

    def __init__(self, message):
        self.message = message
        super().__init__(message)
