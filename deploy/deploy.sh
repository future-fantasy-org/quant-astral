#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_DIR="$ROOT_DIR/deploy"

if [[ ! -f "$DEPLOY_DIR/.secrets.env" ]]; then
  echo "Missing $DEPLOY_DIR/.secrets.env. Copy deploy/.secrets.env.example and populate secrets before deploying." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source "$DEPLOY_DIR/.secrets.env"
set +a

echo "[1/3] Building frontend production bundle..."
if command -v bun >/dev/null 2>&1; then
  (cd "$ROOT_DIR/apps/web" && bun --bun run typecheck && bun --bun run build)
else
  (cd "$ROOT_DIR/apps/web" && pnpm run typecheck && pnpm run build)
fi

ANSIBLE_PLAYBOOK="${ANSIBLE_PLAYBOOK_BIN:-$DEPLOY_DIR/.venv/bin/ansible-playbook}"
if [[ ! -x "$ANSIBLE_PLAYBOOK" ]]; then
  ANSIBLE_PLAYBOOK="$(command -v ansible-playbook)"
fi

echo "[2/3] Running Ansible playbook..."
(cd "$DEPLOY_DIR" && "$ANSIBLE_PLAYBOOK" -i inventory/hosts.yml playbooks/site.yml "$@")

echo "[3/3] Deployment complete."
