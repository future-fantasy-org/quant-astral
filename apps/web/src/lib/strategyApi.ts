// 策略域 API（契约 §3）
import { apiFetch, apiGetPage } from './fetchClient';
import type { Page, Market, ReferenceMarket, RunStatus } from '../types/api';

export interface StrategyCard {
  id: string;
  name: string;
  description: string;
  market: Market;
  reference_market: ReferenceMarket;
  updated_at: string;
  last_run_summary: {
    status: RunStatus;
    total_return: number | null;
    sharpe: number | null;
    max_drawdown: number | null;
    created_at: string;
  } | null;
  equity_thumbnail: { ts: string; equity: number }[] | null;
}

export interface BacktestParams {
  period_start: string;
  period_end: string;
  init_cash: number;
  benchmark: string;
  frequency: string;
  slippage: number;
  fee_rate_multiplier: number;
  margin_multiplier: number;
  symbols?: string[];
}

export interface StrategyDetail {
  id: string;
  name: string;
  description: string;
  market: Market;
  reference_market: ReferenceMarket;
  code: string;
  parameters: {
    backtest: Partial<BacktestParams>;
    strategy: Record<string, unknown>;
  };
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface ValidateError {
  category: string;
  message: string;
  line?: number;
  col?: number;
}

export interface ValidateResp {
  ok: boolean;
  errors: ValidateError[];
  code_hash: string;
}

export interface RunMetrics {
  total_return: number | null;
  annual_return: number | null;
  max_drawdown: number | null;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  trade_count: number | null;
  benchmark_return: number | null;
  win_rate: number | null;
}

export interface StrategyRunSummary {
  id: string;
  strategy_id: string;
  market: Market;
  status: RunStatus;
  event_seq: number;
  cancel_requested: boolean;
  params: BacktestParams;
  progress: { stage: string; percent: number | null } | null;
  metrics: RunMetrics | null;
  performance_preview: { total_return: number; sharpe: number } | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface Trade {
  ts: string;
  symbol: string;
  side: 'buy' | 'sell';
  offset: 'open' | 'close';
  price: number;
  qty: number;
  fee: number;
  reason: string;
}

export interface StrategyRunDetail extends StrategyRunSummary {
  code: string;
  parameters: BacktestParams;
  equity: { ts: string; equity: number; benchmark: number; return_pct: number }[];
  trades: Trade[];
  account_summary: { init_cash: number; final_equity: number; total_fee: number; total_pnl: number };
  symbol_performance: {
    symbol: string;
    direction: string;
    realized_pnl: number;
    unrealized_pnl: number;
    fee: number;
    net_pnl: number;
  }[];
  log: { ts: string; level: string; message: string }[];
  data_version: string;
}

export interface VersionSummary {
  id: string;
  asset_id: string;
  run_id: string | null;
  version_number: number;
  name: string;
  created_at: string;
}

export const strategyApi = {
  page(q: {
    market?: string;
    reference_market?: string;
    q?: string;
    sort_by?: string;
    sort_order?: string;
    offset?: number;
    limit?: number;
  }): Promise<Page<StrategyCard>> {
    return apiGetPage('/strategy/page', q);
  },

  create(body: { name: string; description: string; market: Market; reference_market: ReferenceMarket }): Promise<{ id: string }> {
    return apiFetch('/strategy', { method: 'POST', body });
  },

  get(id: string): Promise<StrategyDetail> {
    return apiFetch(`/strategy/${id}`);
  },

  patch(id: string, body: Partial<StrategyDetail> & { revision: number }): Promise<StrategyDetail> {
    return apiFetch(`/strategy/${id}`, { method: 'PATCH', body });
  },

  delete(id: string, confirmName: string): Promise<void> {
    return apiFetch(`/strategy/${id}?confirm_name=${encodeURIComponent(confirmName)}`, { method: 'DELETE' });
  },

  validateCode(body: { code: string; market: Market; reference_market: ReferenceMarket; scope: string }): Promise<ValidateResp> {
    return apiFetch('/strategy/validate-code', { method: 'POST', body });
  },

  runBacktest(id: string, idempotencyKey: string): Promise<{ run_id: string; status: string; params: BacktestParams }> {
    return apiFetch(`/strategy/run-backtest/${id}`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  runs(id: string): Promise<Page<StrategyRunSummary>> {
    return apiGetPage(`/strategy/runs/${id}`, { limit: 50 });
  },

  runDetail(runId: string): Promise<StrategyRunDetail> {
    return apiFetch(`/strategy-runs/${runId}`);
  },

  cancelRun(runId: string): Promise<void> {
    return apiFetch(`/strategy-runs/${runId}/cancel`, { method: 'POST' });
  },

  versions(id: string): Promise<Page<VersionSummary>> {
    return apiGetPage(`/strategy/${id}/versions`, { limit: 100 });
  },

  saveVersion(id: string, body: { run_id?: string; name?: string }): Promise<{ version_id: string; version_number: number }> {
    return apiFetch(`/strategy/${id}/versions`, { method: 'POST', body });
  },

  restoreVersion(id: string, vid: string): Promise<void> {
    return apiFetch(`/strategy/${id}/versions/${vid}/restore`, { method: 'POST' });
  },

  patchVersion(id: string, vid: string, name: string): Promise<void> {
    return apiFetch(`/strategy/${id}/versions/${vid}`, { method: 'PATCH', body: { name } });
  },

  deleteVersion(id: string, vid: string): Promise<void> {
    return apiFetch(`/strategy/${id}/versions/${vid}`, { method: 'DELETE' });
  },

  aiRepair(id: string): Promise<{ conversation_id: string; run_id: string }> {
    return apiFetch(`/strategy/${id}/ai-repair`, { method: 'POST' });
  },

  aiOptimize(id: string): Promise<{ conversation_id: string; run_id: string }> {
    return apiFetch(`/strategy/${id}/ai-optimize`, { method: 'POST' });
  },
};

/** 回测进度 SSE（progress 事件） */
export function backtestProgressUrl(runId: string): string {
  return `/pandaApi/agent_quant/api/strategy-runs/${runId}/stream`;
}
