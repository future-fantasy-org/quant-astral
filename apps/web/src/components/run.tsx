import { useMemo, useState } from "react";

/** 指标格式化：不可得（None/null/undefined/NaN）→「—」，绝不显示 0。 */
export function fmtMetric(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return Number(v).toFixed(digits);
}

export function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${(v * 100).toFixed(2)}%`;
}

export interface EquityPoint {
  ts: string;
  equity: number;
}

/** 净值曲线 SVG：权益（蓝）+ 基准（橙，可选，按比例缩放）。 */
export function EquityChart({
  equity,
  benchmark,
  height = 220,
}: {
  equity: EquityPoint[];
  benchmark?: { ts: string; close: number }[];
  height?: number;
}) {
  const width = 640;
  const path = useMemo(() => {
    if (equity.length < 2) return "";
    const vals = equity.map((p) => p.equity);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const pts = equity.map((p, i) => {
      const x = (i / (equity.length - 1)) * width;
      const y = height - 20 - ((p.equity - min) / span) * (height - 40);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return `M${pts.join(" L")}`;
  }, [equity, height]);

  const benchPath = useMemo(() => {
    if (!benchmark || benchmark.length < 2 || equity.length < 2) return "";
    const vals = benchmark.map((p) => p.close);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    return `M${benchmark
      .map((p, i) => {
        const x = (i / (benchmark.length - 1)) * width;
        const y = height - 20 - ((p.close - min) / span) * (height - 40);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" L")}`;
  }, [benchmark, equity.length, height]);

  if (equity.length < 2) return null;
  return (
    <svg data-testid="equity-chart" width={width} height={height} role="img">
      {benchPath && <path d={benchPath} stroke="orange" fill="none" data-testid="benchmark-line" />}
      <path d={path} stroke="#3366cc" fill="none" />
    </svg>
  );
}

export interface Trade {
  ts: string;
  symbol: string;
  side: string;
  offset: string;
  price: number;
  qty: number;
  fee: number;
  reason: string;
}

/** 交易时间线表：前端搜索 + 分页。 */
export function TradesTable({ trades, pageSize = 10 }: { trades: Trade[]; pageSize?: number }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const filtered = useMemo(
    () =>
      trades.filter(
        (t) =>
          !q ||
          t.symbol.includes(q) ||
          t.side.includes(q) ||
          t.ts.includes(q) ||
          (t.reason ?? "").includes(q)
      ),
    [trades, q]
  );
  const pages = Math.max(Math.ceil(filtered.length / pageSize), 1);
  const current = Math.min(page, pages - 1);
  const slice = filtered.slice(current * pageSize, current * pageSize + pageSize);
  return (
    <div data-testid="trades-table">
      <input
        data-testid="trades-search"
        placeholder="搜索标的/方向/备注"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setPage(0);
        }}
      />
      <table>
        <thead>
          <tr>
            <th>时间</th>
            <th>标的</th>
            <th>方向</th>
            <th>开平</th>
            <th>价格</th>
            <th>数量</th>
            <th>手续费</th>
            <th>备注</th>
          </tr>
        </thead>
        <tbody>
          {slice.map((t, i) => (
            <tr key={i}>
              <td>{t.ts}</td>
              <td>{t.symbol}</td>
              <td>{t.side}</td>
              <td>{t.offset}</td>
              <td>{t.price}</td>
              <td>{t.qty}</td>
              <td>{t.fee}</td>
              <td>{t.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div data-testid="trades-pagination">
        第 {current + 1} / {pages} 页，共 {filtered.length} 条
        <button disabled={current === 0} onClick={() => setPage(current - 1)}>
          上一页
        </button>
        <button disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
          下一页
        </button>
      </div>
    </div>
  );
}

export function MetricCard({ label, value }: { label: string; value: number | null | undefined }) {
  return (
    <div className="metric-card" data-testid={`metric-${label}`} data-value={value ?? null}>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{fmtMetric(value)}</div>
    </div>
  );
}

/** 非成功运行：显示状态而非零值明细。 */
export function NonTerminalBanner({
  status,
  error,
}: {
  status: string;
  error?: string | null;
}) {
  const text =
    status === "failed"
      ? `运行失败${error ? `：${error}` : ""}`
      : status === "cancelled"
        ? "运行已取消"
        : status === "cancelling"
          ? "取消请求已受理，等待运行收敛…"
          : "运行进行中…";
  return (
    <div data-testid="run-status-banner" role="status" style={{ padding: 8, background: "#fff6e0" }}>
      运行状态：{text}
    </div>
  );
}
