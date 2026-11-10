import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { apiDownload, apiFetch, apiPage, exportUrl } from "../api/client";
import {
  EquityChart,
  MetricCard,
  NonTerminalBanner,
  TradesTable,
  fmtMetric,
  fmtPct,
  type EquityPoint,
  type Trade,
} from "../components/run";

export interface StrategyRunDetail {
  id: string;
  strategy_id: number | null;
  status: string;
  progress: number;
  error: string | null;
  cancel_requested: boolean;
  code: string;
  parameters: Record<string, unknown>;
  equity: EquityPoint[];
  trades: Trade[];
  account_summary: Record<string, number> | null;
  symbol_performance: {
    symbol: string;
    direction: string;
    realized: number;
    unrealized: number;
    fee: number;
    net: number;
  }[];
  log: string;
  metrics: Record<string, number | null>;
  benchmark: { ts: string; close: number }[];
}

export interface RunSummary {
  id: string;
  status: string;
  created_at: string;
}

/** 回测结果页：以运行 ID 加载权威结果；非 succeeded 显示状态而非零值。 */
export function BacktestResultPage() {
  const { id } = useParams<{ id: string }>();
  const { runId } = useParams<{ runId: string }>();
  const [run, setRun] = useState<StrategyRunDetail | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [error, setError] = useState("");
  const activeRunId = runId ?? run?.id ?? "";

  const loadRun = useCallback(
    async (rid: string) => {
      try {
        setRun(await apiFetch<StrategyRunDetail>(`/strategy-runs/${rid}`));
      } catch (e) {
        setError(e instanceof Error ? e.message : "加载失败");
      }
    },
    []
  );

  useEffect(() => {
    if (!id) return;
    void apiPage<RunSummary>(`/strategy/runs/${id}`, { offset: 0, limit: 50 }).then((p) =>
      setRuns(p.items)
    ).catch(() => setRuns([]));
  }, [id]);

  useEffect(() => {
    if (!runId) return;
    void loadRun(runId);
  }, [runId, loadRun]);

  // 非终态轮询（以查询收敛为准）
  useEffect(() => {
    if (!run || ["succeeded", "failed", "cancelled"].includes(run.status)) return;
    const t = setInterval(() => void loadRun(run.id), 1500);
    return () => clearInterval(t);
  }, [run, loadRun]);

  const succeeded = run?.status === "succeeded";

  return (
    <div data-testid="backtest-result">
      <h2>回测结果</h2>
      {error && <div role="alert">{error}</div>}
      <label>
        历史运行{" "}
        <select
          data-testid="run-select"
          value={activeRunId}
          onChange={(e) => void loadRun(e.target.value)}
        >
          <option value="">选择运行</option>
          {runs.map((r) => (
            <option key={r.id} value={r.id}>
              {r.id.slice(0, 8)} · {r.status} · {r.created_at.slice(0, 19)}
            </option>
          ))}
        </select>
      </label>

      {!run && <div data-testid="run-loading">加载中…</div>}

      {run && !succeeded && <NonTerminalBanner status={run.status} error={run.error} />}

      {run && succeeded && (
        <>
          <section data-testid="metrics" style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            <MetricCard label="总收益" value={run.metrics?.total_return} />
            <MetricCard label="年化收益" value={run.metrics?.annual_return} />
            <MetricCard label="最大回撤" value={run.metrics?.max_drawdown_rate} />
            <MetricCard label="夏普" value={run.metrics?.sharpe} />
            <MetricCard label="索提诺" value={run.metrics?.sortino} />
            <MetricCard label="卡玛" value={run.metrics?.calmar} />
            <MetricCard label="交易笔数" value={run.metrics?.trade_count} />
            <MetricCard label="基准收益" value={run.metrics?.benchmark_return} />
            <MetricCard label="最终权益" value={run.metrics?.final_equity} />
          </section>

          <h3>净值曲线（权益 + 基准）</h3>
          <EquityChart equity={run.equity} benchmark={run.benchmark} />
          <div>
            基准收益：{fmtPct(run.metrics?.benchmark_return ?? null)}；总收益：
            {fmtPct(run.metrics?.total_return ?? null)}；回撤（绝对值）：
            {fmtMetric(run.metrics?.max_drawdown ?? null, 2)}
          </div>

          <h3>标的归因</h3>
          <table data-testid="symbol-performance">
            <thead>
              <tr>
                <th>标的</th>
                <th>方向</th>
                <th>已实现</th>
                <th>未实现</th>
                <th>费用</th>
                <th>净盈亏</th>
              </tr>
            </thead>
            <tbody>
              {run.symbol_performance.map((s) => (
                <tr key={s.symbol}>
                  <td>{s.symbol}</td>
                  <td>{s.direction}</td>
                  <td>{fmtMetric(s.realized, 2)}</td>
                  <td>{fmtMetric(s.unrealized, 2)}</td>
                  <td>{fmtMetric(s.fee, 2)}</td>
                  <td>{fmtMetric(s.net, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h3>交易时间线（搜索 + 分页，导出为全量）</h3>
          <TradesTable trades={run.trades} />

          <h3>日志</h3>
          <pre data-testid="run-log" style={{ maxHeight: 200, overflow: "auto" }}>
            {run.log}
          </pre>

          <h3>参数快照</h3>
          <pre data-testid="params-snapshot">{JSON.stringify(run.parameters, null, 2)}</pre>

          <div style={{ display: "flex", gap: 8 }}>
            <a
              data-testid="export-csv"
              href={exportUrl(`/strategy-runs/${run.id}/trades/export.csv`)}
              onClick={(e) => {
                e.preventDefault();
                void apiDownload(`/strategy-runs/${run.id}/trades/export.csv`, `trades-${run.id}.csv`);
              }}
            >
              导出交易 CSV（全量）
            </a>
            <a
              data-testid="export-pdf"
              href={exportUrl(`/strategy-runs/${run.id}/report.pdf`)}
              onClick={(e) => {
                e.preventDefault();
                void apiDownload(`/strategy-runs/${run.id}/report.pdf`, `report-${run.id}.pdf`);
              }}
            >
              导出 PDF 报告
            </a>
            <span style={{ color: "#666" }}>
              PDF 为摘要占位报告，可能不含全部交易/日志；完整明细请用 CSV。
            </span>
          </div>
        </>
      )}
    </div>
  );
}
