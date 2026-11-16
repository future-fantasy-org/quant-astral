CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_message_at TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  parts TEXT NOT NULL DEFAULT '[]',
  feedback TEXT,
  status TEXT NOT NULL DEFAULT 'done',
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  input TEXT NOT NULL,
  model TEXT,
  reasoning_effort TEXT,
  approval_mode TEXT NOT NULL DEFAULT 'ask',
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  provider TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decision_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS strategies (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  market TEXT NOT NULL,
  reference_market TEXT NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  parameters TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS factors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  market TEXT NOT NULL,
  code_type TEXT NOT NULL DEFAULT 'formula',
  code TEXT NOT NULL DEFAULT '',
  parameters TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS asset_versions (
  id TEXT PRIMARY KEY,
  asset_type TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  run_id TEXT,
  version_number INTEGER NOT NULL,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  parameters TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE(asset_type, asset_id, version_number)
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  run_type TEXT NOT NULL,           -- backtest | factor_analysis | tuning_candidate
  asset_type TEXT NOT NULL,         -- strategy | factor
  asset_id TEXT NOT NULL,
  conversation_id TEXT,
  tuning_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  params TEXT NOT NULL DEFAULT '{}',
  code TEXT NOT NULL DEFAULT '',
  code_type TEXT,
  metrics TEXT,
  result TEXT,
  progress TEXT NOT NULL DEFAULT '{"stage":"queued","percent":0}',
  event_seq INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  data_version TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS tuning_tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  strategy_id TEXT NOT NULL,
  objective TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  param_space TEXT NOT NULL,
  source_code_hash TEXT NOT NULL,
  source_params TEXT NOT NULL,
  baseline_run_id TEXT,
  best_run_id TEXT,
  unused_params TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS simulation_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  strategy_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  market TEXT NOT NULL,
  name TEXT NOT NULL,
  init_cash REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'stopped',
  sim_clock TEXT,                   -- current simulated bar time
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sim_state (
  account_id TEXT PRIMARY KEY REFERENCES simulation_accounts(id) ON DELETE CASCADE,
  cash REAL NOT NULL DEFAULT 0,
  positions TEXT NOT NULL DEFAULT '{}',
  equity_curve TEXT NOT NULL DEFAULT '[]',
  orders TEXT NOT NULL DEFAULT '[]',
  trades TEXT NOT NULL DEFAULT '[]',
  logs TEXT NOT NULL DEFAULT '[]',
  daily TEXT NOT NULL DEFAULT '[]',
  order_seq INTEGER NOT NULL DEFAULT 0,
  version_code TEXT NOT NULL DEFAULT '',
  strategy_params TEXT NOT NULL DEFAULT '{}',
  bar_index INTEGER NOT NULL DEFAULT 0,
  pending_orders TEXT NOT NULL DEFAULT '[]',
  daily_snap TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  script TEXT NOT NULL,
  inputs TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS skill_runs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  conversation_id TEXT,
  chat_run_id TEXT,
  task_id TEXT NOT NULL,
  sandbox_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  exit_code INTEGER,
  validation_status TEXT NOT NULL DEFAULT 'unknown',
  command TEXT,
  stdout TEXT NOT NULL DEFAULT '',
  stderr TEXT NOT NULL DEFAULT '',
  artifacts TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'task',
  status TEXT NOT NULL DEFAULT 'unread',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wallets (
  user_id TEXT PRIMARY KEY,
  computing_power REAL NOT NULL DEFAULT 10000,
  free_balance REAL NOT NULL DEFAULT 1000,
  recharge_balance REAL NOT NULL DEFAULT 0,
  gift_balance REAL NOT NULL DEFAULT 500,
  subscription_balance REAL NOT NULL DEFAULT 500,
  debt REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  run_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(key, user_id)
);
CREATE TABLE IF NOT EXISTS conversation_artifacts (
  conversation_id TEXT NOT NULL,
  asset_type TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(conversation_id, asset_type, asset_id)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_asset ON runs(asset_type, asset_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, created_at);
