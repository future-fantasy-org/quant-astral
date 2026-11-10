"""极简 PDF 生成（纯 Python 手写，可打开）：回测报告占位 + 覆盖范围说明。

仅 ASCII 文本（标准 Helvetica 字体），逐行输出；中文说明以 ASCII 转述。
"""
from __future__ import annotations

from typing import Any


def _esc(text: str) -> str:
    out = []
    for ch in text:
        if ch in "()\\":
            out.append("\\" + ch)
        elif ord(ch) < 128:
            out.append(ch)
        else:
            out.append("?")  # 标准字体不含 CJK，占位报告以 ASCII 呈现
    return "".join(out)


def build_minimal_pdf(lines: list[str]) -> bytes:
    """单页 A4 简易 PDF；必须可被标准阅读器打开。"""
    y = 790
    parts = ["BT /F1 11 Tf 14 TL"]
    for line in lines:
        parts.append(f"1 0 0 1 50 {y} Tm ({_esc(line)}) Tj 0 -16 Td")
        y -= 16
    parts.append("ET")
    content = "\n".join(parts).encode("latin-1", "replace")

    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref_pos = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode()
    )
    return bytes(out)


def build_backtest_report(run_detail: dict[str, Any]) -> bytes:
    """报告占位：指标 + 覆盖范围说明；完整明细以 CSV 为准。"""
    metrics = run_detail.get("metrics") or {}
    summary = run_detail.get("account_summary") or {}
    trades = run_detail.get("trades") or []
    log_text = run_detail.get("log") or ""

    def fmt(v: Any) -> str:
        return "N/A" if v is None else (f"{v:.6g}" if isinstance(v, float) else str(v))

    lines = [
        "Quant Astral Backtest Report (placeholder)",
        "=" * 48,
        f"Run ID: {run_detail.get('id')}",
        f"Status: {run_detail.get('status')}  Market: {run_detail.get('market')}",
        f"Period: {summary.get('period_start')} - {summary.get('period_end')}",
        "",
        "[Metrics]",
        f"Total return: {fmt(metrics.get('total_return'))}",
        f"Annual return (252d): {fmt(metrics.get('annual_return'))}",
        f"Max drawdown (abs): {fmt(metrics.get('max_drawdown'))}  rate: {fmt(metrics.get('max_drawdown_rate'))}",
        f"Sharpe: {fmt(metrics.get('sharpe'))}  Sortino: {fmt(metrics.get('sortino'))}  Calmar: {fmt(metrics.get('calmar'))}",
        f"Trade count: {fmt(metrics.get('trade_count'))}  Benchmark return: {fmt(metrics.get('benchmark_return'))}",
        f"Final equity: {fmt(metrics.get('final_equity'))}",
        "",
        "[Coverage note / BAOGAO FANWEI SHUOMING]",
        f"This report lists summary metrics only. Trades included in CSV export: {len(trades)}.",
        "The PDF report may show only part of trades and logs due to page limits.",
        "For the FULL trade detail (all rows, UTF-8 CSV escaping), use the CSV export.",
        f"Log lines archived for this run: {len(log_text.splitlines())}.",
    ]
    return build_minimal_pdf(lines)
