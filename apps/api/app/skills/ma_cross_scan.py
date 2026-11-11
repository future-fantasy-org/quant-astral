# 均线交叉扫描：股票池内快慢均线金叉/死叉信号
from _common import load_input, write_report
from app.core import synthetic_market as sm


def main():
    ws, args = load_input()
    fast = int(args.get("fast", 5))
    slow = int(args.get("slow", 20))
    symbols = args.get("symbols") or sm.STOCK_POOLS["沪深300"]
    lines = [f"# 均线交叉扫描（fast={fast}, slow={slow}）", "",
             "| 标的 | 名称 | 状态 | 快线 | 慢线 |", "| --- | --- | --- | --- | --- |"]
    hits = 0
    for sym in symbols:
        inst = sm.INSTRUMENT_MAP.get(sym)
        bars = sm.daily_bars(sym)
        if len(bars) < slow or not inst:
            continue
        f = sum(b["c"] for b in bars[-fast:]) / fast
        s = sum(b["c"] for b in bars[-slow:]) / slow
        state = "金叉（多头）" if f > s else "死叉（空头）"
        hits += 1
        lines.append(f"| {sym} | {inst['name']} | {state} | {f:.2f} | {s:.2f} |")
    lines += ["", f"共扫描 {len(symbols)} 个标的，命中 {hits} 个；数据 SYNTHETIC-v2（合成）。"]
    write_report(ws, lines)


if __name__ == "__main__":
    main()
