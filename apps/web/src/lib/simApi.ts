// 仿真盘 API（契约 §6）：研究侧 + 交易侧（/poc/trade 前缀）
import { apiFetch, apiGetPage } from './fetchClient';
import type { Page, Market, RunStatus } from '../types/api';

const TRADE = '/pandaApi/poc/trade/simulation-accounts';

export interface SimAccountListItem {
  id: string;
  name: string;
  market: Market;
  strategy_name: string;
  version_number: number;
  status: string;
  updated_at: string;
}

export interface SimAccountDetail {
  id: string;
  strategy_id: string;
  version_id: string;
  run_id: string | null;
  market: Market;
  name: string;
  init_cash: number;
  strategy_name: string;
  version_number: number;
  created_at: string;
  trading_status: 'running' | 'stopped' | 'starting' | 'stopping' | 'failed' | 'unknown';
  error_message?: string;
}

export interface VersionedStrategy {
  id: string;
  name: string;
  market: Market;
  versions: { id: string; version_number: number; name: string; updated_at: string }[];
}

export interface StockFunds {
  availableFunds: number;
  frozenCapital: number;
  marketValue: number;
  totalProfit: number;
  totalCommission: number;
  netValue: number;
  t1SellableMarketValue: number;
}

export interface FuturesFunds {
  availableFunds: number;
  margin: number;
  marginRatio: number;
  contractLeverage: number;
  longMarketValue: number;
  shortMarketValue: number;
  netExposureRatio: number;
  holdingPnl: number;
}

export interface Position {
  symbol: string;
  volume: number;
  sellable: number;
  tdPosition: number;
  ydPosition: number;
  frozenPosition: number;
  costPrice: number;
  lastPrice: number;
  marketValue: number;
  floatPnl: number;
  direction?: string;
  margin?: number;
  holdPnl?: number;
}

export interface SimOrder {
  id: string;
  symbol: string;
  side: string;
  price: number;
  orderedQty: number;
  filledQty: number;
  status: string;
  ts: string;
  offset?: string;
}

export interface SimTrade {
  id: string;
  order_id: string;
  symbol: string;
  side: string;
  offset?: string;
  price: number;
  qty: number;
  amount: number;
  fee: number;
  close_pnl?: number;
  ts: string;
}

export interface SimLog {
  ts: string;
  level: string;
  message: string;
}

export interface SimPerformance {
  equity_curve: { ts: string; equity: number }[];
  drawdown: { ts: string; value: number }[];
  risk_adjusted: Record<string, number | null>;
  trade_quality: Record<string, number | null>;
  execution_quality: Record<string, number | null>;
  monthly_returns: { month: string; value: number }[];
  symbol_attribution: { symbol: string; pnl: number }[];
  daily_performance: { ts: string; pnl: number }[];
  insufficient_reason?: string;
}

export const simApi = {
  versionedPage(q: { market?: string }): Promise<Page<VersionedStrategy>> {
    return apiGetPage('/strategy/versioned-page', { ...q, limit: 50 });
  },

  list(): Promise<Page<SimAccountListItem>> {
    return apiGetPage('/simulation-accounts', { limit: 50 });
  },

  create(body: { strategy_id: string; version_id: string; name?: string; init_cash: number }): Promise<{ id: string; status: string }> {
    return apiFetch('/simulation-accounts', { method: 'POST', body });
  },

  get(id: string): Promise<SimAccountDetail> {
    return apiFetch(`/simulation-accounts/${id}`);
  },

  patch(id: string, body: { name?: string; version_id?: string }): Promise<void> {
    return apiFetch(`/simulation-accounts/${id}`, { method: 'PATCH', body });
  },

  delete(id: string, confirmName: string): Promise<void> {
    return apiFetch(`/simulation-accounts/${id}?confirm_name=${encodeURIComponent(confirmName)}`, { method: 'DELETE' });
  },

  control(id: string, action: 'start' | 'stop' | 'restart'): Promise<{ status: string; requested: boolean }> {
    return apiFetch(`/simulation-accounts/${id}/${action}`, { method: 'POST' });
  },

  // ---- 交易侧 ----
  funds<T = StockFunds | FuturesFunds>(id: string): Promise<T> {
    return apiFetch(`${TRADE}/${id}/funds`);
  },
  positions(id: string): Promise<{ items: Position[] }> {
    return apiFetch(`${TRADE}/${id}/positions`);
  },
  orders(id: string, q: { scope?: string; skip?: number; count?: number }): Promise<Page<SimOrder>> {
    return apiGetPage(`${TRADE}/${id}/orders`, { ...q });
  },
  trades(id: string, q: { scope?: string; skip?: number; count?: number }): Promise<Page<SimTrade>> {
    return apiGetPage(`${TRADE}/${id}/trades`, { ...q });
  },
  minuteCurve(id: string): Promise<{ bars: { ts: string; equity: number; pnl: number }[] }> {
    return apiFetch(`${TRADE}/${id}/curves/minute`);
  },
  logs(id: string, q: { level?: string; count?: number }): Promise<Page<SimLog>> {
    return apiGetPage(`${TRADE}/${id}/logs`, q);
  },
  source(id: string): Promise<{ code: string }> {
    return apiFetch(`${TRADE}/${id}/source`);
  },
  performance(id: string, range: 'today' | 'month' | 'year' | 'all'): Promise<SimPerformance> {
    return apiFetch(`${TRADE}/${id}/performance?range=${range}`);
  },
  dailyReportUrl(id: string): string {
    return `${TRADE}/${id}/daily-report.xlsx`;
  },
  logsDownloadUrl(id: string, start: string, end: string): string {
    return `${TRADE}/${id}/logs/download?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
  },
};

export type { RunStatus };
