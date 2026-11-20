/*
 * 后端契约类型 —— 对齐 docs/version2-api-contract.md。
 * 统一信封 {code,message,data,request_id,timestamp}；分页 {items,total,has_more,next_offset}。
 */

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

// ---------- 会话域 ----------

export interface Conversation {
  id: string
  title: string
  last_message_at: string | null
  pinned: boolean
  archived: boolean
  active: boolean
  unread: number
}

export type PartKind = 'text' | 'activity' | 'card' | 'approval'
export type PartStatus = 'streaming' | 'running' | 'pending' | 'done' | 'approved' | 'rejected' | 'failed'

export interface Part {
  part_id: string
  kind: PartKind
  type: string
  status: PartStatus
  content: string
  data: Record<string, unknown> | null
  seq_start: number
  seq_end: number
}

export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  parts: Part[]
  status: string | null
  error: string | null
  feedback: 'like' | 'dislike' | null
  created_at: string
}

export interface ActiveRun {
  run_id: string
  status: string
}

export interface ConversationMessages {
  conversation_id: string
  messages: Message[]
  active_runs: ActiveRun[]
  has_more: boolean
}

export interface ChatRunResponse {
  conversation_id: string
  input_message_id: string
  output_message_id: string
  run_id: string
  events_url: string
  status: string
}

// ---------- SSE 事件（GET /chat/runs/{id}/events） ----------

export interface SSEEventBase {
  run_id: string
  seq: number
  ts: string
}

export interface RunStartedEvent extends SSEEventBase {
  type: 'run_started'
  conversation_id: string
  input: string
}

export interface PartCreatedEvent extends SSEEventBase {
  type: 'part_created'
  message_id: string
  part: Part
}

export interface PartAppendedEvent extends SSEEventBase {
  type: 'part_appended'
  message_id: string
  part_id: string
  delta: string
}

export interface PartUpdatedEvent extends SSEEventBase {
  type: 'part_updated'
  message_id: string
  part_id: string
  patch: { status?: PartStatus; content?: string | null; data?: Record<string, unknown> | null }
}

export interface ToolCallEvent extends SSEEventBase {
  type: 'tool_call'
  tool: string
  args: Record<string, unknown>
  result_summary: string
  part_id: string
}

export interface ApprovalRequiredEvent extends SSEEventBase {
  type: 'approval_required'
  approval_id: string
  action: string
  target: string
  summary: string
}

export interface ApprovalFinishedEvent extends SSEEventBase {
  type: 'approval_finished'
  approval_id: string
  decision: 'approve' | 'reject'
}

export interface RunFinishedEvent extends SSEEventBase {
  type: 'run_finished'
  status: 'succeeded' | 'failed' | 'cancelled'
  error?: string | null
}

export type RunEvent =
  | RunStartedEvent
  | PartCreatedEvent
  | PartAppendedEvent
  | PartUpdatedEvent
  | ToolCallEvent
  | ApprovalRequiredEvent
  | ApprovalFinishedEvent
  | RunFinishedEvent
  | (SSEEventBase & { type: string })

// ---------- 模板 / 模型 / 技能 ----------

export interface ChatTemplate {
  id: string
  group: string
  name: string
  market?: string | null
  description: string
  prompt: string
  auto_backtest?: boolean
}

export interface ModelInfo {
  id: string
  name: string
  reasoning_efforts: string[]
}

export interface SkillInput {
  key: string
  label: string
  type: string
  options?: string[]
}

export interface QuantSkill {
  id: string
  name: string
  description: string
  category: string
  inputs: SkillInput[]
}

// ---------- 钱包 / 通知 ----------

export interface Wallet {
  computingPower: number
  freeBalance: number
  rechargeBalance: number
  giftBalance: number
  subscriptionBalance: number
  debt: number
  updated_at: string
}

export interface UnreadSummary {
  unreadCount: number
}

// ---------- 用户 ----------

export interface AuthUser {
  id: string
  username: string
}

export interface AuthResponse {
  token: string
  user: AuthUser
}

// ---------- 消息里的 card part 载荷（data 字段的实际形状） ----------

export interface CardStrategyData {
  asset_type: 'strategy'
  id: string
  name: string
  market: string
  reference_market?: string
  entry: string
  code_hash?: string
}

export interface CardFactorData {
  asset_type: 'factor'
  id: string
  name: string
  market: string
  entry: string
}

export interface CardRunResultData {
  run_type: 'backtest' | 'factor_analysis'
  run_id: string
  strategy_id?: string
  factor_id?: string
  status?: string
  metrics?: Record<string, number | null> | null
  factor_data?: Record<string, unknown> | null
  entry?: string
}

export interface CardSkillRunData {
  skill_id: string
  skill_run?: Record<string, unknown> | null
  summary?: string
}

export interface ApprovalPartData {
  approval_id: string
  run_id: string
  action: string
  target: string
  summary: string
  result?: string
}

export interface ActivityPartData {
  tool: string
  args: Record<string, unknown>
  result_summary?: string
}

// ==================== 行情（C 队友：Market 页） ====================

export interface MarketInstrument {
  symbol: string
  name: string
  trading_code: string
  exchange?: string
  market: string
  asset_type?: string
}

export interface InstrumentsPage {
  items: MarketInstrument[] | null
  total: number
  has_more: boolean
  next_offset: number | null
}

export interface MarketSnapshot {
  symbol: string
  name: string
  market: string
  last: number | null
  change: number | null
  change_pct: number | null
  open: number | null
  high: number | null
  low: number | null
  prev_close: number | null
  volume: number | null
  amount: number | null
  ts: string | null
  market_status?: string
  settlement?: number | null
  open_interest?: number | null
  data_source?: string
  data_version?: string
}

export interface MarketBar {
  ts: string
  o: number | null
  h: number | null
  l: number | null
  c: number | null
  v: number | null
  a?: number | null
}

export interface IntradayResponse {
  symbol: string
  trading_day: string | null
  prev_close: number | null
  bars: MarketBar[] | null
  data_source?: string
  data_version?: string
}

export type KlinePeriod = '1m' | '5m' | '15m' | '60m' | '1d' | '1w' | '1M'

export interface KlinesResponse {
  symbol: string
  period: string
  bars: MarketBar[] | null
  has_more: boolean
  next_before: string | null
  data_source?: string
  data_version?: string
}

export interface CloseQuote {
  symbol: string
  bids: [number, number][] | null
  asks: [number, number][] | null
  ts?: string | null
}

export interface MarketContextGroup {
  topic: string
  items: { label: string; value: string }[] | null
}

export interface MarketContextResponse {
  ts: string | null
  partial?: boolean
  groups: MarketContextGroup[] | null
}

// ==================== 仿真盘（C 队友：Simulation 页） ====================

export interface StrategyVersionRef {
  id: string
  version_number: number
  name: string
  updated_at: string
}

export interface VersionedStrategy {
  id: string
  name: string
  market: string
  reference_market?: string
  updated_at: string
  versions: StrategyVersionRef[] | null
}

export interface VersionedStrategiesPage {
  items: VersionedStrategy[] | null
  total: number
  has_more: boolean
  next_offset: number | null
}

export interface SimAccountSummary {
  id: string
  name: string
  market: string
  strategy_name: string
  version_number: number
  status: string
  updated_at: string
}

export interface SimAccountsPage {
  items: SimAccountSummary[] | null
  total: number
  has_more: boolean
  next_offset: number | null
}

export type TradingStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' | 'unknown'

export interface SimAccountDetail {
  id: string
  strategy_id: string
  version_id: string
  run_id: string | null
  market: string
  name: string
  init_cash: number
  strategy_name: string
  version_number: number
  created_at: string
  sim_clock?: string | null
  trading_status?: TradingStatus | string
  error_message?: string | null
}

export interface StockFunds {
  availableFunds: number | null
  frozenCapital: number | null
  marketValue: number | null
  totalProfit: number | null
  totalCommission: number | null
  netValue: number | null
  t1SellableMarketValue: number | null
}

export interface FuturesFunds {
  availableFunds: number | null
  margin: number | null
  marginRatio: number | null
  contractLeverage: number | null
  longMarketValue: number | null
  shortMarketValue: number | null
  netExposureRatio: number | null
  holdingPnl: number | null
}

export interface SimPosition {
  symbol: string
  volume: number | null
  sellable: number | null
  tdPosition: number | null
  ydPosition: number | null
  frozenPosition: number | null
  costPrice: number | null
  lastPrice: number | null
  marketValue: number | null
  floatPnl: number | null
  direction?: string | null
  margin?: number | null
  holdPnl?: number | null
}

export interface SimOrder {
  seq?: number
  ts: string
  symbol: string
  side: string
  offset?: string | null
  price: number | null
  qty: number | null
  filled_qty?: number | null
  avg_price?: number | null
  status: string
  type?: string | null
  reason?: string | null
}

export interface SimTrade {
  ts: string
  symbol: string
  side: string
  offset?: string | null
  price: number | null
  qty: number | null
  amount?: number | null
  fee: number | null
  reason?: string | null
  order_seq?: number | null
}

export interface SimLogItem {
  ts: string
  level: string
  message: string
}

export interface SimCurveBar {
  ts: string
  equity: number | null
  pnl: number | null
}

export interface PerfCurvePoint {
  ts: string
  equity: number | null
  return_pct?: number | null
}

export interface DrawdownPoint {
  ts: string
  drawdown: number | null
}

export interface PerfMonthlyReturn {
  month: string
  return: number | null
}

export interface PerfSymbolAttribution {
  symbol: string
  contribution: number | null
  fee: number | null
}

export interface PerfDailyRow {
  date: string
  open_equity: number | null
  close_equity: number | null
  return: number | null
}

export interface PerformanceResponse {
  range: string
  equity_curve: PerfCurvePoint[] | null
  /** 兼容两种形状：{series:[{ts,drawdown}]} 或直接数组 */
  drawdown?: { series?: DrawdownPoint[] | null } | DrawdownPoint[] | null
  risk_adjusted?: Record<string, number | string | null> | null
  trade_quality?: Record<string, number | string | null> | null
  execution_quality?: Record<string, number | string | null> | null
  monthly_returns?: PerfMonthlyReturn[] | null
  symbol_attribution?: PerfSymbolAttribution[] | null
  daily_performance?: PerfDailyRow[] | null
  insufficient_reason?: string | null
}

// ---------- 研究资产域（task-13 fe-research 追加：策略/因子/运行/版本/调优/历史） ----------

export interface EquityPoint {
  ts: string
  equity: number
  benchmark?: number | null
  return_pct?: number | null
}

export interface TradeRecord {
  ts: string
  symbol: string
  side: 'buy' | 'sell'
  offset?: string | null
  price: number
  qty: number
  fee?: number | null
  reason?: string | null
}

export interface LogRecord {
  ts?: string | null
  level?: string | null
  message: string
}

export interface BacktestParams {
  period_start?: string
  period_end?: string
  init_balance?: number
  frequency?: string
  commission_rate?: number
  slippage?: number
  margin_rate?: number
  standard_symbol?: string
  [key: string]: unknown
}

export interface FactorAnalysisParams {
  period_start?: string
  period_end?: string
  adjustment_cycle?: number
  group_number?: number
  factor_direction?: number
  stock_pool?: string
  market_type?: string | null
  [key: string]: unknown
}

export interface RunMetrics {
  total_return?: number | null
  annual_return?: number | null
  max_drawdown?: number | null
  sharpe?: number | null
  sortino?: number | null
  calmar?: number | null
  trade_count?: number | null
  benchmark_return?: number | null
  win_rate?: number | null
  [key: string]: number | null | undefined
}

export interface RunProgress {
  stage?: string | null
  percent?: number | null
  message?: string | null
}

export interface SymbolPerformance {
  symbol: string
  direction?: string | null
  realized_pnl?: number | null
  unrealized_pnl?: number | null
  fee?: number | null
  net_pnl?: number | null
  buy_qty?: number | null
  sell_qty?: number | null
}

export interface AccountSummary {
  init_cash?: number | null
  final_equity?: number | null
  total_fee?: number | null
  total_pnl?: number | null
}

/** 运行摘要（/strategy/runs/{id}、run-history 列表项） */
export interface RunSnapshot {
  id: string
  strategy_id?: string | null
  factor_id?: string | null
  run_type: string
  market: string
  status: string
  cancel_requested?: boolean
  params: {
    market?: string
    reference_market?: string
    engine?: string
    backtest?: BacktestParams
    strategy?: Record<string, unknown>
    analysis?: FactorAnalysisParams
    code_type?: string
    __code?: string
  } & Record<string, unknown>
  progress?: RunProgress | null
  metrics?: RunMetrics | null
  performance_preview?: RunMetrics | null
  error?: string | null
  created_at: string
  started_at?: string | null
  finished_at?: string | null
  data_version?: string | null
  data_source?: string | null
  code?: string | null
  log?: LogRecord[]
}

export interface BacktestRunDetail extends RunSnapshot {
  parameters?: { backtest?: BacktestParams; strategy?: Record<string, unknown> } | null
  equity?: EquityPoint[]
  trades?: TradeRecord[]
  account_summary?: AccountSummary | null
  symbol_performance?: SymbolPerformance[] | null
  log?: LogRecord[]
}

export interface SeriesPoint {
  ts: string
  value: number
}

export interface FactorGroupReturn {
  group: number
  label?: string | null
  cumulative: SeriesPoint[]
}

export interface FactorData {
  ic_mean?: number | null
  ic_std?: number | null
  icir?: number | null
  rank_ic_mean?: number | null
  significance_p?: number | null
  monotonicity?: number | null
  long_short_annual?: number | null
  long_short_sharpe?: number | null
  long_short_max_dd?: number | null
  display?: Record<string, string> | null
}

export interface FactorRunDetail extends RunSnapshot {
  code_type?: string
  parameters?: FactorAnalysisParams | null
  factor_data?: FactorData | null
  group_return?: FactorGroupReturn[]
  last_date_top_factor?: Array<{ symbol: string; name?: string | null; value: number }> | null
  return_chart?: { long?: SeriesPoint[]; short?: SeriesPoint[]; long_short?: SeriesPoint[] } | null
  ic_charts?: {
    series?: Array<{ ts: string; ic: number | null; rank_ic: number | null }> | null
    distribution?: { ic_bins: number[]; ic_counts: number[] } | null
    decay?: Array<{ lag: number; ic: number | null }> | null
    autocorr?: Array<{ lag: number; value: number | null }> | null
  } | null
  sample?: { rebalance_count?: number; symbols?: number; period_start?: string; period_end?: string } | null
  log?: LogRecord[]
}

export interface LastRunSummary {
  run_id: string
  status: string
  finished_at?: string | null
  total_return?: number | null
  sharpe?: number | null
  max_drawdown?: number | null
  trade_count?: number | null
  annual_return?: number | null
  ic_mean?: number | null
  icir?: number | null
  rank_ic_mean?: number | null
  monotonicity?: number | null
  long_short_annual?: number | null
  data_version?: string | null
}

export interface StrategyCard {
  id: string
  name: string
  description: string
  market: string
  reference_market: string
  updated_at: string
  last_run_summary: LastRunSummary | null
  equity_thumbnail?: Array<{ ts: string; equity: number }> | null
}

export interface StrategyAsset {
  id: string
  name: string
  description: string
  market: string
  reference_market: string
  code: string
  parameters: { backtest?: BacktestParams; strategy?: Record<string, unknown> }
  revision: number
  created_at: string
  updated_at: string
}

export interface FactorCard {
  id: string
  name: string
  description: string
  market: string
  code_type: string
  updated_at: string
  last_analysis_summary: LastRunSummary | null
  return_thumbnail?: Array<{ ts: string; equity: number }> | null
}

export interface FactorAsset {
  id: string
  name: string
  description: string
  market: string
  code_type: string
  code: string
  parameters: FactorAnalysisParams
  revision: number
  created_at: string
  updated_at: string
}

export interface AssetVersion {
  id: string
  asset_id: string
  run_id?: string | null
  version_number: number
  name: string
  created_at: string
}

export interface CodeValidateError {
  category?: string | null
  message: string
  line?: number | null
  col?: number | null
}

export interface CodeValidateResult {
  ok: boolean
  errors: CodeValidateError[]
  code_hash?: string | null
}

export interface TuningTaskListItem {
  id: string
  strategy_id: string
  objective: string
  status: string
  baseline_run_id?: string | null
  best_run_id?: string | null
  finished: number
  created_at: string
  finished_at?: string | null
}

export interface TuningCandidate {
  run_id: string
  candidate_params: Record<string, unknown>
  effective_params?: Record<string, unknown> | null
  status: string
  objective_value?: number | null
  metrics?: RunMetrics | null
  equity_thumbnail?: Array<{ ts: string; equity: number }> | null
  error?: string | null
  applied_at?: string | null
}

export interface TuningTaskDetail {
  id: string
  strategy_id: string
  objective: string
  status: string
  baseline_run_id?: string | null
  best_run_id?: string | null
  source_code_hash?: string | null
  source_params?: Record<string, unknown> | null
  param_space?: Record<string, unknown[]> | null
  unused_params?: string[] | null
  total: number
  finished: number
  candidates: TuningCandidate[]
  created_at: string
  finished_at?: string | null
}

export interface TuningPageItem {
  strategy_id: string
  name: string
  market: string
  last_run_at: string | null
  run_count: number
}

export interface RunHistoryAsset {
  id: string
  name: string
  market: string
  updated_at: string
}

export interface KlineBar {
  ts: string
  o: number
  h: number
  l: number
  c: number
  v: number
  a?: number | null
}

export interface KlineResponse {
  symbol: string
  period: string
  bars: KlineBar[]
  has_more?: boolean
  next_before?: string | null
  data_source?: string | null
  data_version?: string | null
}
