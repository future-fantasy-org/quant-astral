export interface Envelope<T> {
  code: number
  message: string
  data: T
  request_id: string
  timestamp: number
}

export interface PageResult<T> {
  items: T[]
  total: number
  has_more: boolean
  next_offset: number | null
}

export interface UserInfo {
  id: string
  username: string
  display_name?: string
  role?: string
  role_display_name?: string
  status?: 'active' | 'disabled'
  menus?: string[]
  role_menus?: string[]
  extra_menus?: string[]
  denied_menus?: string[]
  allowed_models?: string[]
  computing_power?: number
  token_version?: number
  created_at?: string
  updated_at?: string
}

export interface Conversation {
  id: string
  title: string
  last_message_at: string | null
  pinned: boolean
  archived: boolean
  active?: boolean
  unread?: boolean
}

export interface MessagePart {
  part_id: string
  kind: 'text' | 'activity' | 'card' | 'approval'
  type?: string
  status?: string
  content?: string
  data?: Record<string, any>
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  parts?: MessagePart[]
  status?: string
  error?: string | null
  feedback?: 'like' | 'dislike' | null
  created_at: string
}

export interface ChatTemplate {
  id: string
  group: string
  name: string
  market?: string
  description: string
  prompt: string
  auto_backtest?: boolean
}

export interface StrategyCard {
  id: string
  name: string
  description: string
  market: 'stock' | 'futures'
  reference_market: 'stock' | 'etf' | 'futures'
  updated_at: string
  last_run_summary?: {
    run_id?: string
    status?: string
    total_return?: number | null
    annual_return?: number | null
    max_drawdown?: number | null
    sharpe?: number | null
    data_version?: string
  } | null
  equity_thumbnail?: { ts: string; equity: number }[] | null
}

export interface StrategyDetail {
  id: string
  name: string
  description: string
  market: 'stock' | 'futures'
  reference_market: 'stock' | 'etf' | 'futures'
  code: string
  parameters: {
    backtest?: Record<string, any>
    strategy?: Record<string, any>
  }
  revision: number
  created_at: string
  updated_at: string
}

export interface ValidationResult {
  ok: boolean
  errors: { category?: string; message: string; line?: number; col?: number }[]
  code_hash?: string
}

export interface StrategyVersion {
  id: string
  asset_id: string
  run_id: string | null
  version_number: number
  name: string
  created_at: string
}

export interface StrategyRunSummary {
  id: string
  strategy_id: string
  market: string
  status: 'queued' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled'
  cancel_requested?: boolean
  params?: Record<string, any>
  progress?: { stage?: string; percent?: number; message?: string }
  metrics?: Record<string, number | null> | null
  error?: string | null
  data_version?: string
  created_at: string
  finished_at?: string | null
}

export interface StrategyRunDetail extends StrategyRunSummary {
  code?: string
  parameters?: Record<string, any>
  equity?: { ts: string; equity: number; benchmark?: number; return_pct?: number }[]
  trades?: { ts: string; symbol: string; side: string; offset?: string; price: number; qty: number; fee: number; reason?: string }[]
  account_summary?: { init_cash: number; final_equity: number; total_fee: number; total_pnl: number }
  symbol_performance?: { symbol: string; name?: string; direction?: string; realized_pnl: number; unrealized_pnl?: number; fee: number; net_pnl: number }[]
  log?: { ts: string; level: string; message: string }[]
  data_source?: string
}

export interface FactorCard {
  id: string
  name: string
  description: string
  market: 'stock' | 'futures'
  code_type: 'formula' | 'python'
  code?: string
  updated_at: string
  last_run_summary?: {
    run_id?: string
    status?: string
    ic_mean?: number | null
    icir?: number | null
    long_short_annual?: number | null
    long_short_sharpe?: number | null
  } | null
  return_thumbnail?: { ts: string; value: number }[] | null
}

export interface FactorDetail {
  id: string
  name: string
  description: string
  market: 'stock' | 'futures'
  code_type: 'formula' | 'python'
  code: string
  parameters: Record<string, any>
  revision: number
  created_at: string
  updated_at: string
}

export interface FactorRunDetail {
  id: string
  factor_id: string
  market: string
  status: string
  progress?: { stage?: string; percent?: number; message?: string }
  params?: Record<string, any>
  factor_data?: {
    ic_mean?: number | null
    ic_std?: number | null
    icir?: number | null
    rank_ic_mean?: number | null
    significance_p?: number | null
    monotonicity?: number | null
    long_short_annual?: number | null
    long_short_sharpe?: number | null
    long_short_max_dd?: number | null
  }
  group_return?: { group: string | number; cumulative: { ts: string; value: number }[] }[]
  last_date_top_factor?: { symbol: string; name?: string; value: number }[]
  return_chart?: {
    long?: { ts: string; value: number }[]
    short?: { ts: string; value: number }[]
    long_short?: { ts: string; value: number }[]
  }
  ic_charts?: {
    series?: { ts: string; ic: number; rank_ic?: number }[]
    decay?: { lag: number; ic: number }[]
    autocorr?: { lag: number; value: number }[]
  }
  error?: string | null
  data_version?: string
  created_at: string
  finished_at?: string | null
}

export interface TuningTaskDetail {
  id: string
  strategy_id: string
  objective: string
  status: string
  baseline_run_id?: string
  best_run_id?: string
  source_code_hash?: string
  source_params?: Record<string, any>
  unused_params?: string[]
  total: number
  finished: number
  candidates: {
    run_id: string
    candidate_params: Record<string, any>
    effective_params?: Record<string, any>
    status: string
    objective_value?: number | null
    metrics?: Record<string, number | null> | null
    equity_thumbnail?: { ts: string; equity: number }[] | null
    error?: string | null
    applied_at?: string | null
    is_baseline?: boolean
  }[]
  created_at?: string
}

export interface SimulationAccount {
  id: string
  name: string
  market: 'stock' | 'futures'
  strategy_id: string
  version_id: string
  strategy_name?: string
  version_number?: number
  init_cash?: number
  status: string
  trading_status?: string
  error_message?: string | null
  updated_at?: string
  created_at?: string
}

export interface MarketInstrument {
  symbol: string
  name: string
  market: string
  asset_type?: string
  dominant_id?: string
  contract_multiplier?: number
  last?: number
  change_pct?: number
}

export interface KlineBar {
  ts: string
  o: number
  h: number
  l: number
  c: number
  v: number
  a?: number
}

export interface QuantSkill {
  id: string
  name: string
  description: string
  category: string
  inputs?: { key: string; label: string; type: string; options?: string[] }[]
}

export interface NotificationItem {
  id: string
  title: string
  content: string
  type: string
  status: string // unread | read
  createdAt: string
}

export interface WalletInfo {
  computingPower: number
  freeBalance?: number
  rechargeBalance?: number
  giftBalance?: number
  subscriptionBalance?: number
  debt?: number
  updated_at?: string
}

export interface ModelInfo {
  id: string
  name: string
  provider?: string
  reasoning_efforts: ('low' | 'medium' | 'high')[]
  cost_per_call?: number
  access_level?: 'public' | 'restricted'
  is_default?: boolean
  description?: string
}

export interface AdminModelInfo extends ModelInfo {
  base_url: string
  has_custom_api_key: boolean
  api_key_masked: string
  enabled: boolean
  sort_order: number
  created_at: string
  updated_at: string
}

export interface IamMenu {
  key: string
  label: string
  path: string
}

export interface IamRole {
  name: string
  display_name: string
  description: string
  menus: string[]
  is_system: boolean
  user_count: number
  created_at: string
  updated_at: string
}

export interface IamAuditLog {
  id: number
  actor_id: string
  actor_name: string
  action: string
  target_id: string
  detail: string
  created_at: string
}
