# 市场风险雷达：全市场标的近 20 日波动与回撤排序
from _common import load_input, write_report
from app.core import synthetic_market as sm


def main():
    ws, args = load_input()
    lookback = int(args.get("lookback_days", 20))
    top_n = int(args.get("top_n", 5))
    rows = []
    for inst in sm.INSTRUMENTS:
        bars = sm.daily_bars(inst["symbol"])[-lookback:]
        if len(bars) < 2:
            continue
        rets = [bars[i]["c"] / bars[i - 1]["c"] - 1 for i in range(1, len(bars))]
        mean = sum(rets) / len(rets)
        vol = (sum((r - mean) ** 2 for r in rets) / max(len(rets) - 1, 1)) ** 0.5
        peak, mdd = bars[0]["c"], 0.0
        for b in bars:
            peak = max(peak, b["c"])
            mdd = min(mdd, b["c"] / peak - 1)
        rows.append((inst["symbol"], inst["name"], vol, mdd))
    rows.sort(key=lambda x: -x[2])
    lines = ["# 市场风险雷达（SYNTHETIC-v2 合成数据）", "",
             f"- 回看窗口：{lookback} 个交易日",
             f"- 样本标的：{len(rows)} 个", "", "## 风险榜（按波动率降序）", "",
             "| 排名 | 标的 | 名称 | 日波动率 | 区间最大回撤 |", "| --- | --- | --- | --- | --- |"]
    for i, (sym, name, vol, mdd) in enumerate(rows[:top_n], 1):
        lines.append(f"| {i} | {sym} | {name} | {vol:.2%} | {mdd:.2%} |")
    lines += ["", "## 说明", "", "数据为确定性合成行情（研究演示用），不构成投资建议。"]
    write_report(ws, lines)


if __name__ == "__main__":
    main()
