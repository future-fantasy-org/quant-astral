# QuantAstral · Conversational AI Quantitative Research & Paper-Trading Platform

**[简体中文](./README.md)** | **English**

QuantAstral is a full-stack conversational AI quantitative research and paper-trading simulation platform. It provides an end-to-end research loop—from natural-language strategy ideation, AST-validated sandboxed backtesting, cross-sectional IC/IR factor evaluation, and grid parameter tuning to accelerated paper-trading simulation—across China A-share equities, ETFs, benchmark indices, and domestic futures contracts.

---

## Key Features

- **Conversational Quant Agent Workbench**
  - Multi-turn tool-calling agent orchestrator with real-time SSE streaming, event replay on reconnect, conversation archiving, and artifact linking;
  - Built-in human-in-the-loop approval gates (`ask` vs. `auto` mode) allowing users to inspect code diffs/drafts before creating or mutating strategies, factors, or runs;
  - External strategy transcription converting formulas/scripts from Tongdaxin (TDX), WenHua, VN.py, and MetaTrader 5 into QuantAstral's Python strategy SDK;
  - Pluggable **QuantSkill** sandboxed script execution with downloadable Markdown/CSV research artifacts;
  - Compatible with any OpenAI-compatible LLM endpoint, automatically degrading to a deterministic offline orchestrator when no API key is configured.
- **AST-Validated & Resource-Isolated Execution Engine**
  - Every strategy and factor is validated via Python AST inspection and module whitelisting prior to persistence and execution;
  - Backtests and factor analyses run inside stateless subprocess sandboxes constrained by OS `rlimit` quotas (CPU time, virtual memory, and file descriptors);
  - Models equity `T+1` settlement, board-lot rounding (`100` shares), futures contract multipliers and margin requirements, long/short positions, slippage, commissions, quintile portfolio returns, and IC / RankIC metrics.
- **Resilient Market Data Layer (`AKShare` + Multi-Source Failover)**
  - Integrates real historical and intraday bars, quotes, trading calendars, and constituent universes (CSI 300) via `akshare`;
  - Built-in EastMoney rate-limit circuit breaker, global request throttling, Sina/Tencent source fallbacks, and deterministic synthetic fallback (`SYNTHETIC-v2`), tagging every API response and run record with `data_source` and `data_version`.
- **Paper-Trading Simulation & Compute Credit Ledger**
  - Freeze immutable strategy versions into virtual paper-trading accounts driven by an accelerated minute-bar matching clock with live equity curves, positions, orders, fills, and daily settlement summaries;
  - Atomic compute-credit wallet with full debit/refund audit trails across backtests, factor runs, tuning candidates, and LLM invocations.
- **IAM Role-Based Access Control & Dynamic Model Catalog**
  - Dedicated IAM microservice managing roles (`admin` / `user`), menu-level visibility, per-user LLM model entitlements, and dynamic model provider configuration.
- **Dual-Theme Quantitative Web Terminal**
  - Built with **React 18 + TypeScript (strict) + TailwindCSS v4 + Radix UI + Zustand + ECharts 6**, featuring **Atelier (Warm Light)** and **Obsidian (Deep Dark)** themes across 12+ specialized workspaces.

---

## Architecture

```text
Browser (apps/web :5173)
   │  /quantApi/** (HTTP + SSE)
   ▼
gateway (:8000) ── JWT Auth / CORS / Streaming Reverse Proxy / Health Aggregation
   ├─▶ iam        (:8106)  Authentication, RBAC roles & menu permissions, model entitlements, audit log
   ├─▶ market     (:8101)  Instruments, daily/minute K-lines, quotes, calendar (AKShare + synthetic fallback)
   ├─▶ research   (:8102)  Strategies, factors, versions, run orchestration, grid tuning, notifications, wallet
   ├─▶ execution  (:8103)  Stateless sandboxed worker (AST validation + rlimit subprocess backtest & factor engine)
   ├─▶ agent      (:8104)  Conversations, LLM tool loop, approval state machine, transcription, QuantSkill runner
   └─▶ simulation (:8105)  Paper-trading account state machine, simulated matching, positions/orders & daily P&L
```

### Microservice Isolation & Dual Database Backend

Each stateful service owns an isolated database schema and communicates exclusively over authenticated internal HTTP RPC (`/int/**` with `X-Internal-Token` via `qalib.rpc`):

- **Local Development (Zero-Config)**: Automatically provisions per-service local SQLite databases on first boot (excluded from Git via `.gitignore`);
- **Production**: Switching `QA_*_DB` environment variables to `postgresql://` DSNs transparently activates pooled **PostgreSQL 16** multi-database isolation (`qa_iam`, `qa_research`, `qa_agent`, `qa_simulation`, `qa_market`).

---

## Repository Structure

```text
quant-astral/
├── apps/
│   ├── api/                        # Python backend (7 FastAPI microservices)
│   │   ├── qalib/                  # Shared library (config, envelope, JWT, internal RPC, SQLite/PG DB, SSE)
│   │   ├── services/
│   │   │   ├── gateway/            # Reverse proxy, SSE passthrough & health aggregator (:8000)
│   │   │   ├── market/             # Market data service, AKShare adapters, cache & synthetic engine (:8101)
│   │   │   ├── research/           # Assets, versions, run orchestration, tuning, notifications & wallet (:8102)
│   │   │   ├── execution/          # Stateless sandboxed backtest & factor analysis engine (:8103)
│   │   │   ├── agent/              # Chat sessions, LLM orchestrator, approvals, model admin & skills (:8104)
│   │   │   ├── simulation/         # Paper-trading state machine & simulated execution (:8105)
│   │   │   └── iam/                # Identity, RBAC roles, menu permissions & user admin (:8106)
│   │   ├── scripts/                # Local dev orchestrator scripts (dev.py / stop.sh)
│   │   ├── tests/                  # Cross-service integration smoke tests & CDP browser E2E suite
│   │   └── .env.example            # Sanitized backend environment template
│   └── web/                        # React 18 + TypeScript + Vite + TailwindCSS v4 + ECharts 6 frontend
├── deploy/                         # Ansible playbooks + Docker Compose + Nginx + PostgreSQL deployment
├── docs/                           # Product specs, UI/UX guidelines, API contract & architecture docs
│   └── agents/                     # AI engineering skill conventions (Issue Tracker / Triage / Domain Docs)
├── AGENTS.md                       # Repository instructions & safety rules for AI coding agents
├── README.md                       # Documentation in Simplified Chinese
└── README.en.md                    # Documentation in English
```

---

## Quick Start (Local Development)

### Prerequisites

- **Python** `3.11+`
- **Node.js** `20+` and **pnpm** (or Bun)

### 1. Start All 7 Backend Microservices

```bash
# 1) Create a virtual environment at the repo root and install dependencies
python3 -m venv .venv
.venv/bin/pip install -r apps/api/requirements.txt

# 2) Copy the environment template and optionally configure your LLM API key
cp apps/api/.env.example apps/api/.env

# 3) Launch all 7 microservices (gateway listens on http://127.0.0.1:8000)
cd apps/api
../../.venv/bin/python scripts/dev.py
```

To stop all running local services:

```bash
cd apps/api && bash scripts/stop.sh
```

### 2. Start the Frontend Dev Server

```bash
cd apps/web
pnpm install
pnpm dev
```

Open `http://localhost:5173` in your browser (Vite proxies `/quantApi` requests to `http://127.0.0.1:8000`).

### Default Seeded Local Accounts

On first boot, the `iam` service seeds two local accounts for development (override these via `QA_ADMIN_INIT_PASSWORD` and `QA_DEMO_INIT_PASSWORD` in production):

- **Standard Demo User**: `demo` / `demo123`
- **System Administrator**: `admin` / `admin123`

---

## Testing & Verification

```bash
# Backend unit & service tests (in-process, no running servers required)
cd apps/api
../../.venv/bin/python -m pytest services/ qalib/ -q

# Cross-service gateway smoke tests (requires scripts/dev.py running)
../../.venv/bin/python -m pytest tests/test_v3_smoke.py -q

# Optional: live AKShare upstream & live LLM connectivity tests
../../.venv/bin/python -m pytest services/market -q --run-akshare
../../.venv/bin/python -m pytest services/agent -q --run-llm

# Frontend strict TypeScript check & production bundle build
cd ../web
pnpm run typecheck
pnpm run build
```

---

## Production Deployment

The `deploy/` directory provides automated **Ansible + Docker Compose + PostgreSQL 16 + Nginx** provisioning (tuned to run reliably even on compact `2 vCPU / 2 GB RAM` Linux instances):

```bash
# Copy the secrets template and populate strong production credentials (git-ignored)
cp deploy/.secrets.env.example deploy/.secrets.env

# Build the frontend bundle and run the Ansible playbook
./deploy/deploy.sh
```

See [deploy/README.md](./deploy/README.md) for topology details, firewall port rules, SSH tunnel access, and PostgreSQL backup commands.

---

## Security & Disclaimer

1. **Secret & Data Hygiene**: Never commit `.env`, `deploy/.secrets.env`, API keys, or local market/application database files (`*.sqlite3*`, `*.parquet`, `*.day`, `*.lc1`) to version control.
2. **Disclaimer**: Public market data feeds may experience delays, rate limits, or corporate-action adjustment differences. All backtests, factor analytics, and paper-trading simulations operate strictly on virtual capital for software engineering research and educational purposes, and **do not constitute financial or investment advice**.
