"""API for the post-launch drops: token page, holder tiers, kHYPE yield board, wallet lookup,
HYPE->kHYPE deposit quotes, agents board and community credits.

Read-only endpoints answer whether or not their drop is live (the site hides the pages until it
is). Anything that changes money (tier pricing, floor feeds, community grants) checks
`flags.live(n)` first.
"""
import json
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import httpx
from eth_abi import encode
from fastapi import APIRouter, HTTPException, Request
from web3 import Web3

from . import db, flags, gateway
from .chain import ely, hype_usd, khype
from .config import KHYPE, MARKUP_BPS, VAULT

router = APIRouter(prefix="/api")

UNIVERSAL_ROUTER = "0xa13f7611115752deb2b13813bdde16a5073e4b45"
QUOTER = "0x379f556c5a748bd7cc9baf0f7a344094ac1814f5"
POOL_MANAGER = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1"
# native HYPE / kHYPE pools on Uniswap V4 (Elysium), dynamic fee, tick spacing 1
KHYPE_POOLS = [
    ("0x0000000000000000000000000000000000000000", KHYPE, 0x800000, 1, "0xd8c739c5ecf68b590997cee1c0dc4c6290f22888"),
    ("0x0000000000000000000000000000000000000000", KHYPE, 0x800000, 1, "0x5b3ab7cbc759effecc75c1387ba980d278382888"),
]
QUOTER_ABI = [{
    "name": "quoteExactInputSingle", "type": "function", "stateMutability": "nonpayable",
    "inputs": [{"name": "p", "type": "tuple", "components": [
        {"name": "poolKey", "type": "tuple", "components": [
            {"name": "currency0", "type": "address"}, {"name": "currency1", "type": "address"},
            {"name": "fee", "type": "uint24"}, {"name": "tickSpacing", "type": "int24"},
            {"name": "hooks", "type": "address"}]},
        {"name": "zeroForOne", "type": "bool"}, {"name": "exactAmount", "type": "uint128"},
        {"name": "hookData", "type": "bytes"}]}],
    "outputs": [{"name": "amountOut", "type": "uint256"}, {"name": "gasEstimate", "type": "uint256"}]}]
EXECUTE_SIG = Web3.keccak(text="execute(bytes,bytes[],uint256)")[:4]

LABELS = {
    (VAULT or "").lower(): "Stipend vault",
    POOL_MANAGER.lower(): "Uniswap V4",
}
CHAT_IN, CHAT_OUT = 1500, 600  # tokens in a typical chat turn
REF_MODEL = "anthropic/claude-sonnet-5.5"


def _iso(d):
    return d.isoformat() if d else None


# ---------- token page (drop 0) ----------

_market = {"at": 0.0, "v": None}


def market() -> dict | None:
    tok = flags.token()
    if not tok:
        return None
    if time.time() - _market["at"] < 60 and _market["v"] is not None:
        return _market["v"]
    try:
        r = httpx.get(f"https://api.dexscreener.com/latest/dex/tokens/{tok['address']}", timeout=10)
        pairs = [p for p in (r.json().get("pairs") or []) if p.get("chainId") == "elysium"]
        p = max(pairs, key=lambda x: (x.get("liquidity") or {}).get("usd") or 0) if pairs else None
        v = {"priceUsd": float(p["priceUsd"]) if p and p.get("priceUsd") else None,
             "priceHype": float(p["priceNative"]) if p and p.get("priceNative") else None,
             "fdv": p.get("fdv") if p else None, "liquidityUsd": (p.get("liquidity") or {}).get("usd") if p else None,
             "volume24": (p.get("volume") or {}).get("h24") if p else None,
             "change24": (p.get("priceChange") or {}).get("h24") if p else None,
             "url": p.get("url") if p else None} if p else {}
    except Exception:
        v = _market["v"] or {}
    _market.update(at=time.time(), v=v)
    return v


@router.get("/token")
def token_page():
    tok = flags.token()
    redeems = db.all_("select tx, data, at from chain_events where kind='Redeemed' order by at desc limit 20")
    feeds = db.all_("select addr, tx, data, at from chain_events where kind='ReserveDeposited' order by at desc limit 20")
    feeders = db.all_("""select addr, count(*) n, sum((data->>'amount')::numeric) hype from chain_events
        where kind='ReserveDeposited' group by addr order by 3 desc limit 10""")
    daily = db.all_("select day, markup_usd_micro, hype_wei, tx from floor_feeds order by day desc limit 14")
    return {
        "token": tok, "ticker": flags.ticker(), "market": market(),
        "tiers": flags.tiers(), "baseMarkupBps": MARKUP_BPS,
        "redemptions": [{"tx": r["tx"], "burned": r["data"].get("tokenBurned"), "hype": r["data"].get("hypeOut"),
                         "at": _iso(r["at"])} for r in redeems],
        "feeds": [{"from": r["addr"], "tx": r["tx"], "hype": r["data"].get("amount"), "at": _iso(r["at"])} for r in feeds],
        "feeders": [{"addr": r["addr"], "count": r["n"], "hype": str(int(r["hype"] or 0))} for r in feeders],
        "markupFeeds": [{"day": r["day"].isoformat(), "markupUsd": r["markup_usd_micro"] / 1e6,
                         "hype": str(int(r["hype_wei"])), "tx": r["tx"]} for r in daily],
    }


# ---------- holder tiers (drop 2) ----------

@router.get("/tier")
def tier(addr: str):
    if not Web3.is_address(addr):
        raise HTTPException(400, "bad address")
    a = addr.lower()
    t = flags.tier_of(a) if flags.token() else {"held": 0.0, "bps": MARKUP_BPS, "tier": 0}
    r = db.one("""select coalesce(sum(cost_micro * (%s - markup_bps)::numeric / (10000 + markup_bps)),0) s
        from usage where addr=%s and at>now()-interval '30 days' and escrow_status='settled'""", MARKUP_BPS, a)
    return {**t, "live": flags.live(2), "tiers": flags.tiers(), "baseBps": MARKUP_BPS,
            "saved30Usd": float(r["s"]) / 1e6}


# ---------- kHYPE yield board and wallet lookup (drop 1) ----------

def rate_at(when: datetime) -> Decimal | None:
    r = db.one("select rate from rate_posts where at<=%s order by at desc limit 1", when)
    if not r:
        r = db.one("select rate from rate_posts order by at asc limit 1")
    return Decimal(r["rate"]) if r else None


def rate_now() -> Decimal:
    r = db.one("select rate from rate_posts order by at desc limit 1")
    return Decimal(r["rate"]) if r else Decimal("1.029")


def chat_cost_usd() -> float:
    try:
        m = gateway.models().get(REF_MODEL)
        if m:
            return float((m["in"] * CHAT_IN + m["out"] * CHAT_OUT) * (10_000 + MARKUP_BPS) / 10_000)
    except Exception:
        pass
    return 0.0135


def _growth(days: float) -> Decimal:
    now = datetime.now(timezone.utc)
    then = rate_at(now - timedelta(days=days))
    cur = rate_now()
    if not then or then <= 0 or cur <= then:
        # not enough history yet: use the long-run yield (about 2% a year)
        return cur * Decimal("0.02") * Decimal(days) / Decimal(365)
    return cur - then


_board = {"at": 0.0, "v": None}


@router.get("/yield")
def yield_board():
    if _board["v"] and time.time() - _board["at"] < 60:
        return _board["v"]
    px = hype_usd()
    g24 = _growth(1)
    supply = Decimal(khype().functions.totalSupply().call()) / Decimal(10**18)
    earned24 = supply * g24 * px
    spent = db.one("select coalesce(sum(usd_micro),0) s from ledger where kind='yield' and at>now()-interval '1 day'")
    chat = chat_cost_usd()
    rows = db.all_("select addr, bal from khype_holders where bal>0 order by bal desc limit 30")
    holders = db.one("select count(*) n from khype_holders where bal>0.0001")["n"]
    out = {
        "khypeSupply": float(supply), "holders": holders, "hypeUsd": float(px), "rate": float(rate_now()),
        "earned24Usd": float(earned24), "stipend24Usd": int(spent["s"]) / 1e6 / 0.9,
        "chatUsd": chat, "chatModel": REF_MODEL,
        "chats24": int(earned24 / Decimal(str(chat))) if chat else 0,
        "top": [{"addr": r["addr"], "label": LABELS.get(r["addr"]), "khype": float(r["bal"]),
                 "earned24Usd": float(Decimal(r["bal"]) * g24 * px),
                 "chats24": int(Decimal(r["bal"]) * g24 * px / Decimal(str(chat))) if chat else 0} for r in rows],
        "indexedTo": (db.one("select block from cursor where name='khype'") or {}).get("block"),
    }
    _board.update(at=time.time(), v=out)
    return out


@router.get("/w/{addr}")
def wallet(addr: str):
    if not Web3.is_address(addr):
        raise HTTPException(400, "Not a wallet address.")
    a = Web3.to_checksum_address(addr)
    bal = Decimal(khype().functions.balanceOf(a).call()) / Decimal(10**18)
    deposited = Decimal(0)
    if VAULT:
        from .chain import vault
        kb, _principal, _debt = vault().functions.accounts(a).call()
        deposited = Decimal(kb) / Decimal(10**18)
    px = hype_usd()
    total = bal + deposited
    chat = Decimal(str(chat_cost_usd()))
    d1, d30 = total * _growth(1) * px, total * _growth(30) * px
    yr = total * rate_now() * Decimal("0.02") * px
    credits = db.balance(a.lower()) / 1e6
    return {
        "addr": a.lower(), "label": LABELS.get(a.lower()), "khype": float(bal), "inStipend": float(deposited),
        "hype": float(Decimal(ely.eth.get_balance(a)) / Decimal(10**18)),
        "earned24Usd": float(d1), "earned30Usd": float(d30), "yearUsd": float(yr),
        "chats24": int(d1 / chat) if chat else 0, "chats30": int(d30 / chat) if chat else 0,
        "chatUsd": float(chat), "chatModel": REF_MODEL, "creditsUsd": credits,
        "tier": flags.tier_of(a.lower()) if flags.token() else None,
    }


# ---------- deposit with HYPE (drop 4) ----------

def _quote(key, amount: int) -> int:
    q = ely.eth.contract(address=Web3.to_checksum_address(QUOTER), abi=QUOTER_ABI)
    k = tuple(Web3.to_checksum_address(x) if isinstance(x, str) else x for x in key)
    out, _ = q.functions.quoteExactInputSingle((k, True, amount, b"")).call()
    return out


def swap_calldata(key, amount_in: int, min_out: int, deadline: int) -> bytes:
    k = tuple(Web3.to_checksum_address(x) if isinstance(x, str) else x for x in key)
    actions = bytes([0x06, 0x0C, 0x0F])  # SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL
    single = encode(["((address,address,uint24,int24,address),bool,uint128,uint128,uint256,bytes)"],
                    [(k, True, amount_in, min_out, 0, b"")])
    settle = encode(["address", "uint256"], [k[0], amount_in])
    take = encode(["address", "uint256"], [k[1], min_out])
    inner = encode(["bytes", "bytes[]"], [actions, [single, settle, take]])
    return EXECUTE_SIG + encode(["bytes", "bytes[]", "uint256"], [b"\x10", [inner], deadline])


@router.get("/swap/quote")
def swap_quote(hype: str, slippage_bps: int = 50):
    try:
        amount = int(Decimal(hype) * Decimal(10**18))
    except Exception:
        raise HTTPException(400, "Enter an amount of HYPE.")
    if amount <= 0:
        raise HTTPException(400, "Enter an amount of HYPE.")
    slippage_bps = max(10, min(slippage_bps, 300))
    best = None
    for key in KHYPE_POOLS:
        try:
            out = _quote(key, amount)
        except Exception:
            continue
        if not best or out > best[1]:
            best = (key, out)
    if not best:
        raise HTTPException(502, "No kHYPE route answered. Try again in a moment.")
    key, out = best
    fair = Decimal(amount) / rate_now()
    impact = max(0, int((fair - Decimal(out)) / fair * 10_000)) if fair > 0 else 0
    min_out = out * (10_000 - slippage_bps) // 10_000
    data = swap_calldata(key, amount, min_out, int(time.time()) + 600)
    return {"to": UNIVERSAL_ROUTER, "value": str(amount), "data": "0x" + data.hex(),
            "out": str(out), "minOut": str(min_out), "impactBps": impact, "hook": key[4],
            "slippageBps": slippage_bps, "tooBig": impact > 200}


# ---------- agents board (drop 5) ----------

@router.get("/agents")
def agents():
    t = db.one("""select
        (select count(*) from api_keys) keys,
        (select count(distinct key_id) from usage where key_id is not null and at>now()-interval '1 day') active24,
        (select count(*) from usage where source in ('api','mcp') and at>now()-interval '1 day') calls24,
        (select coalesce(sum(cost_micro),0) from usage where source in ('api','mcp') and at>now()-interval '1 day') spend24,
        (select count(*) from usage where source in ('api','mcp')) calls,
        (select coalesce(sum(cost_micro),0) from usage where source in ('api','mcp')) spend,
        (select count(*) from api_keys where mandate_tx is not null) anchored""")
    rows = db.all_("""select k.prefix, k.mandate_tx, k.last_used, k.created,
        count(u.id) filter (where u.at>now()-interval '1 day') calls24,
        coalesce(sum(u.cost_micro) filter (where u.at>now()-interval '1 day'),0) spend24,
        count(u.id) calls, coalesce(sum(u.cost_micro),0) spend,
        mode() within group (order by u.model) top_model
        from api_keys k left join usage u on u.key_id=k.id
        group by k.id order by max(u.at) desc nulls last, k.id desc limit 25""")
    models = db.all_("""select model, count(*) n, sum(cost_micro) c from usage
        where source in ('api','mcp') and at>now()-interval '7 days' group by model order by 2 desc limit 8""")
    return {
        "keys": t["keys"], "active24": t["active24"], "calls24": t["calls24"], "spend24Usd": int(t["spend24"]) / 1e6,
        "calls": t["calls"], "spendUsd": int(t["spend"]) / 1e6, "anchored": t["anchored"],
        "rows": [{"key": r["prefix"][:10] + "…", "anchored": bool(r["mandate_tx"]), "mandateTx": r["mandate_tx"],
                  "lastUsed": _iso(r["last_used"]), "calls24": r["calls24"], "spend24Usd": int(r["spend24"]) / 1e6,
                  "calls": r["calls"], "spendUsd": int(r["spend"]) / 1e6, "model": r["top_model"]} for r in rows],
        "models": [{"model": m["model"], "calls": m["n"], "usd": int(m["c"] or 0) / 1e6} for m in models],
    }


# ---------- community credits (drop 6) ----------

def _pool_balance(pool, addr: str) -> Decimal:
    from .flags import ERC20_META
    c = ely.eth.contract(address=Web3.to_checksum_address(pool["token"]), abi=ERC20_META)
    return Decimal(c.functions.balanceOf(Web3.to_checksum_address(addr)).call()) / Decimal(10 ** pool["decimals"])


def _pools():
    return db.all_("""select p.*, coalesce((select sum(usd_micro) from community_grants g where g.pool_id=p.id),0) spent,
        (select count(*) from community_grants g where g.pool_id=p.id and g.day=current_date) today
        from community_pools p where active order by id""")


@router.get("/community")
def community(req: Request):
    from .main import session_addr
    me = session_addr(req)
    out = []
    for p in _pools():
        row = {"id": p["id"], "name": p["name"], "symbol": p["symbol"], "token": p["token"],
               "minBalance": float(p["min_balance"]), "dailyUsd": p["daily_micro"] / 1e6,
               "budgetLeftUsd": max(0, p["budget_micro"] - int(p["spent"])) / 1e6,
               "claimsToday": p["today"], "fundedTx": p["funded_tx"]}
        if me:
            try:
                held = _pool_balance(p, me)
            except Exception:
                held = Decimal(0)
            claimed = db.one("select 1 x from community_grants where pool_id=%s and addr=%s and day=current_date", p["id"], me)
            row.update(held=float(held), eligible=held >= p["min_balance"], claimedToday=bool(claimed))
        out.append(row)
    return {"live": flags.live(6), "pools": out}


@router.post("/community/{pid}/claim")
def community_claim(pid: int, req: Request):
    from .main import need_user
    me = need_user(req)
    if not flags.live(6):
        raise HTTPException(404, "not found")
    p = next((x for x in _pools() if x["id"] == pid), None)
    if not p:
        raise HTTPException(404, "No such pool.")
    if _pool_balance(p, me) < p["min_balance"]:
        raise HTTPException(403, f"Hold at least {float(p['min_balance']):,.0f} ${p['symbol']} to claim.")
    with db.tx() as c:
        c.execute("select pg_advisory_xact_lock(hashtext('community'), %s)", (pid,))
        spent = c.execute("select coalesce(sum(usd_micro),0) s from community_grants where pool_id=%s", (pid,)).fetchone()["s"]
        amt = min(p["daily_micro"], p["budget_micro"] - int(spent))
        if amt <= 0:
            raise HTTPException(409, "This pool is used up for now.")
        ins = c.execute("insert into community_grants(pool_id,addr,day,usd_micro) values(%s,%s,current_date,%s)"
                        " on conflict do nothing returning pool_id", (pid, me, amt)).fetchone()
        if not ins:
            raise HTTPException(409, "Already claimed today. Come back tomorrow.")
        day = datetime.now(timezone.utc).date().isoformat()
        c.execute("insert into ledger(addr,kind,usd_micro,ref,meta) values(%s,'grant',%s,%s,%s)",
                  (me, amt, f"community:{pid}:{me}:{day}", json.dumps({"pool": p["name"], "symbol": p["symbol"]})))
    return {"ok": True, "usd": amt / 1e6}
