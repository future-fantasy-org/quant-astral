/** API 类型定义 —— 按 docs/version2-api-contract.md 全量对齐 */

export type Market = 'stock' | 'futures'
export type ReferenceMarket = 'stock' | 'etf' | 'futures'
export type RunStatus =
  | 'queued' | 'running' | 'waiting_approval' | 'cancelling'
  | 'succeeded' | 'failed' | 'cancelled'
export type SimStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed'
export type TradingStatus = SimStatus | 'unknown'

export interface Envelope<T> {
  code: number
  message: string
  data: T
  request_id?: string
  timestamp?: number
}

export interface Page<T> {
  items: T[]
  total: number
  has_more: boolean
  next_offset: number | null
}

export interface User { id: string; username: string }
export interface AuthResult { token: string; user: User }

/* ---------- 会话与消息 ---------- */

export interface Conversation {
  id: string
  title: string
  last_message_at: string
  pinned: boolean
  archived: boolean
  active: boolean
  unread: number
}

export interface ActivityStep {
  ts?: string
  label: string
  status?: string
}

export interface Part {
  part_id: string
  kind: 'text' | 'activity' | 'card' | 'approval' | 'tool_call'
  type?: string
  status?: string
  content?: string
  data?: Record<string, unknown>
  seq_start?: number
  seq_end?: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  parts: Part[]
  status?: string
  error?: string | null
  feedback?: 'like' | 'dislike' | null
  created_at: string
}

export interface ActiveRunRef { run_id: string; status: RunStatus }

export interface ConversationMessages {
  conversation_id: string
  messages: ChatMessage[]
  active_runs: ActiveRunRef[]
  has_more: boolean
}

export interface ChatTemplate {
  id: string
  group: string
  name: string
  market?: Market | null
  description: string
  prompt: string
  auto_backtest?: boolean
}

export interface ChatModels {
  models: string[]
  reasoning_efforts: string[]
  approval_modes: string[]
}

export interface ChatRunCreated {
  conversation_id: string
  input_message_id: string
  output_message_id: string
  run_id: string
  events_url: string
  status: RunStatus
}

/* ---------- SSE 事件 ---------- */

export interface SSEEvent {
  id?: string
  event: string
  data: any
}

export interface RunEventPayload {
  run_id: string
  seq: number
  type: string
  ts?: string
  [key: string]: unknown
}

export interface ApprovalInfo {
  approval_id: string
  action: string
  target: string
  summary: string
}

/* ---------- 策略 ---------- */

export interface EquityPoint { ts: string; equity: number; benchmark?: number; return_pct?: number }

export interface StrategyMetrics {
  total_return: number | null
  annual_return: number | null
  max_drawdown: number | null
  sharpe: number | null
  sortino: number | null
  calmar: number | null
  trade_count: number | null
  benchmark_return: number | null
  win_rate: number | null
}

export interface BacktestParams {
  period_start: string
  period_end: string
  init_cash: number
  benchmark?: string
  frequency?: string
  slippage?: number
  fee_rate_multiplier?: number
  margin_multiplier?: number
  [key: string]: unknown
}

export interface StrategyCard {
  id: string
  name: string
  description: string
  market: Market
  reference_market: ReferenceMarket
  updated_at: string
  last_run_summary: {
    status: RunStatus
    metrics?: StrategyMetrics | null
    created_at?: string
    period?: [string, string]
  } | null
  equity_thumbnail: EquityPoint[] | null
}

export interface StrategyDetail {
  id: string
  name: string
  description: string
  market: Market
  reference_market: ReferenceMarket
  code: string
  parameters: {
    backtest: Partial<BacktestParams>
    strategy: Record<string, unknown>
  }
  revision: number
  created_at: string
  updated_at: string
}

export interface ValidationError {
  category: string
  message: string
  line?: number
  col?: number
}

export interface ValidateResult {
  ok: boolean
  errors: ValidationError[]
  code_hash: string
}

export interface RunProgress { stage: string; percent: number; message?: string }

export interface StrategyRunSummary {
  id: string
  strategy_id: string
  market: Market
  status: RunStatus
  event_seq: number
  cancel_requested: boolean
  params: BacktestParams
  progress: RunProgress | null
  metrics: StrategyMetrics | null
  performance_preview: EquityPoint[] | null
  error: string | null
  created_at: string
  finished_at: string | null
}

export interface Trade {
  ts: string
  symbol: string
  side: 'buy' | 'sell'
  offset: 'open' | 'close'
  price: number
  qty: number
  fee: number
  reason: string
}

export interface SymbolPerformance {
  symbol: string
  direction: string
  realized_pnl: number
  unrealized_pnl: number
  fee: number
  net_pnl: number
}

export interface LogLine { ts: string; level: string; message: string }

export interface StrategyRunDetail extends StrategyRunSummary {
  code: string
  parameters: Record<string, unknown>
  equity: EquityPoint[]
  trades: Trade[]
  account_summary: { init_cash: number; final_equity: number; total_fee: number; total_pnl: number }
  symbol_performance: SymbolPerformance[]
  log: LogLine[]
  data_version: string
}

export interface VersionSummary {
  id: string
  asset_id: string
  run_id: string | null
  version_number: number
  name: string
  created_at: string
}

/* ---------- 因子 ---------- */

export interface FactorCard {
  id: string
  name: string
  description: string
  market: Market
  code_type: 'formula' | 'python'
  updated_at: string
  last_run_summary: {
    status: RunStatus
    metrics?: Record<string, number | null>
    created_at?: string
  } | null
  equity_thumbnail: EquityPoint[] | null
}

export interface FactorAnalysisParams {
  period_start: string
  period_end: string
  adjustment_cycle: number
  group_number: number
  factor_direction: 1 | -1
  stock_pool: string
  market_type?: string | null
}

export interface FactorDetail {
  id: string
  name: string
  description: string
  market: Market
  code_type: 'formula' | 'python'
  code: string
  parameters: { analysis: Partial<FactorAnalysisParams> }
  revision: number
  created_at: string
  updated_at: string
}

export interface FactorRunSummary {
  id: string
  factor_id: string
  market: Market
  status: RunStatus
  cancel_requested: boolean
  params: FactorAnalysisParams
  progress: RunProgress | null
  metrics: Record<string, number | null> | null
  error: string | null
  created_at: string
  finished_at: string | null
}

export interface FactorData {
  ic_mean: number | null
  ic_std: number | null
  icir: number | null
  rank_ic_mean: number | null
  significance_p: number | null
  monotonicity: number | null
  long_short_annual: number | null
  long_short_sharpe: number | null
  long_short_max_dd: number | null
  display?: Record<string, string>
  group_return: { group: number; cumulative: { ts: string; value: number }[] }[]
  last_date_top_factor: { symbol: string; name: string; value: number }[]
  return_chart: { long: { ts: string; value: number }[]; short: { ts: string; value: number }[]; long_short: { ts: string; value: number }[] }
  ic_charts: {
    series: { ts: string; ic: number | null; rank_ic: number | null }[]
    distribution: { ic_bins: number[]; ic_counts: number[] }
    decay: { lag: number; ic: number | null }[]
    autocorr: { lag: number; value: number | null }[]
  }
}

export interface FactorRunDetail extends FactorRunSummary {
  code: string
  parameters: Record<string, unknown>
  factor_data: FactorData | null
  data_version: string
}

/* ---------- 调优 ---------- */

export interface TuningStrategyCard {
  strategy_id: string
  name: string
  market: Market
  last_run_at: string | null
  run_count: number
}

export interface TuningCandidate {
  run_id: string
  candidate_params: Record<string, number | string>
  effective_params: Record<string, number | string>
  status: RunStatus
  objective_value: number | null
  metrics: StrategyMetrics | null
  equity_thumbnail: EquityPoint[] | null
  error: string | null
  applied_at: string | null
}

export interface TuningTask {
  id: string
  strategy_id: string
  strategy_name?: string
  objective: 'sharpe' | 'total_return' | 'calmar'
  status: RunStatus
  baseline_run_id: string | null
  best_run_id: string | null
  source_code_hash: string
  source_params: Record<string, unknown>
  total: number
  finished: number
  unused_params: string[]
  candidates: TuningCandidate[]
}

export interface TuningList {
  id: string
  objective: string
  status: RunStatus
  total: number
  finished: number
  created_at: string
}

/* ---------- 运行历史 ---------- */

export interface HistoryAsset { id: string; name: string; market: Market; updated_at?: string }

/* ---------- 仿真盘 ---------- */

export interface VersionedStrategy {
  id: string
  name: string
  market: Market
  versions: { id: string; version_number: number; name: string; updated_at: string }[]
}

export interface SimulationAccount {
  id: string
  name: string
  market: Market
  strategy_name: string
  version_number: number
  status: SimStatus
  updated_at: string
}

export interface SimulationAccountDetail {
  id: string
  strategy_id: string
  version_id: string
  run_id: string | null
  market: Market
  name: string
  init_cash: number
  strategy_name: string
  version_number: number
  created_at: string
  trading_status: TradingStatus
  error_message?: string
}

export interface StockFunds {
  availableFunds: number
  frozenCapital: number
  marketValue: number
  totalProfit: number
  totalCommission: number
  netValue: number
  t1SellableMarketValue: number
}

export interface FuturesFunds {
  availableFunds: number
  margin: number
  marginRatio: number
  contractLeverage: number
  longMarketValue: number
  shortMarketValue: number
  netExposureRatio: number
  holdingPnl: number
}

export interface SimPosition {
  symbol: string
  volume: number
  sellable: number
  tdPosition: number
  ydPosition: number
  frozenPosition: number
  costPrice: number
  lastPrice: number
  marketValue: number
  floatPnl: number
  direction?: 'long' | 'short'
  margin?: number
  holdPnl?: number
}

export interface SimOrder {
  id: string
  symbol: string
  side: string
  offset?: string
  price: number
  ordered_qty: number
  filled_qty: number
  status: string
  ts: string
}

export interface SimTrade {
  id: string
  order_id: string
  symbol: string
  side: string
  offset?: string
  price: number
  qty: number
  amount: number
  fee: number
  ts: string
  close_pnl?: number
}

export interface MinuteBar { ts: string; equity: number; pnl: number }

export interface SimPerformance {
  equity_curve: { ts: string; value: number }[]
  drawdown: { ts: string; value: number }[]
  risk_adjusted: Record<string, number | null>
  trade_quality: Record<string, number | null>
  execution_quality: Record<string, number | null>
  monthly_returns: { year: number; month: number; value: number | null }[]
  symbol_attribution: { symbol: string; pnl: number }[]
  daily_performance: { date: string; [k: string]: unknown }[]
  insufficient_reason?: string
}

/* ---------- 行情 ---------- */

export interface MarketInstrument {
  symbol: string
  name: string
  market: Market
  asset_type?: 'stock' | 'etf' | 'futures'
  dominant_id?: string
  contract_multiplier?: number
  trading_hours?: string
}

export interface MarketSnapshot {
  symbol: string
  name: string
  last: number
  change: number
  change_pct: number
  open: number
  high: number
  low: number
  prev_close: number
  volume: number
  amount: number
  ts: string
  market_status: string
  settlement?: number
  open_interest?: number
}

export interface IntradayBar { ts: string; o: number; h: number; l: number; c: number; v: number; a: number }
export interface KlineBar { ts: string; o: number; h: number; l: number; c: number; v: number; a: number }

export interface KlinesResult {
  bars: KlineBar[]
  has_more: boolean
  next_before: string | null
}

export interface CloseQuote {
  bids: [number, number][]
  asks: [number, number][]
  ts: string
}

export interface MarketContext {
  ts: string
  partial: boolean
  groups: { topic: 'risk' | 'events' | 'flows' | 'positions'; items: { label: string; value: string }[] }[]
}

/* ---------- QuantSkill ---------- */

export interface QuantSkill {
  id: string
  name: string
  description: string
  category: string
  inputs: { key: string; label: string; type: string; options?: string[] }[]
}

export interface SkillRunArtifact {
  path: string
  size_bytes: number
  media_type: string
  kind: 'generated' | 'source'
  download_url: string
}

export interface SkillRun {
  id: string
  run_id: string
  skill_id: string
  conversation_id: string | null
  chat_run_id: string | null
  task_id: string | null
  sandbox_id: string | null
  status: RunStatus
  exit_code: number | null
  validation_status: 'passed' | 'failed' | 'unknown'
  command: string
  stdout: string
  stderr: string
  artifacts: SkillRunArtifact[]
}

/* ---------- 通知 / 钱包 ---------- */

export interface NotificationItem {
  id: string
  title: string
  content: string
  type: string
  status: string
  createdAt: string
}

export interface Wallet {
  computingPower: number
  freeBalance: number
  rechargeBalance: number
  giftBalance: number
  subscriptionBalance: number
  debt: number
  updated_at?: string
}
