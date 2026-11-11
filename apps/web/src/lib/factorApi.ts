// 因子域 API（契约 §4）
import { apiFetch, apiGetPage } from './fetchClient';
import type { Page, Market, RunStatus } from '../types/api';
import type { ValidateResp } from './strategyApi';

export type CodeType = 'formula' | 'python';

export interface FactorCard {
  id: string;
  name: string;
  description: string;
  market: Market;
  code_type: CodeType;
  updated_at: string;
  last_analysis_summary: { ic_mean: number | null; icir: number | null; status: RunStatus } | null;
  return_thumbnail: { ts: string; value: number }[] | null;
}

export interface FactorAnalysisParams {
  period_start: string;
  period_end: string;
  adjustment_cycle: number;
  group_number: number;
  factor_direction: 1 | -1;
  stock_pool: string;
  market_type: string | null;
}

export interface FactorDetail {
  id: string;
  name: string;
  description: string;
  market: Market;
  code_type: CodeType;
  code: string;
  parameters: { analysis: Partial<FactorAnalysisParams> };
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface FactorRunSummary {
  id: string;
  factor_id: string;
  status: RunStatus;
  params: FactorAnalysisParams;
  progress: { stage: string; percent: number | null } | null;
  factor_data: FactorData | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface FactorData {
  ic_mean: number;
  ic_std: number;
  icir: number;
  rank_ic_mean: number;
  significance_p: number;
  monotonicity: number;
  long_short_annual: number;
  long_short_sharpe: number;
  long_short_max_dd: number;
  display?: Record<string, string>;
  group_return: { group: string; cumulative: { ts: string; value: number }[] }[];
  last_date_top_factor: { symbol: string; name: string; value: number }[];
  return_chart: { long: { ts: string; value: number }[]; short: { ts: string; value: number }[]; long_short: { ts: string; value: number }[] };
  ic_charts: {
    series: { ts: string; ic: number; rank_ic: number }[];
    distribution: { ic_bins: number[]; ic_counts: number[] };
    decay: { lag: number; ic: number }[];
    autocorr: { lag: number; value: number }[];
  };
}

export interface ToStrategyStockConfig {
  kind: 'stock';
  name: string;
  stock_pool: string;
  period_start: string;
  period_end: string;
  init_cash: number;
  factor_direction: 1 | -1;
  rebalance_days: number;
  top_n: number;
  weighting: string;
  position_per_stock: number;
  buffer_ratio: number;
  min_hold_days: number;
  take_profit: number | null;
  stop_loss: number | null;
  exclude_st: boolean;
}

export interface ToStrategyFuturesConfig {
  kind: 'futures';
  name: string;
  period_start: string;
  period_end: string;
  init_cash: number;
  factor_direction: 1 | -1;
  rebalance_days: number;
  hold_symbols: number;
  lots_per_symbol: number;
  buffer_ratio: number;
  min_hold_days: number;
  take_profit: number | null;
  stop_loss: number | null;
}

export const factorApi = {
  page(q: { market?: string; q?: string; offset?: number; limit?: number }): Promise<Page<FactorCard>> {
    return apiGetPage('/factor/page', q);
  },

  create(body: { name: string; description: string; market: Market }): Promise<{ id: string }> {
    return apiFetch('/factor', { method: 'POST', body });
  },

  get(id: string): Promise<FactorDetail> {
    return apiFetch(`/factor/${id}`);
  },

  patch(id: string, body: Partial<FactorDetail> & { revision: number }): Promise<FactorDetail> {
    return apiFetch(`/factor/${id}`, { method: 'PATCH', body });
  },

  delete(id: string, confirmName: string): Promise<void> {
    return apiFetch(`/factor/${id}?confirm_name=${encodeURIComponent(confirmName)}`, { method: 'DELETE' });
  },

  validateCode(body: { code: string; code_type: CodeType; market: Market; scope: string }): Promise<ValidateResp> {
    return apiFetch('/factor/validate-code', { method: 'POST', body });
  },

  runAnalysis(id: string, idempotencyKey: string): Promise<{ run_id: string; status: string; params: FactorAnalysisParams }> {
    return apiFetch(`/factor/run-analysis/${id}`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey } });
  },

  runs(id: string): Promise<Page<FactorRunSummary>> {
    return apiGetPage(`/factor/runs/${id}`, { limit: 50 });
  },

  runDetail(runId: string): Promise<FactorRunSummary & { factor_data: FactorData }> {
    return apiFetch(`/factor-runs/${runId}`);
  },

  cancelRun(runId: string): Promise<void> {
    return apiFetch(`/factor-runs/${runId}/cancel`, { method: 'POST' });
  },

  versions(id: string): Promise<Page<import('./strategyApi').VersionSummary>> {
    return apiGetPage(`/factor/${id}/versions`, { limit: 100 });
  },

  saveVersion(id: string, body: { run_id?: string; name?: string }): Promise<{ version_id: string; version_number: number }> {
    return apiFetch(`/factor/${id}/versions`, { method: 'POST', body });
  },

  restoreVersion(id: string, vid: string): Promise<void> {
    return apiFetch(`/factor/${id}/versions/${vid}/restore`, { method: 'POST' });
  },

  patchVersion(id: string, vid: string, name: string): Promise<void> {
    return apiFetch(`/factor/${id}/versions/${vid}`, { method: 'PATCH', body: { name } });
  },

  deleteVersion(id: string, vid: string): Promise<void> {
    return apiFetch(`/factor/${id}/versions/${vid}`, { method: 'DELETE' });
  },

  aiOptimize(id: string): Promise<{ conversation_id: string; run_id: string }> {
    return apiFetch(`/factor/${id}/ai-optimize`, { method: 'POST' });
  },

  /** 因子转策略：进入关联会话生成策略，不自动回测 */
  toStrategy(id: string, config: ToStrategyStockConfig | ToStrategyFuturesConfig): Promise<{ conversation_id: string; run_id: string }> {
    return apiFetch(`/factor/${id}/to-strategy`, { method: 'POST', body: config });
  },
};

export function factorRunStreamUrl(runId: string): string {
  return `/pandaApi/agent_quant/api/factor-runs/${runId}/stream?after_seq=0`;
}
