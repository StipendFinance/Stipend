"""Post-launch drops: which are live, the token they hang off, and holder tiers.

Everything here lives in the `settings` table, so a drop goes live with
`python -m app.ops drop N` inside the api container, with no rebuild.
"""
import json
import time
from decimal import Decimal

from web3 import Web3

from . import db
from .config import (HOLDER_FREE_2M_MICRO, HOLDER_FREE_500K_MICRO, MARKUP_BPS,
                     SPONSOR_BOOST_STAKE_MIN, TEAM_STAKE_MIN)

# drop number -> (slug, banner line). {T} is replaced with the token ticker.
DROPS = {
    0: ("token", "{T} is live. Burn it for its HYPE backing any time."),
    1: ("yield", "Check any wallet: see what its kHYPE earns in AI, no connect."),
    2: ("tiers", "Hold {T}, pay less for every model. Up to 0% markup."),
    3: ("floor", "Half of every markup now feeds the {T} floor."),
    4: ("hype", "Deposit HYPE straight into the vault. It swaps to kHYPE in the same flow."),
    5: ("agents", "Agents page: setup in one paste, live spend per key."),
    6: ("community", "Community credits: projects fund free AI for their holders."),
}

ERC20_META = [
    {"name": n, "type": "function", "stateMutability": "view", "inputs": [], "outputs": [{"type": t}]}
    for n, t in (("symbol", "string"), ("decimals", "uint8"), ("totalSupply", "uint256"), ("name", "string"))
] + [{"name": "balanceOf", "type": "function", "stateMutability": "view",
      "inputs": [{"name": "a", "type": "address"}], "outputs": [{"type": "uint256"}]}]

_cache: dict = {"at": 0.0, "v": {}}


def all_settings() -> dict:
    if time.time() - _cache["at"] < 10:
        return _cache["v"]
    rows = db.all_("select key, value from settings")
    v = {r["key"]: r["value"] for r in rows}
    _cache.update(at=time.time(), v=v)
    return v


def get(key: str, default=None):
    return all_settings().get(key, default)


def put(key: str, value) -> None:
    db.one("insert into settings(key,value) values(%s,%s) on conflict(key) do update set value=excluded.value, at=now()"
           " returning key", key, json.dumps(value))
    _cache["at"] = 0.0


def drops() -> dict:
    """{"0": "2026-12-01T..."} for each live drop."""
    return get("drops", {}) or {}


def live(n: int) -> bool:
    return str(n) in drops()


def token() -> dict | None:
    """{"address","symbol","decimals","supply","name"} once launched."""
    return get("token")


def ticker() -> str:
    t = token()
    return "$" + t["symbol"].upper() if t else "$STIPEND"


def changelog() -> list[dict]:
    out = []
    for k, at in sorted(drops().items(), key=lambda kv: kv[1], reverse=True):
        n = int(k)
        if n in DROPS:
            slug, line = DROPS[n]
            out.append({"drop": n, "slug": slug, "at": at, "text": line.replace("{T}", ticker())})
    return out


# ---------- holder tiers (drop 2) ----------

def tiers() -> list[dict]:
    """[{"min": tokens, "bps": markup}] highest min first."""
    t = get("tiers")
    if t:
        return sorted(t, key=lambda x: -float(x["min"]))
    tok = token()
    if not tok:
        return []
    supply = Decimal(tok["supply"]) / Decimal(10 ** tok["decimals"])
    # defaults: 0.25% of supply = no markup, 0.05% = half markup
    return [{"min": float(supply * Decimal("0.0025")), "bps": 0},
            {"min": float(supply * Decimal("0.0005")), "bps": MARKUP_BPS // 2}]


_bal: dict[str, tuple[float, Decimal, Decimal]] = {}


def token_balances(addr: str) -> tuple[Decimal, Decimal]:
    """Returns (wallet_balance, staked_balance) in whole $STIPEND tokens (cached 60s)."""
    tok = token()
    if not tok or not addr:
        return Decimal(0), Decimal(0)
    a = addr.lower()
    hit = _bal.get(a)
    if hit and time.time() - hit[0] < 60:
        return hit[1], hit[2]
    from .chain import ely, multicall, stake_vault
    ca = Web3.to_checksum_address(a)
    c = ely.eth.contract(address=Web3.to_checksum_address(tok["address"]), abi=ERC20_META)
    sv = stake_vault()
    dec = Decimal(10 ** tok["decimals"])
    try:
        if sv:
            w_raw, s_raw = multicall([c.functions.balanceOf(ca), sv.functions.stakedBalance(ca)])
            wb = Decimal(w_raw or 0) / dec
            sb = Decimal(s_raw or 0) / dec
        else:
            wb = Decimal(c.functions.balanceOf(ca).call()) / dec
            sb = Decimal(0)
    except Exception:
        wb = Decimal(c.functions.balanceOf(ca).call()) / dec
        sb = Decimal(0)
    _bal[a] = (time.time(), wb, sb)
    return wb, sb


def token_balance(addr: str) -> Decimal:
    wb, sb = token_balances(addr)
    return wb + sb


def clear_balance_cache(addr: str | None = None) -> None:
    if addr:
        _bal.pop(addr.lower(), None)
    else:
        _bal.clear()


def tier_of(addr: str | None) -> dict:
    """Full $STIPEND holder & staker utility profile for `addr`."""
    if not addr or not token():
        return {
            "held": 0.0, "walletHeld": 0.0, "stakedHeld": 0.0, "bps": MARKUP_BPS,
            "tier": 0, "tierName": "Base", "freeDailyUsd": 0.0, "freeDailyMicro": 0,
            "maxKeys": 20, "advanceCapBps": 100, "customRouting": False,
            "sponsorBoost": False, "teamGate": False,
        }
    wb, sb = token_balances(addr)
    total = wb + sb
    total_f, wb_f, sb_f = float(total), float(wb), float(sb)
    if total >= Decimal("2000000"):
        tier, name, bps, free_m, max_keys, custom = 3, "Patron", 0, HOLDER_FREE_2M_MICRO, 100, True
    elif total >= Decimal("500000"):
        tier, name, bps, free_m, max_keys, custom = 2, "Wholesale", 0, HOLDER_FREE_500K_MICRO, 60, True
    elif total >= Decimal("100000"):
        tier, name, bps, free_m, max_keys, custom = 1, "Holder", MARKUP_BPS // 2, 0, 40, False
    else:
        tier, name, bps, free_m, max_keys, custom = 0, "Base", MARKUP_BPS, 0, 20, False

    adv_bps = 300 if sb >= Decimal("500000") else (200 if sb >= Decimal("100000") else 100)
    return {
        "held": total_f, "walletHeld": wb_f, "stakedHeld": sb_f, "bps": bps,
        "tier": tier, "tierName": name, "freeDailyUsd": free_m / 1e6, "freeDailyMicro": free_m,
        "maxKeys": max_keys, "advanceCapBps": adv_bps, "customRouting": custom,
        "sponsorBoost": sb >= Decimal(str(SPONSOR_BOOST_STAKE_MIN)),
        "teamGate": sb >= Decimal(str(TEAM_STAKE_MIN)),
    }


def markup_for(addr: str | None) -> int:
    if not live(2) or not addr:
        return MARKUP_BPS
    try:
        return tier_of(addr)["bps"]
    except Exception:
        return MARKUP_BPS
