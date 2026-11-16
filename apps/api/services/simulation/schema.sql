CREATE TABLE IF NOT EXISTS simulation_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  strategy_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  market TEXT NOT NULL,
  name TEXT NOT NULL,
  init_cash REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'stopped',
  sim_clock TEXT,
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
