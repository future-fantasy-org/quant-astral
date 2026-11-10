import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { apiFetch, apiPage } from "../api/client";
import { EquityChart, MetricCard, NonTerminalBanner, fmtPct } from "../components/run";
import type { RunSummary } from "./BacktestResultPage";

/** 转策略表单字段定义：按 market 区分（§5.3 选股配置）。 */
interface ToStrategyField {
  key: string;
  label: string;
  type?: "text" | "number" | "select" | "checkbox";
  options?: { value: string | number; label: string }[];
  step?: string;
}

const STOCK_FIELDS: ToStrategyField[] = [
  { key: "strategy_name", label: "策略名称" },
  { key: "stock_pool", label: "股票池" },
  { key: "period_start", label: "开始日期" },
  { key: "period_end", label: "结束日期" },
  { key: "init_cash", label: "初始资金", type: "number", step: "1" },
  {
    key: "factor_direction", label: "因子方向", type: "select",
    options: [{ value: 1, label: "正（值越大越好）" }, { value: -1, label: "负（值越小越好）" }],
  },
  { key: "adjustment_cycle", label: "调仓周期（交易日）", type: "number", step: "1" },
  { key: "top_n", label: "Top-N 选股数", type: "number", step: "1" },
  {
    key: "weight_method", label: "加权方式", type: "select",
    options: [{ value: "equal", label: "等权" }, { value: "factor_weight", label: "因子加权" }],
  },
  { key: "position_per_stock", label: "单股仓位上限", type: "number", step: "0.01" },
  { key: "switch_buffer", label: "换仓缓冲", type: "number", step: "0.01" },
  { key: "min_hold_days", label: "最短持有（交易日）", type: "number", step: "1" },
  { key: "take_profit", label: "止盈（可选）", type: "number", step: "0.01" },
  { key: "stop_loss", label: "止损（可选）", type: "number", step: "0.01" },
  { key: "exclude_st", label: "剔除 ST 股", type: "checkbox" },
];

const FUTURES_FIELDS: ToStrategyField[] = [
  { key: "strategy_name", label: "策略名称" },
  { key: "period_start", label: "开始日期" },
  { key: "period_end", label: "结束日期" },
  { key: "init_cash", label: "初始资金", type: "number", step: "1" },
  {
    key: "factor_direction", label: "因子方向", type: "select",
    options: [{ value: 1, label: "正（值越大越好）" }, { value: -1, label: "负（值越小越好）" }],
  },
  { key: "adjustment_cycle", label: "调仓周期（交易日）", type: "number", step: "1" },
  { key: "hold_count", label: "持仓合约数", type: "number", step: "1" },
  { key: "lots_per_symbol", label: "每合约手数", type: "number", step: "1" },
  { key: "switch_buffer", label: "换仓缓冲", type: "number", step: "0.01" },
  { key: "min_hold_days", label: "最短持有（交易日）", type: "number", step: "1" },
  { key: "take_profit", label: "止盈（可选）", type: "number", step: "0.01" },
  { key: "stop_loss", label: "止损（可选）", type: "number", step: "0.01" },
];

function defaultForm(market: string): Record<string, string | number | boolean> {
  if (market === "futures") {
    return {
      strategy_name: "", period_start: "20230101", period_end: "20251231",
      init_cash: 1000000, factor_direction: 1, adjustment_cycle: 5,
      hold_count: 3, lots_per_symbol: 1, switch_buffer: 0.1, min_hold_days: 3,
      take_profit: "", stop_loss: "",
    };
  }
  return {
    strategy_name: "", stock_pool: "沪深300", period_start: "20230101", period_end: "20251231",
    init_cash: 1000000, factor_direction: 1, adjustment_cycle: 5, top_n: 10,
    weight_method: "equal", position_per_stock: 0.1, switch_buffer: 0.1, min_hold_days: 3,
    take_profit: "", stop_loss: "", exclude_st: false,
  };
}

interface FactorRunDetail {
  id: string;
  factor_id: number | null;
  market: string;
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
  const [toStrategyOpen, setToStrategyOpen] = useState(false);
  const [form, setForm] = useState<Record<string, string | number | boolean>>(() => defaultForm("stock"));
  const [toStrategyMsg, setToStrategyMsg] = useState<{ strategyId: number } | null>(null);
  const [toStrategyError, setToStrategyError] = useState("");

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
  const fields = run?.market === "futures" ? FUTURES_FIELDS : STOCK_FIELDS;

  const submitToStrategy = async () => {
    if (!id) return;
    setToStrategyError("");
    try {
      const payload: Record<string, unknown> = { ...form };
      // 可选数值字段留空则不上送
      for (const k of ["take_profit", "stop_loss"]) {
        if (payload[k] === "" || payload[k] === undefined) delete payload[k];
      }
      const data = await apiFetch<{ strategy_id: number; conversation_id: number }>(
        `/factor/${id}/to-strategy`,
        { method: "POST", body: JSON.stringify(payload) }
      );
      setToStrategyMsg({ strategyId: data.strategy_id });
    } catch (e) {
      setToStrategyError(e instanceof Error ? e.message : "提交失败");
    }
  };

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

          <button
            data-testid="to-strategy-btn"
            onClick={() => {
              setForm(defaultForm(run.market));
              setToStrategyMsg(null);
              setToStrategyError("");
              setToStrategyOpen(true);
            }}
          >
            转策略
          </button>
        </>
      )}

      {toStrategyOpen && (
        <div data-testid="to-strategy-modal" role="dialog" aria-label="因子转策略">
          <h3>因子转策略（{run?.market === "futures" ? "期货" : "股票"}选股配置）</h3>
          {toStrategyMsg ? (
            <div data-testid="to-strategy-success">
              策略已入库，请检查代码并另行运行回测。{" "}
              <Link to={`/strategies/${toStrategyMsg.strategyId}`}>查看策略详情</Link>
              <div>
                <button onClick={() => setToStrategyOpen(false)}>关闭</button>
              </div>
            </div>
          ) : (
            <>
              {fields.map((f) =>
                f.type === "checkbox" ? (
                  <label key={f.key} data-testid={`field-${f.key}`}>
                    <input
                      type="checkbox"
                      checked={Boolean(form[f.key])}
                      onChange={(e) => setForm({ ...form, [f.key]: e.target.checked })}
                    />{" "}
                    {f.label}
                  </label>
                ) : f.type === "select" ? (
                  <label key={f.key} data-testid={`field-${f.key}`}>
                    {f.label}{" "}
                    <select
                      value={String(form[f.key])}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          [f.key]:
                            f.options && typeof f.options[0].value === "number"
                              ? Number(e.target.value)
                              : e.target.value,
                        })
                      }
                    >
                      {f.options?.map((o) => (
                        <option key={String(o.value)} value={String(o.value)}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label key={f.key} data-testid={`field-${f.key}`}>
                    {f.label}{" "}
                    <input
                      type={f.type === "number" ? "number" : "text"}
                      step={f.step}
                      value={String(form[f.key] ?? "")}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          [f.key]: f.type === "number" ? e.target.value : e.target.value,
                        })
                      }
                    />
                  </label>
                )
              )}
              {toStrategyError && <div role="alert">{toStrategyError}</div>}
              <button data-testid="to-strategy-submit" onClick={() => void submitToStrategy()}>
                提交
              </button>
              <button onClick={() => setToStrategyOpen(false)}>取消</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
