// 行情域 API（契约 §7.1）
import { apiFetch, apiGetPage } from './fetchClient';
import type { Page, Market } from '../types/api';

export type AssetType = 'stock' | 'etf' | 'futures';

export interface Instrument {
  symbol: string;
  name: string;
  market: Market;
  asset_type: AssetType;
  dominant_id?: string;
  contract_multiplier?: number;
  trading_hours?: string;
}

export interface Snapshot {
  symbol: string;
  name: string;
  last: number;
  change: number;
  change_pct: number;
  open: number;
  high: number;
  low: number;
  prev_close: number;
  volume: number;
  amount: number;
  ts: string;
  market_status: string;
  settlement?: number;
  open_interest?: number;
}

export interface Bar {
  ts: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  a: number;
}

export type Period = '1m' | '5m' | '15m' | '60m' | '1d' | '1w' | '1M';

export interface CloseQuote {
  bids: [number, number][];
  asks: [number, number][];
  ts: string;
}

export interface MarketContext {
  ts: string;
  partial: boolean;
  groups: { topic: 'risk' | 'events' | 'flows' | 'positions'; items: { label: string; value: string }[] }[];
}

export const marketApi = {
  instruments(q: { market?: Market; asset_type?: string; q?: string; offset?: number; limit?: number }): Promise<Page<Instrument>> {
    return apiGetPage('/market/instruments', q);
  },

  snapshot(market: Market, symbol: string): Promise<Snapshot> {
    return apiFetch(`/market/snapshot?market=${market}&symbol=${encodeURIComponent(symbol)}`);
  },

  intraday(market: Market, symbol: string): Promise<{ trading_day: string; prev_close: number; bars: Bar[] }> {
    return apiFetch(`/market/intraday?market=${market}&symbol=${encodeURIComponent(symbol)}`);
  },

  klines(q: { market: Market; symbol: string; period: Period; limit?: number; before?: string; end_date?: string }): Promise<{ bars: Bar[]; has_more: boolean; next_before: string | null }> {
    return apiGetPageDeep(q);
  },

  klineUpdates(q: { market: Market; symbol: string; period: Period; since: string; limit?: number }): Promise<{ bars: Bar[] }> {
    return apiFetch(`/market/klines/updates?market=${q.market}&symbol=${encodeURIComponent(q.symbol)}&period=${q.period}&since=${encodeURIComponent(q.since)}&limit=${q.limit ?? 50}`);
  },

  closeQuote(market: Market, symbol: string): Promise<CloseQuote> {
    return apiFetch(`/market/close-quote?market=${market}&symbol=${encodeURIComponent(symbol)}`);
  },

  context(market: Market, symbol: string): Promise<MarketContext> {
    return apiFetch(`/market/context?market=${market}&symbol=${encodeURIComponent(symbol)}`);
  },
};

/** klines 返回非标准分页（bars/has_more/next_before），单独处理查询串 */
function apiGetPageDeep(q: Record<string, unknown>): Promise<{ bars: Bar[]; has_more: boolean; next_before: string | null }> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  return apiFetch(`/market/klines?${qs.toString()}`);
}
