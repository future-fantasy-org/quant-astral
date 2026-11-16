"""Global configuration for QuantAstral API."""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

# LLM (OpenAI-compatible)
LLM_BASE_URL = os.getenv("LLM_BASE_URL", os.getenv("AGNES_BASE_URL", "https://apihub.agnes-ai.com/v1"))
LLM_API_KEY = os.getenv("LLM_API_KEY", os.getenv("AGNES_API_KEY", ""))
LLM_MODEL = os.getenv("LLM_MODEL", os.getenv("AGNES_MODEL", "agnes-3.0-flash"))

DB_PATH = Path(os.getenv("QA_DB_PATH", BASE_DIR / "quant-astral.sqlite3"))
SKILL_WORKSPACES = BASE_DIR / ".skill_workspaces"

API_PREFIX = "/pandaApi/agent_quant/api"
TRADE_PREFIX = "/pandaApi/poc/trade/simulation-accounts"
SYSTEM_MSG_PREFIX = "/pandaApi/systemMessage"
WALLET_PREFIX = "/pandaApi/userWallet"

DATA_VERSION = "SYNTHETIC-v2"

# wallet costs
COST_BACKTEST = 50
COST_FACTOR_ANALYSIS = 30
COST_TUNING_PER_CANDIDATE = 20
COST_LLM_CALL = 5

SIM_MAX_ACCOUNTS = 5
TUNING_MAX_CANDIDATES = 63

TOKEN_SECRET = os.getenv("QA_TOKEN_SECRET", "quant-astral-dev-secret")
