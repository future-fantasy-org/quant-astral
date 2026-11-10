import { useCallback, useEffect, useState } from "react";
import { apiFetch, apiPage } from "../api/client";

interface TuningStrategyItem {
  strategy_id: number;
  strategy_name: string;
  market: string;
  last_run_at: string | null;
  task_count: number;
}

interface TuningTask {
  id: string;
  strategy_id: number;
  objective: string;
  status: string;
  total_candidates: number;
  completed_count: number;
  failed_count: number;
  cancelled_count: number;
  best_run_id: string | null;
  baseline_run_id: string | null;
  warnings: string[];
  created_at: string;
  finished_at: string | null;
}

interface TuningCandidate {
  run_id: string;
  candidate_params: Record<string, unknown>;
  effective_strategy_params: Record<string, unknown>;
  is_baseline: boolean;
  status: string;
  objective_value: number | null;
  metrics: Record<string, number | null>;
  equity: { ts: string; equity: number }[];
  error: string | null;
  applied_at: string | null;
}

interface TuningDetail extends TuningTask {
  candidates: TuningCandidate[];
}

/** 参数调优页：策略聚合列表 → 任务列表 → 任务详情（进度/候选表/净值对比/取消/应用）。 */
export function TuningPage() {
  const [strategy, setStrategy] = useState<TuningStrategyItem | null>(null);
  const [tasks, setTasks] = useState<TuningTask[] | null>(null);
  const [detail, setDetail] = useState<TuningDetail | null>(null);
  const [message, setMessage] = useState("");
  const [confirmApply, setConfirmApply] = useState<TuningCandidate | null>(null);

  const [strategies, setStrategies] = useState<TuningStrategyItem[]>([]);

  const loadStrategies = useCallback(async () => {
    setStrategy(null);
    setTasks(null);
    setDetail(null);
    const page = await apiPage<TuningStrategyItem>("/strategy-parameter-tunings/page", {
      offset: 0,
      limit: 50,
    });
    setStrategies(page.items);
  }, []);
  useEffect(() => {
    void loadStrategies().catch(() => setStrategies([]));
  }, [loadStrategies]);

  const openStrategy = async (s: TuningStrategyItem) => {
    setMessage("");
    setDetail(null);
    setStrategy(s);
    const list = await apiFetch<TuningTask[]>(`/strategy/${s.strategy_id}/parameter-tunings`);
    setTasks(list);
  };

  const openTask = async (t: TuningTask) => {
    setMessage("");
    setDetail(await apiFetch<TuningDetail>(`/strategy-parameter-tunings/${t.id}`));
  };

  const refreshDetail = async (tid: string) => {
    setDetail(await apiFetch<TuningDetail>(`/strategy-parameter-tunings/${tid}`));
  };

  const cancelTask = async (tid: string) => {
    setMessage("");
    try {
      await apiFetch(`/strategy-parameter-tunings/${tid}/cancel`, { method: "POST" });
      await refreshDetail(tid);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "取消失败");
    }
  };

  const applyCandidate = async (tid: string, runId: string) => {
    setMessage("");
    try {
      await apiFetch(`/strategy-parameter-tunings/${tid}/runs/${runId}/apply`, { method: "POST" });
      setConfirmApply(null);
      setMessage("已应用候选参数。请回测确认后另行保存版本。");
      await refreshDetail(tid);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "应用失败");
    }
  };

  // 净值 SVG 叠加：基线 + 各成功候选
  const equitySeries = (detail?: TuningDetail | null) => {
    if (!detail) return [];
    return detail.candidates
      .filter((c) => c.status === "succeeded" && (c.equity?.length ?? 0) > 1)
      .slice(0, 8)
      .map((c) => ({
        runId: c.run_id,
        isBaseline: c.run_id === detail.baseline_run_id,
        isBest: c.run_id === detail.best_run_id,
        points: c.equity.map((p) => Number(p.equity) || 0),
      }));
  };

  return (
    <div data-testid="tuning-page">
      <h2>参数调优</h2>
      {message && <span role="status">{message}</span>}

      {!strategy && (
        <table data-testid="tuning-strategies">
          <thead>
            <tr>
              <th>策略</th>
              <th>市场</th>
              <th>任务数</th>
              <th>最近运行</th>
            </tr>
          </thead>
          <tbody>
            {strategies.map((s) => (
              <tr
                key={s.strategy_id}
                data-testid={`tuning-strategy-${s.strategy_id}`}
                style={{ cursor: "pointer" }}
                onClick={() => void openStrategy(s)}
              >
                <td>{s.strategy_name}</td>
                <td>{s.market}</td>
                <td>{s.task_count}</td>
                <td>{s.last_run_at?.slice(0, 19) ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {strategy && !detail && (
        <section data-testid="task-list">
          <button onClick={() => setStrategy(null)}>返回策略列表</button>
          <h3>{strategy.strategy_name} 的调优任务</h3>
          <ul>
            {(tasks ?? []).map((t) => (
              <li
                key={t.id}
                data-testid={`tuning-task-${t.id}`}
                style={{ cursor: "pointer" }}
                onClick={() => void openTask(t)}
              >
                <span>
                  {t.objective} · {t.status} · 候选 {t.completed_count}/{t.total_candidates}
                </span>
                {t.status === "running" && (
                  <button onClick={() => void cancelTask(t.id)}>取消</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail && (
        <section data-testid="tuning-detail">
          <button
            onClick={() => {
              setDetail(null);
              void openStrategy(strategy!);
            }}
          >
            返回任务列表
          </button>
          <h3>
            任务 {detail.objective} · {detail.status}
          </h3>
          <div data-testid="tuning-progress">
            进度 {detail.completed_count + detail.failed_count + detail.cancelled_count}/
            {detail.total_candidates}
            <progress
              value={detail.completed_count + detail.failed_count + detail.cancelled_count}
              max={Math.max(detail.total_candidates, 1)}
            />
          </div>

          {(detail.warnings ?? []).length > 0 && (
            <div data-testid="tuning-warnings" role="alert" style={{ color: "darkorange" }}>
              {detail.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          <EquityChart series={equitySeries(detail)} />

          <table data-testid="candidate-table">
            <thead>
              <tr>
                <th>候选</th>
                <th>目标值</th>
                <th>年化</th>
                <th>最大回撤</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {detail.candidates.map((c) => (
                <tr
                  key={c.run_id}
                  data-testid={`candidate-${c.run_id}`}
                  style={c.run_id === detail.best_run_id ? { fontWeight: "bold" } : undefined}
                >
                  <td>
                    {c.is_baseline ? "基线" : JSON.stringify(c.candidate_params)}
                    {c.run_id === detail.best_run_id && (
                      <span data-testid="best-marker">（最佳）</span>
                    )}
                  </td>
                  <td>{c.objective_value ?? "—"}</td>
                  <td>{c.metrics?.annual_return ?? "—"}</td>
                  <td>{c.metrics?.max_drawdown ?? "—"}</td>
                  <td>{c.status}</td>
                  <td>
                    {c.status === "succeeded" && !c.applied_at && (
                      <button onClick={() => setConfirmApply(c)}>应用</button>
                    )}
                    {c.applied_at && <span>已应用</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {confirmApply && detail && (
        <div data-testid="apply-confirm" role="dialog" aria-label="应用候选确认">
          <p>
            应用该候选组合将<strong>覆盖</strong>当前策略代码中的 STRATEGY_PARAMS
            参数范围；应用后需另行<strong>保存版本</strong>才会固化为策略版本。
          </p>
          <button
            data-testid="apply-confirm-btn"
            onClick={() => void applyCandidate(detail.id, confirmApply.run_id)}
          >
            确认应用
          </button>
          <button data-testid="apply-cancel-btn" onClick={() => setConfirmApply(null)}>
            取消
          </button>
        </div>
      )}
    </div>
  );
}

/** 净值 SVG 叠加对比：所有曲线按全局极值归一化。 */
export function EquityChart({
  series,
}: {
  series: { runId: string; isBaseline: boolean; isBest: boolean; points: number[] }[];
}) {
  if (series.length === 0) return null;
  const all = series.flatMap((s) => s.points);
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = max - min || 1;
  const width = 300;
  const height = 100;
  const path = (points: number[]) =>
    points
      .map((v, i) => {
        const x = (i / Math.max(points.length - 1, 1)) * width;
        const y = height - ((v - min) / span) * height;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  return (
    <svg data-testid="equity-overlay" width={width} height={height} role="img">
      {series.map((s) => (
        <path
          key={s.runId}
          d={path(s.points)}
          fill="none"
          stroke={s.isBaseline ? "#888" : s.isBest ? "#d33" : "#36c"}
          strokeWidth={s.isBaseline || s.isBest ? 2 : 1}
        />
      ))}
    </svg>
  );
}
