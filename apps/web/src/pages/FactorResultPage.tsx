import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { apiFetch, apiPage } from "../api/client";
import { EquityChart, MetricCard, NonTerminalBanner, fmtPct } from "../components/run";
import type { RunSummary } from "./BacktestResultPage";

interface FactorRunDetail {
  id: string;
  factor_id: number | null;
  status: string;
  progress: number;
  error: string | null;
  code: string;
  code_type: string;
  parameters: Record<string, unknown>;
  factor_data: {
    ic_mean: number | null;
    rank_ic_mean: number | null;
    icir: number | null;
    rank_icir: number | null;
    ic_std: number | null;
    ic_count: number;
    units: Record<string, string>;
  } | null;
  group_return: { group: number; cumulative_return: number; description?: string }[];
  last_date_top_factor: { ts: string; symbol: string; factor_value: number }[];
  return_chart: {
    group_curve: Record<string, number | string>[];
    long_short_curve: { ts: string; long_short: number }[];
  } | null;
  ic_charts: {
    ic_series: { ts: string; ic: number | null; rank_ic: number | null }[];
    ic_distribution: { bucket: number; count: number }[];
    ic_decay: { lag: number; ic_mean: number | null }[];
    ic_autocorr: number | null;
  } | null;
}

/** 因子分析结果页：以运行 ID 加载权威结果。 */
export function FactorResultPage() {
  const { id } = useParams<{ id: string }>();
  const { runId } = useParams<{ runId: string }>();
  const [run, setRun] = useState<FactorRunDetail | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [error, setError] = useState("");

  const loadRun = useCallback(async (rid: string) => {
    try {
      setRun(await apiFetch<FactorRunDetail>(`/factor-runs/${rid}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    }
  }, []);

  useEffect(() => {
    if (!id) return;
    void apiPage<RunSummary>(`/factor/runs/${id}`, { offset: 0, limit: 50 })
      .then((p) => setRuns(p.items))
      .catch(() => setRuns([]));
  }, [id]);

  useEffect(() => {
    if (runId) void loadRun(runId);
  }, [runId, loadRun]);

  useEffect(() => {
    if (!run || ["succeeded", "failed", "cancelled"].includes(run.status)) return;
    const t = setInterval(() => void loadRun(run.id), 1500);
    return () => clearInterval(t);
  }, [run, loadRun]);

  const succeeded = run?.status === "succeeded";
  const groupCurve = run?.return_chart?.group_curve ?? [];
  // 分组累计收益曲线：取 group_1..N 折线（SVG 复用净值组件按组绘制一条主组线即可读）
  const firstGroupSeries = groupCurve.map((p) => ({
    ts: String(p.ts),
    equity: 1 + Number(p.group_1 ?? 0),
  }));

  return (
    <div data-testid="factor-result">
      <h2>因子分析结果</h2>
      {error && <div role="alert">{error}</div>}
      <label>
        历史运行{" "}
        <select data-testid="run-select" value={runId ?? ""} onChange={(e) => void loadRun(e.target.value)}>
          <option value="">选择运行</option>
          {runs.map((r) => (
            <option key={r.id} value={r.id}>
              {r.id.slice(0, 8)} · {r.status}
            </option>
          ))}
        </select>
      </label>

      {run && !succeeded && <NonTerminalBanner status={run.status} error={run.error} />}

      {run && succeeded && (
        <>
          <section data-testid="metrics" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <MetricCard label="IC均值" value={run.factor_data?.ic_mean ?? null} />
            <MetricCard label="RankIC" value={run.factor_data?.rank_ic_mean ?? null} />
            <MetricCard label="ICIR" value={run.factor_data?.icir ?? null} />
            <MetricCard label="RankICIR" value={run.factor_data?.rank_icir ?? null} />
            <MetricCard label="IC标准差" value={run.factor_data?.ic_std ?? null} />
          </section>
          <div style={{ color: "#666" }}>
            口径：{run.factor_data?.units?.ic_mean ?? "—"}
          </div>

          <h3>分组累计收益（第 1 组）</h3>
          {firstGroupSeries.length >= 2 ? (
            <EquityChart equity={firstGroupSeries} />
          ) : (
            <div>分组曲线数据不足</div>
          )}

          <h3>分组收益表</h3>
          <table data-testid="group-return-table">
            <thead>
              <tr>
                <th>分组</th>
                <th>累计收益</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              {run.group_return.map((g) => (
                <tr key={g.group}>
                  <td>第 {g.group} 组</td>
                  <td>{fmtPct(g.cumulative_return)}</td>
                  <td>{g.description ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h3>最新因子值</h3>
          <table data-testid="top-factor-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>标的</th>
                <th>因子值</th>
              </tr>
            </thead>
            <tbody>
              {run.last_date_top_factor.map((f) => (
                <tr key={f.symbol}>
                  <td>{f.ts}</td>
                  <td>{f.symbol}</td>
                  <td>{f.factor_value}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h3>IC 序列 / 衰减 / 自相关</h3>
          <div data-testid="ic-summary">
            IC 样本数：{run.factor_data?.ic_count ?? 0}；IC 自相关：
            {run.ic_charts?.ic_autocorr ?? "—"}
            ；IC 衰减：
            {(run.ic_charts?.ic_decay ?? [])
              .map((d) => `L${d.lag}=${d.ic_mean ?? "—"}`)
              .join("，")}
          </div>

          <h3>分析参数快照</h3>
          <pre data-testid="params-snapshot">{JSON.stringify(run.parameters, null, 2)}</pre>
        </>
      )}
    </div>
  );
}
