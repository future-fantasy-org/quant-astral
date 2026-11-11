# 资金拥挤监控：按合成成交额与波动输出拥挤度标签
from _common import load_input, write_report
from app.core import synthetic_market as sm


def main():
    ws, args = load_input()
    threshold = float(args.get("threshold", 0.8))
    lines = ["# 资金拥挤监控（合成标签）", "",
             f"- 拥堵阈值：{threshold}", "",
             "| 标的 | 名称 | 近5日成交额/近60日均值 | 拥挤度 |", "| --- | --- | --- | --- |"]
    for inst in sm.INSTRUMENTS:
        bars = sm.daily_bars(inst["symbol"])
        if len(bars) < 65:
            continue
        base = sum(b["a"] for b in bars[-65:-5]) / 60
        recent = sum(b["a"] for b in bars[-5:]) / 5
        ratio = recent / base if base else 0
        crowd = min(ratio / 2.0, 1.0)
        tag = "高" if crowd >= threshold else ("中" if crowd >= threshold / 2 else "低")
        lines.append(f"| {inst['symbol']} | {inst['name']} | {ratio:.2f} | {tag}（{crowd:.2f}） |")
    lines += ["", "说明：成交额为合成数据（SYNTHETIC-v2），拥挤标签仅演示。"]
    write_report(ws, lines)


if __name__ == "__main__":
    main()
