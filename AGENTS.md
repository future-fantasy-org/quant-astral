# AGENTS.md

Guidelines for AI coding agents working in `quant-astral`.

## Repository Overview

- **`apps/api/`**: Python FastAPI backend split into 7 independent microservices (`gateway :8000`, `market :8101`, `research :8102`, `execution :8103`, `agent :8104`, `simulation :8105`, `iam :8106`) sharing `qalib/`. Supports zero-config per-service SQLite in local dev and PostgreSQL 16 in production.
- **`apps/web/`**: React 18 + TypeScript (strict) + Vite + TailwindCSS v4 + Radix UI + Zustand + ECharts 6 web client (Atelier Light & Obsidian Dark themes).
- **`deploy/`**: Ansible playbooks, Docker Compose, and Nginx reverse-proxy templates for cloud deployment.
- **`docs/`**: Product functional specification, API contract (`docs/version2-api-contract.md`), and backend architecture (`docs/architecture-v3.md`).

## Common Commands

- **Start all backend services**: `cd apps/api && ../../.venv/bin/python scripts/dev.py`
- **Stop all backend services**: `cd apps/api && bash scripts/stop.sh`
- **Run backend service unit tests**: `cd apps/api && ../../.venv/bin/python -m pytest services/ qalib/ -q`
- **Start frontend dev server**: `cd apps/web && pnpm dev`
- **Typecheck & build frontend**: `cd apps/web && pnpm run typecheck && pnpm run build`

## Security & Data Hygiene

- Never commit `.env`, `deploy/.secrets.env`, API keys (`sk-*`), JWT secrets, or local database/market data files (`*.sqlite3*`, `*.db`, `*.parquet`, `*.day`, `*.lc1`, `*.lc5`).
- Each stateful backend service owns its own isolated database schema; do not introduce cross-service direct database reads/writes—use authenticated `/int/**` RPC via `qalib.rpc` instead.
- User-submitted strategy and factor code must pass AST validation (`validator.py`) and execute inside the resource-limited subprocess sandbox (`sandbox.py`).

## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`future-fantasy-org/quant-astral`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
