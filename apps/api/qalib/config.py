"""Service-level configuration (v3)."""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

# service ports
PORT_GATEWAY = int(os.getenv("QA_PORT_GATEWAY", "8000"))
PORT_MARKET = int(os.getenv("QA_PORT_MARKET", "8101"))
PORT_RESEARCH = int(os.getenv("QA_PORT_RESEARCH", "8102"))
PORT_EXECUTION = int(os.getenv("QA_PORT_EXECUTION", "8103"))
PORT_AGENT = int(os.getenv("QA_PORT_AGENT", "8104"))
PORT_SIMULATION = int(os.getenv("QA_PORT_SIMULATION", "8105"))
PORT_IAM = int(os.getenv("QA_PORT_IAM", "8106"))

HOST = os.getenv("QA_HOST", "127.0.0.1")

def svc_url(port: int) -> str:
    return f"http://{HOST}:{port}"


# secrets
JWT_SECRET = os.getenv("QA_JWT_SECRET", "quant-astral-jwt-dev-secret")
INTERNAL_TOKEN = os.getenv("QA_INTERNAL_TOKEN", "dev-internal")

# LLM
LLM_BASE_URL = os.getenv("LLM_BASE_URL", os.getenv("AGNES_BASE_URL", "https://apihub.agnes-ai.com/v1"))
LLM_API_KEY = os.getenv("LLM_API_KEY", os.getenv("AGNES_API_KEY", ""))
LLM_MODEL = os.getenv("LLM_MODEL", os.getenv("AGNES_MODEL", "agnes-3.0-flash"))

# data source: auto | akshare | synthetic
DATA_SOURCE = os.getenv("QA_DATA_SOURCE", "auto")
AKSHARE_TIMEOUT = float(os.getenv("QA_AKSHARE_TIMEOUT", "15"))

def _db_target(env_key: str, default_sqlite: str) -> str | Path:
    raw = os.getenv(env_key, "").strip()
    if raw.startswith("postgresql://") or raw.startswith("postgres://"):
        return raw
    return BASE_DIR / (raw or default_sqlite)


# databases (each service owns its own)
RESEARCH_DB = _db_target("QA_RESEARCH_DB", "quant-astral.sqlite3")
MARKET_DB = _db_target("QA_MARKET_DB", "market.sqlite3")
CHAT_DB = _db_target("QA_CHAT_DB", "chat.sqlite3")
SIM_DB = _db_target("QA_SIM_DB", "sim.sqlite3")
IAM_DB = _db_target("QA_IAM_DB", "iam.sqlite3")
SKILL_WORKSPACES = BASE_DIR / ".skill_workspaces"

# costs / limits
COST_BACKTEST = 50
COST_FACTOR_ANALYSIS = 30
COST_TUNING_PER_CANDIDATE = 20
COST_LLM_CALL = 5
SIM_MAX_ACCOUNTS = 5
TUNING_MAX_CANDIDATES = 63

API_PREFIX = "/quantApi/agent_quant/api"
TRADE_PREFIX = "/quantApi/poc/trade/simulation-accounts"
SYSTEM_MSG_PREFIX = "/quantApi/systemMessage"
WALLET_PREFIX = "/quantApi/userWallet"
