# 配对相关性：两只标的日收益率相关性与价差比
from _common import load_input, write_report
from app.core import synthetic_market as sm


def main():
    ws, args = load_input()
    a = args.get("symbol_a", "600000.SH")
    b = args.get("symbol_b", "600036.SH")
    ba, bb = sm.daily_bars(a), sm.daily_bars(b)
    n = min(len(ba), len(bb))
    pa = [(ba[-n + i]["c"], bb[-n + i]["c"]) for i in range(n)]
    rets = [(pa[i][0] / pa[i - 1][0] - 1, pa[i][1] / pa[i - 1][1] - 1) for i in range(1, len(pa))]
    mx = sum(x for x, _ in rets) / len(rets)
    my = sum(y for _, y in rets) / len(rets)
    cov = sum((x - mx) * (y - my) for x, y in rets)
    vx = sum((x - mx) ** 2 for x, _ in rets) ** 0.5
    vy = sum((y - my) ** 2 for _, y in rets) ** 0.5
    corr = cov / (vx * vy) if vx and vy else None
    ratio = pa[-1][0] / pa[-1][1]
    lines = [f"# 配对相关性：{a} vs {b}", "",
             f"- 样本：{len(rets)} 个交易日（SYNTHETIC-v2 合成）",
             f"- 收益率相关系数：**{corr:.3f}**" if corr is not None else "- 相关系数：样本不足",
             f"- 最新价格比：{ratio:.4f}",
             f"- 价格比 20 日均值：{(sum(p[0] / p[1] for p in pa[-20:]) / min(len(pa), 20)):.4f}"]
    write_report(ws, lines)


if __name__ == "__main__":
    main()
