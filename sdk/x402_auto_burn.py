"""Autonomous agent helper: calls Stipend OpenAI-compatible API and automatically
burns $STIPEND via BurnCredit on Elysium when HTTP 402 (x402) is returned, then retries
with `X-Payment-Proof: <txHash>` for single-block top-up with the 10% burn bonus.
"""
import os
import httpx
from web3 import Web3

STIPEND_URL = os.environ.get("STIPEND_URL", "https://stipend.finance").rstrip("/")
ELYSIUM_RPC = os.environ.get("ELYSIUM_RPC", "https://rpc.elysium.kinetiq.xyz")
STIPEND_API_KEY = os.environ["STIPEND_API_KEY"]
AGENT_PRIVATE_KEY = os.environ["AGENT_PRIVATE_KEY"]

ERC20_ABI = [
    {"name": "approve", "type": "function", "stateMutability": "nonpayable",
     "inputs": [{"name": "s", "type": "address"}, {"name": "a", "type": "uint256"}], "outputs": [{"type": "bool"}]},
    {"name": "allowance", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "o", "type": "address"}, {"name": "s", "type": "address"}], "outputs": [{"type": "uint256"}]},
]
BURN_ABI = [
    {"name": "burnForCredits", "type": "function", "stateMutability": "nonpayable",
     "inputs": [{"name": "amount", "type": "uint256"}], "outputs": [{"type": "uint256"}]},
]


def _burn_stipend(token_addr: str, burn_credit_addr: str, tokens_whole: float) -> str:
    w3 = Web3(Web3.HTTPProvider(ELYSIUM_RPC))
    acct = w3.eth.account.from_key(AGENT_PRIVATE_KEY)
    wei = int(tokens_whole * 10**18)
    tok = w3.eth.contract(address=Web3.to_checksum_address(token_addr), abi=ERC20_ABI)
    bc = w3.eth.contract(address=Web3.to_checksum_address(burn_credit_addr), abi=BURN_ABI)

    if tok.functions.allowance(acct.address, bc.address).call() < wei:
        tx = tok.functions.approve(bc.address, 2**256 - 1).build_transaction({
            "from": acct.address, "nonce": w3.eth.get_transaction_count(acct.address, "pending"),
            "chainId": 99901, "gas": 90_000, "gasPrice": w3.eth.gas_price * 2,
        })
        h = w3.eth.send_raw_transaction(acct.sign_transaction(tx).raw_transaction)
        w3.eth.wait_for_transaction_receipt(h, timeout=60)

    tx = bc.functions.burnForCredits(wei).build_transaction({
        "from": acct.address, "nonce": w3.eth.get_transaction_count(acct.address, "pending"),
        "chainId": 99901, "gas": 160_000, "gasPrice": w3.eth.gas_price * 2,
    })
    h = w3.eth.send_raw_transaction(acct.sign_transaction(tx).raw_transaction)
    rc = w3.eth.wait_for_transaction_receipt(h, timeout=60)
    assert rc.status == 1, "burn tx reverted"
    return "0x" + h.hex().removeprefix("0x")


def chat_with_x402_autofund(messages: list[dict], model: str = "auto") -> dict:
    headers = {"Authorization": f"Bearer {STIPEND_API_KEY}", "Content-Type": "application/json"}
    body = {"model": model, "messages": messages}
    r = httpx.post(f"{STIPEND_URL}/api/v1/chat/completions", json=body, headers=headers, timeout=120)
    if r.status_code != 402:
        r.raise_for_status()
        return r.json()

    challenge = r.json().get("x402") or {}
    burn_tokens = float(challenge.get("suggestedBurnTokens") or 10_000)
    tx_hash = _burn_stipend(challenge["stipendToken"], challenge["burnCredit"], burn_tokens)
    headers["X-Payment-Proof"] = tx_hash
    r2 = httpx.post(f"{STIPEND_URL}/api/v1/chat/completions", json=body, headers=headers, timeout=120)
    r2.raise_for_status()
    return r2.json()
