import json
import time
from decimal import Decimal

import httpx
from web3 import Web3
from web3.middleware import ExtraDataToPOAMiddleware

from .config import (BURN_CREDIT, CREDIT_POOL, ELYSIUM_RPC, FLOOR, HL_INFO, HYPEREVM_RPC, KEEPER_KEY, KHYPE,
                     MANDATE_REGISTRY, ORACLE, ROOT, STAKE_VAULT, STAKING_ACCOUNTANT, VAULT)

ely = Web3(Web3.HTTPProvider(ELYSIUM_RPC, request_kwargs={"timeout": 20}))
ely.middleware_onion.inject(ExtraDataToPOAMiddleware, layer=0)
hevm = Web3(Web3.HTTPProvider(HYPEREVM_RPC, request_kwargs={"timeout": 20}))

VAULT_ABI = json.loads((ROOT / "abi" / "StipendVault.json").read_text())
ORACLE_ABI = json.loads((ROOT / "abi" / "RateOracle.json").read_text())
FLOOR_ABI = json.loads((ROOT / "abi" / "FloorTreasury.json").read_text())
CREDIT_ABI = json.loads((ROOT / "abi" / "SponsorCreditPool.json").read_text())
MANDATE_ABI = json.loads((ROOT / "abi" / "MandateRegistry.json").read_text())
BURN_CREDIT_ABI = json.loads((ROOT / "abi" / "BurnCredit.json").read_text()) if (ROOT / "abi" / "BurnCredit.json").exists() else []
STAKE_VAULT_ABI = json.loads((ROOT / "abi" / "StipendStake.json").read_text()) if (ROOT / "abi" / "StipendStake.json").exists() else []
ERC20_ABI = [
    {"name": "totalSupply", "type": "function", "stateMutability": "view", "inputs": [], "outputs": [{"type": "uint256"}]},
    {"name": "balanceOf", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "a", "type": "address"}], "outputs": [{"type": "uint256"}]},
    {"name": "allowance", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "o", "type": "address"}, {"name": "s", "type": "address"}], "outputs": [{"type": "uint256"}]},
]
ACCOUNTANT_ABI = [{"name": "kHYPEToHYPE", "type": "function", "stateMutability": "view",
                   "inputs": [{"name": "a", "type": "uint256"}], "outputs": [{"type": "uint256"}]}]


def vault():
    return ely.eth.contract(address=Web3.to_checksum_address(VAULT), abi=VAULT_ABI)


def oracle():
    return ely.eth.contract(address=Web3.to_checksum_address(ORACLE), abi=ORACLE_ABI)


def floor_contract():
    return ely.eth.contract(address=Web3.to_checksum_address(FLOOR), abi=FLOOR_ABI) if FLOOR else None


def credit_pool():
    return ely.eth.contract(address=Web3.to_checksum_address(CREDIT_POOL), abi=CREDIT_ABI) if CREDIT_POOL else None


def mandate_registry():
    return ely.eth.contract(address=Web3.to_checksum_address(MANDATE_REGISTRY), abi=MANDATE_ABI) if MANDATE_REGISTRY else None


def burn_credit():
    return ely.eth.contract(address=Web3.to_checksum_address(BURN_CREDIT), abi=BURN_CREDIT_ABI) if (BURN_CREDIT and BURN_CREDIT_ABI) else None


def stake_vault():
    return ely.eth.contract(address=Web3.to_checksum_address(STAKE_VAULT), abi=STAKE_VAULT_ABI) if (STAKE_VAULT and STAKE_VAULT_ABI) else None


def khype():
    return ely.eth.contract(address=Web3.to_checksum_address(KHYPE), abi=ERC20_ABI)


def source_rate() -> int:
    acc = hevm.eth.contract(address=Web3.to_checksum_address(STAKING_ACCOUNTANT), abi=ACCOUNTANT_ABI)
    return acc.functions.kHYPEToHYPE(10**18).call()


_price = {"at": 0.0, "v": Decimal(0)}


def hype_usd() -> Decimal:
    if time.time() - _price["at"] < 30 and _price["v"] > 0:
        return _price["v"]
    r = httpx.post(HL_INFO, json={"type": "allMids"}, timeout=10)
    r.raise_for_status()
    v = Decimal(r.json()["HYPE"])
    _price.update(at=time.time(), v=v)
    return v


def keeper():
    return ely.eth.account.from_key(KEEPER_KEY) if KEEPER_KEY else None


def send(fn, gas: int = 400_000, value: int = 0) -> str:
    acct = keeper()
    tx = fn.build_transaction({
        "from": acct.address,
        "value": value,
        "nonce": ely.eth.get_transaction_count(acct.address, "pending"),
        "chainId": 99901,
        "gas": gas,
        "maxFeePerGas": ely.eth.gas_price * 2,
        "maxPriorityFeePerGas": 0,
    })
    signed = acct.sign_transaction(tx)
    h = ely.eth.send_raw_transaction(signed.raw_transaction)
    rc = ely.eth.wait_for_transaction_receipt(h, timeout=60)
    if rc.status != 1:
        raise RuntimeError(f"tx reverted {h.hex()}")
    return "0x" + h.hex().removeprefix("0x")


def send_data(data: bytes) -> str:
    acct = keeper()
    tx = {"from": acct.address, "to": acct.address, "value": 0, "data": data,
          "nonce": ely.eth.get_transaction_count(acct.address, "pending"), "chainId": 99901,
          "gas": 60_000, "maxFeePerGas": ely.eth.gas_price * 2, "maxPriorityFeePerGas": 0}
    signed = acct.sign_transaction(tx)
    h = ely.eth.send_raw_transaction(signed.raw_transaction)
    ely.eth.wait_for_transaction_receipt(h, timeout=60)
    return "0x" + h.hex().removeprefix("0x")


MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"
_MC_ABI = [{"name": "aggregate3", "type": "function", "stateMutability": "payable",
            "inputs": [{"name": "calls", "type": "tuple[]", "components": [
                {"name": "target", "type": "address"}, {"name": "allowFailure", "type": "bool"},
                {"name": "callData", "type": "bytes"}]}],
            "outputs": [{"name": "r", "type": "tuple[]", "components": [
                {"name": "success", "type": "bool"}, {"name": "returnData", "type": "bytes"}]}]},
           {"name": "getEthBalance", "type": "function", "stateMutability": "view",
            "inputs": [{"name": "a", "type": "address"}], "outputs": [{"type": "uint256"}]}]


def multicall(fns: list) -> list:
    """One eth_call for many view calls (the public RPC rate-limits bursts). Each item is a bound
    contract function; failed calls come back as None."""
    from eth_abi import decode
    mc = ely.eth.contract(address=Web3.to_checksum_address(MULTICALL3), abi=_MC_ABI)
    calls = [(fn.address, True, fn._encode_transaction_data()) for fn in fns]
    res = mc.functions.aggregate3(calls).call()
    out = []
    for fn, (ok, data) in zip(fns, res):
        if not ok:
            out.append(None)
            continue
        types = [o["type"] if o["type"] != "tuple" else "(" + ",".join(c["type"] for c in o["components"]) + ")" for o in fn.abi["outputs"]]
        v = decode(types, data)
        out.append(v[0] if len(v) == 1 else v)
    return out


def eth_balance_fn(addr: str):
    mc = ely.eth.contract(address=Web3.to_checksum_address(MULTICALL3), abi=_MC_ABI)
    return mc.functions.getEthBalance(Web3.to_checksum_address(addr))
