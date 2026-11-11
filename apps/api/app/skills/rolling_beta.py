# 滚动 Beta：标的相对基准指数的滚动 Beta
from _common import load_input, write_report
from app.core import synthetic_market as sm


def main():
    ws, args = load_input()
    symbol = args.get("symbol", "600519.SH")
    window = int(args.get("window", 60))
    inst = sm.INSTRUMENT_MAP.get(symbol)
    stock = sm.daily_bars(symbol)
    bench = sm.daily_bars(sm.BENCHMARK)
    n = min(len(stock), len(bench))
    pairs = [(stock[-n + i]["c"], bench[-n + i]["c"]) for i in range(n)]
    rets = [(pairs[i][0] / pairs[i - 1][0] - 1, pairs[i][1] / pairs[i - 1][1] - 1) for i in range(1, len(pairs))]
    betas = []
    for i in range(window, len(rets) + 1):
        w = rets[i - window:i]
        mx = sum(x for x, _ in w) / len(w)
        my = sum(y for _, y in w) / len(w)
        cov = sum((x - mx) * (y - my) for x, y in w)
        var = sum((y - my) ** 2 for _, y in w)
        if var > 0:
            betas.append(cov / var)
    lines = [f"# 滚动 Beta：{symbol} vs {sm.BENCHMARK_NAME}", "",
             f"- 标的：{symbol} {inst['name'] if inst else ''}",
             f"- 窗口：{window} 个交易日，样本点 {len(betas)} 个", ""]
    if betas:
        lines += [f"- 最新 Beta：**{betas[-1]:.3f}**",
                  f"- Beta 均值：{sum(betas) / len(betas):.3f}",
                  f"- Beta 最小/最大：{min(betas):.3f} / {max(betas):.3f}"]
    else:
        lines.append("- 样本不足：窗口大于可用样本数")
    lines.append("- 数据 SYNTHETIC-v2（合成）。")
    write_report(ws, lines)


if __name__ == "__main__":
    main()
