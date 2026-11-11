# 运行结果导出：交易 CSV（UTF-8+BOM+转义）、PDF 报告（reportlab）
import csv
import io
import json

from ..core.errors import ApiError

TRADE_FIELDS = ["ts", "symbol", "side", "offset", "price", "qty", "fee", "reason"]


def trades_csv(run: dict) -> str:
    if run["kind"] != "backtest":
        raise ApiError(40001, "仅回测运行支持交易 CSV 导出")
    result = json.loads(run["result"] or "{}")
    trades = result.get("trades") or []
    buf = io.StringIO()
    writer = csv.writer(buf, quoting=csv.QUOTE_MINIMAL, lineterminator="\r\n")
    writer.writerow(TRADE_FIELDS)
    for t in trades:
        writer.writerow([t.get(f, "") for f in TRADE_FIELDS])
    return "\ufeff" + buf.getvalue()  # BOM 头便于 Excel


def report_pdf(run: dict) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import cm
    from reportlab.pdfgen import canvas as pdfcanvas

    if run["kind"] != "backtest":
        raise ApiError(40001, "仅回测运行支持 PDF 报告")
    if run["status"] != "succeeded":
        raise ApiError(40902, "仅成功的回测可导出 PDF 报告")
    result = json.loads(run["result"] or "{}")
    metrics = result.get("metrics") or {}
    params = json.loads(run["params"] or "{}")
    equity = result.get("equity") or []
    trades = (result.get("trades") or [])[:50]  # 报告仅含前 50 笔
    logs = (result.get("log") or [])[:30]
    symbol_perf = result.get("symbol_performance") or []

    buf = io.BytesIO()
    c = pdfcanvas.Canvas(buf, pagesize=A4)
    w, h = A4
    y = h - 2 * cm

    def line(text, size=10, bold=False):
        nonlocal y
        c.setFont("Helvetica-Bold" if bold else "Helvetica", size)
        c.drawString(2 * cm, y, text)
        y -= 0.55 * cm

    line("QuantAstral Backtest Report", 16, True)
    line(f"Run: {run['id']}    Data: SYNTHETIC-v2 (synthetic, research demo)")
    line(f"Period: {params.get('period_start')} ~ {params.get('period_end')}    Market: {params.get('market')}")
    line(f"Status: {run['status']}    Export coverage note below.", bold=True)
    y -= 0.3 * cm
    line("Metrics", 12, True)
    names = [("total_return", "{:.4f}"), ("annual_return", "{:.4f}"), ("max_drawdown", "{:.4f}"),
             ("sharpe", "{:.4f}"), ("sortino", "{:.4f}"), ("calmar", "{:.4f}"),
             ("benchmark_return", "{:.4f}"), ("win_rate", "{:.4f}")]
    for key, fmt in names:
        v = metrics.get(key)
        line(f"  {key}: " + (fmt.format(v) if v is not None else "N/A (insufficient sample)"))
    line(f"  trade_count: {metrics.get('trade_count', 0)}")
    y -= 0.3 * cm
    line("Equity Curve", 12, True)
    if equity:
        vals = [p["equity"] for p in equity]
        lo, hi = min(vals), max(vals)
        pad = (hi - lo) or 1
        x0, x1, y0, y1 = 2 * cm, w - 2 * cm, y - 5 * cm, y - 0.3 * cm
        p = c.beginPath()
        n = len(vals)
        for i, v in enumerate(vals):
            px = x0 + (x1 - x0) * i / max(n - 1, 1)
            py = y0 + (y1 - y0) * (v - lo) / pad
            if i == 0:
                p.moveTo(px, py)
            else:
                p.lineTo(px, py)
        c.setLineWidth(1)
        c.drawPath(p)
        y = y0 - 0.6 * cm
    line("Symbol Performance", 12, True)
    for sp in symbol_perf[:10]:
        line(f"  {sp['symbol']} [{sp['direction']}] realized={sp['realized_pnl']} "
             f"unrealized={sp['unrealized_pnl']} fee={sp['fee']} net={sp['net_pnl']}")
    y -= 0.3 * cm
    line(f"Trades (first {len(trades)} of {metrics.get('trade_count', 0)} total; use CSV for full export)", 12, True)
    for t in trades:
        line(f"  {t['ts']} {t['symbol']} {t['side']}/{t['offset']} {t['qty']} @ {t['price']} fee={t['fee']}")
    y -= 0.3 * cm
    line(f"Logs (first {len(logs)})", 12, True)
    for l in logs:
        line(f"  [{l.get('level', 'info')}] {l['message'][:100]}")
    c.showPage()
    c.save()
    return buf.getvalue()
