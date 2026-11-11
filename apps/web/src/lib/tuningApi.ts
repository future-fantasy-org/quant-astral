// 运行历史与调优 API（契约 §5）
import { apiFetch, apiGetPage } from './fetchClient';
import type { Page, Market, RunStatus } from '../types/api';
import type { StrategyRunSummary, RunMetrics } from './strategyApi';
import type { FactorRunSummary } from './factorApi';

export const historyApi = {
  strategiesPage(q: { market?: string; q?: string }): Promise<Page<{ strategy_id: string; name: string; market: Market; run_count: number; last_run_at: string | null }>> {
    return apiGetPage('/run-history/strategies/page', { ...q, limit: 50 });
  },
  factorsPage(q: { market?: string; q?: string }): Promise<Page<{ factor_id: string; name: string; market: Market; run_count: number; last_run_at: string | null }>> {
    return apiGetPage('/run-history/factors/page', { ...q, limit: 50 });
  },
  strategyRunsPage(q: { strategy_id: string; sort_by?: string; sort_order?: string }): Promise<Page<StrategyRunSummary>> {
    return apiGetPage('/run-history/strategy-runs/page', { ...q, limit: 50 });
  },
  factorRunsPage(q: { factor_id: string; sort_by?: string; sort_order?: string }): Promise<Page<FactorRunSummary>> {
    return apiGetPage('/run-history/factor-runs/page', { ...q, limit: 50 });
  },
};

export interface TuningStrategyItem {
  strategy_id: string;
  name: string;
  market: Market;
  last_run_at: string | null;
  run_count: number;
}

export interface TuningCandidate {
  run_id: string;
  candidate_params: Record<string, number>;
  effective_params: Record<string, number>;
  status: RunStatus;
  objective_value: number | null;
  metrics: RunMetrics | null;
  equity_thumbnail: { ts: string; equity: number }[] | null;
  error: string | null;
  applied_at: string | null;
}

export interface TuningTask {
  id: string;
  strategy_id: string;
  objective: string;
  status: RunStatus;
  baseline_run_id: string | null;
  best_run_id: string | null;
  source_code_hash: string;
  source_params: Record<string, unknown>;
  total: number;
  finished: number;
  candidates: TuningCandidate[];
  unused_params?: string[];
  created_at?: string;
}

export const tuningApi = {
  strategiesPage(q: { market?: string; q?: string }): Promise<Page<TuningStrategyItem>> {
    return apiGetPage('/strategy-parameter-tunings/page', { ...q, limit: 50 });
  },
  tasks(strategyId: string): Promise<TuningTask[]> {
    return apiGetPage<TuningTask>(`/strategy/${strategyId}/parameter-tunings`, { limit: 50 }).then((p) => p.items);
  },
  create(strategyId: string, body: { objective: string; param_space: Record<string, number[]>; max_candidates: number }): Promise<{ tuning_id: string }> {
    return apiFetch(`/strategy/${strategyId}/parameter-tunings`, { method: 'POST', body });
  },
  detail(tid: string): Promise<TuningTask> {
    return apiFetch(`/strategy-parameter-tunings/${tid}`);
  },
  cancel(tid: string): Promise<void> {
    return apiFetch(`/strategy-parameter-tunings/${tid}/cancel`, { method: 'POST' });
  },
  /** 应用候选参数：写回 STRATEGY_PARAMS（≠保存版本） */
  apply(runId: string): Promise<{ code: string; revision: number }> {
    return apiFetch(`/strategy-parameter-tunings/runs/${runId}/apply`, { method: 'POST' });
  },
};
