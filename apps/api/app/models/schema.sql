-- quant-astral version2 数据库结构（SQLite）
-- 全部业务表按 user_id 隔离

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallets (
    user_id TEXT PRIMARY KEY,
    computing_power INTEGER NOT NULL DEFAULT 10000,
    free_balance REAL NOT NULL DEFAULT 0,
    recharge_balance REAL NOT NULL DEFAULT 0,
    gift_balance REAL NOT NULL DEFAULT 0,
    subscription_balance REAL NOT NULL DEFAULT 0,
    debt REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    result_type TEXT NOT NULL,
    result_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS strategies (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    market TEXT NOT NULL,              -- stock | futures
    reference_market TEXT NOT NULL,    -- stock | etf | futures
    code TEXT NOT NULL DEFAULT '',
    parameters TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS factors (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    market TEXT NOT NULL,
    code_type TEXT NOT NULL DEFAULT 'formula',  -- formula | python
    code TEXT NOT NULL DEFAULT '',
    parameters TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_versions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    asset_type TEXT NOT NULL,          -- strategy | factor
    asset_id TEXT NOT NULL,
    version_number INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    code TEXT NOT NULL,
    parameters TEXT NOT NULL,
    code_type TEXT,
    run_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (asset_type, asset_id, version_number)
);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,                -- backtest | factor_analysis | tuning_candidate | tuning_baseline | chat
    asset_type TEXT,                   -- strategy | factor
    asset_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    event_seq INTEGER NOT NULL DEFAULT 0,
    params TEXT NOT NULL DEFAULT '{}',
    code TEXT NOT NULL DEFAULT '',
    code_type TEXT,
    metrics TEXT,
    result TEXT,
    progress_stage TEXT NOT NULL DEFAULT 'queued',
    progress_percent INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS run_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (run_id, seq)
);

CREATE TABLE IF NOT EXISTS tuning_tasks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    objective TEXT NOT NULL,
    param_space TEXT NOT NULL,
    source_code_hash TEXT NOT NULL,
    source_params TEXT NOT NULL,
    source_code TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    baseline_run_id TEXT,
    best_run_id TEXT,
    unused_params TEXT NOT NULL DEFAULT '[]',
    total INTEGER NOT NULL,
    finished INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS tuning_candidates (
    tuning_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    is_baseline INTEGER NOT NULL DEFAULT 0,
    candidate_params TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    objective_value REAL,
    metrics TEXT,
    equity_thumbnail TEXT,
    error TEXT,
    applied_at TEXT,
    PRIMARY KEY (tuning_id, run_id)
);

CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '新会话',
    pinned INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_message_at TEXT
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    feedback TEXT,
    status TEXT NOT NULL DEFAULT 'done',
    error TEXT,
    run_id TEXT,
    created_at TEXT NOT NULL,
    seq INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS message_parts (
    part_id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    kind TEXT NOT NULL,          -- text | activity | card | approval
    type TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'running',
    content TEXT NOT NULL DEFAULT '',
    data TEXT,
    seq_start INTEGER,
    seq_end INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_runs (
    run_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    conversation_id TEXT,
    input_message_id TEXT,
    output_message_id TEXT,
    input TEXT NOT NULL,
    model TEXT,
    reasoning_effort TEXT,
    approval_mode TEXT NOT NULL DEFAULT 'auto',
    active_strategy_id TEXT,
    active_factor_id TEXT,
    skill_ids TEXT,
    template_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    provider TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    summary TEXT,
    draft TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
    created_at TEXT NOT NULL,
    resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS chat_artifacts (
    conversation_id TEXT NOT NULL,
    asset_type TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, asset_type, asset_id)
);

CREATE TABLE IF NOT EXISTS simulation_accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    strategy_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    market TEXT NOT NULL,
    init_cash REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'stopped',   -- stopped|starting|running|stopping|failed
    error_message TEXT,
    trading_status TEXT NOT NULL DEFAULT 'stopped',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sim_state (
    account_id TEXT PRIMARY KEY,
    cash REAL NOT NULL,
    frozen REAL NOT NULL DEFAULT 0,
    positions TEXT NOT NULL DEFAULT '{}',
    sim_clock TEXT NOT NULL,
    bar_index INTEGER NOT NULL DEFAULT 0,
    equity_curve TEXT NOT NULL DEFAULT '[]',
    daily_records TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS sim_orders (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    direction TEXT NOT NULL,
    offset_flag TEXT NOT NULL DEFAULT '',
    price REAL NOT NULL,
    quantity INTEGER NOT NULL,
    filled_quantity INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sim_trades (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    trade_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    direction TEXT NOT NULL,
    offset_flag TEXT NOT NULL DEFAULT '',
    price REAL NOT NULL,
    quantity INTEGER NOT NULL,
    amount REAL NOT NULL,
    fee REAL NOT NULL,
    close_pnl REAL,
    ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sim_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_runs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    skill_id TEXT NOT NULL,
    conversation_id TEXT,
    chat_run_id TEXT,
    task_id TEXT,
    sandbox_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    exit_code INTEGER,
    validation_status TEXT NOT NULL DEFAULT 'unknown',
    command TEXT,
    stdout TEXT NOT NULL DEFAULT '',
    stderr TEXT NOT NULL DEFAULT '',
    artifacts TEXT NOT NULL DEFAULT '[]',
    workspace TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'task',
    status TEXT NOT NULL DEFAULT 'unread',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    action TEXT NOT NULL,
    target TEXT,
    detail TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_user ON runs(user_id, kind);
CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id, seq);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, seq);
CREATE INDEX IF NOT EXISTS idx_sim_orders_acc ON sim_orders(account_id, ts);
CREATE INDEX IF NOT EXISTS idx_sim_trades_acc ON sim_trades(account_id, ts);
