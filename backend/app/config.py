import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent

ELYSIUM_RPC = os.environ.get("ELYSIUM_RPC", "https://rpc.elysium.kinetiq.xyz")
HYPEREVM_RPC = os.environ.get("HYPEREVM_RPC", "https://rpc.hyperliquid.xyz/evm")
HL_INFO = "https://api.hyperliquid.xyz/info"
CHAIN_ID = 99901
EXPLORER = "https://elysium.kinetiq.xyz"

KHYPE = "0x248888d396a546a69a188f3deb476964e581e9d0"
STAKING_ACCOUNTANT = "0x9209648Ec9D448EF57116B73A2f081835643dc7A"  # HyperEVM

_dep_path = ROOT / "deployments.json"
DEPLOY = json.loads(_dep_path.read_text()) if _dep_path.exists() else {}
VAULT = os.environ.get("VAULT_ADDRESS") or DEPLOY.get("vault", "")
ORACLE = os.environ.get("ORACLE_ADDRESS") or DEPLOY.get("oracle", "")
FLOOR = os.environ.get("FLOOR_ADDRESS") or DEPLOY.get("floor", "")
CREDIT_POOL = os.environ.get("CREDIT_POOL_ADDRESS") or DEPLOY.get("creditPool", "")
MANDATE_REGISTRY = os.environ.get("MANDATE_REGISTRY_ADDRESS") or DEPLOY.get("mandateRegistry", "")
START_BLOCK = int(os.environ.get("START_BLOCK") or DEPLOY.get("block", 0))
UPGRADES_BLOCK = int(os.environ.get("UPGRADES_BLOCK") or DEPLOY.get("upgradesBlock", START_BLOCK))

DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://app:app@localhost:5432/app")
OPENROUTER_KEY = os.environ.get("OPENROUTER_API_KEY", "")
KEEPER_KEY = os.environ.get("KEEPER_PRIVATE_KEY", "")
SESSION_SECRET = os.environ.get("SESSION_SECRET", "dev-secret")
PUBLIC_ORIGIN = os.environ.get("PUBLIC_ORIGIN", "https://stipend.finance")

USER_SHARE_BPS = 9000  # 90% of yield becomes the depositor's credits
MARKUP_BPS = 800  # 8% on model cost
PRACTICE_MODEL = "deepseek/deepseek-v4.1-flash"
AUTO_FAST_MODEL = "deepseek/deepseek-v4.1-flash"
AUTO_FRONTIER_MODEL = "anthropic/claude-sonnet-5.5"
PRACTICE_PER_IP_MICRO = 20_000  # $0.02 a day per visitor
PRACTICE_DAILY_MICRO = 3_000_000  # $3 a day across all visitors

# the models shown in the chat picker (the API accepts any priced OpenRouter model)
FEATURED = [
    "anthropic/claude-fable-5.2",
    "anthropic/claude-opus-5.5",
    "anthropic/claude-sonnet-5.5",
    "anthropic/claude-haiku-5.5",
    "openai/gpt-6.2-astra",
    "openai/gpt-6.2-sol",
    "openai/gpt-6-luna",
    "google/gemini-4-neon",
    "google/gemini-4-hydrogen",
    "x-ai/grok-4.7",
    "deepseek/deepseek-v4.1-flash",
    "moonshotai/kimi-k3.1-pro",
    "qwen/qwen4-max",
]
