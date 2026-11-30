"""Pro API endpoints for the 15-update $STIPEND suite:
- Burn-to-Compute quotes & x402 burn-proof instant settlement
- $STIPEND Staking Vault state & positions
- Native Anthropic Messages API (/api/v1/messages) for Claude Code
- Webhook alert testing
- Sponsor Credit Marketplace requests & staker yield boost
- $STIPEND-gated Team/DAO Workspaces
- Floor snapshots history & Browser Keeper console
- Interactive Merkle Receipt Verifier
"""
import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from web3 import Web3

from . import db, drops, flags, gateway
from .chain import (burn_credit, credit_pool, ely, floor_contract, hype_usd, multicall, oracle,
                    stake_vault, vault)
from .config import (AUTO_FRONTIER_MODEL, BURN_BONUS_BPS, BURN_CREDIT, SPONSOR_BOOST_STAKE_MIN,
                     STAKE_VAULT, STIPEND_TOKEN, TEAM_STAKE_MIN)

router = APIRouter(prefix="/api")

ANTHROPIC_MODEL_MAP = {
    "claude-sonnet-4-5": "anthropic/claude-sonnet-5.5",
    "claude-sonnet-4-20250514": "anthropic/claude-sonnet-5.5",
    "claude-3-7-sonnet-latest": "anthropic/claude-sonnet-5.5",
    "claude-3-5-sonnet-latest": "anthropic/claude-sonnet-5.5",
    "claude-opus-4-5": "anthropic/claude-opus-5.5",
    "claude-opus-4-20250514": "anthropic/claude-opus-5.5",
    "claude-haiku-4-5": "anthropic/claude-haiku-5.5",
    "claude-3-5-haiku-latest": "anthropic/claude-haiku-5.5",
}


def _need_user(req: Request) -> str:
    from .main import need_user
    return need_user(req)


def _ip(req: Request) -> str:
    from .main import ip_of
    return ip_of(req)


def _key_from_req(req: Request) -> tuple[str, int]:
    """Supports both Anthropic `x-api-key: sk-stp-...` and `Authorization: Bearer sk-stp-...`."""
    tok = (req.headers.get("x-api-key") or "").strip()
    if not tok:
        h = req.headers.get("authorization", "")
        tok = h.removeprefix("Bearer ").strip()
    if not tok.startswith("sk-stp-"):
        raise HTTPException(401, "Missing Stipend API key (x-api-key or Authorization: Bearer sk-stp-...).")
    r = db.one("select id, addr from api_keys where hash=%s", hashlib.sha256(tok.encode()).hexdigest())
    if not r:
        raise HTTPException(401, "Unknown API key.")
    return r["addr"], r["id"]


# ---------- Burn-to-Compute (Updates 3 & 11) ----------

def stipend_price_usd() -> Decimal:
    mkt = drops.market() or {}
    px = mkt.get("priceUsd")
    if px and float(px) > 0:
        return Decimal(str(px))
    return Decimal("0.000025")


def burn_credit_usd_micro(token_wei: int) -> int:
    tokens = Decimal(token_wei) / Decimal(10**18)
    usd = tokens * stipend_price_usd() * Decimal(BURN_BONUS_BPS) / Decimal(10_000)
    # Per-burn epoch safety cap ($500 max per single tx auto-credit)
    return min(int(usd * Decimal(1_000_000)), 500_000_000)


def settle_burn_proof(tx_hash: str, expected_addr: str) -> dict | None:
    """Immediately verify a BurnCredit.CreditsBurned tx on Elysium for x402 agent auto-refill."""
    bc = burn_credit()
    if not bc or not tx_hash or not tx_hash.startswith("0x") or len(tx_hash) != 66:
        return None
    try:
        rc = ely.eth.get_transaction_receipt(tx_hash)
    except Exception:
        return None
    if not rc or rc.status != 1:
        return None
    credited = 0
    for lg in bc.events.CreditsBurned().process_receipt(rc):
        user = lg["args"]["user"].lower()
        if expected_addr and user != expected_addr.lower():
            continue
        amt = int(lg["args"]["tokenAmount"])
        bid = int(lg["args"]["burnId"])
        ref = f"{tx_hash.lower()}:{lg['logIndex']}"
        usd_m = burn_credit_usd_micro(amt)
        at = datetime.now(timezone.utc)
        with db.tx() as c:
            c.execute(
                """insert into chain_events(ref,block,tx,kind,addr,data,at)
                   values(%s,%s,%s,'CreditsBurned',%s,%s,%s) on conflict do nothing""",
                (ref, rc.blockNumber, tx_hash.lower(), user,
                 json.dumps({"burnId": str(bid), "tokenAmount": str(amt), "usd_micro": str(usd_m)}), at),
            )
            ins = c.execute(
                """insert into ledger(addr,kind,usd_micro,ref,meta,at)
                   values(%s,'burn_credit',%s,%s,%s,%s) on conflict do nothing returning id""",
                (user, usd_m, ref, json.dumps({"tokens": str(amt), "burnId": bid, "tx": tx_hash.lower(), "bonusBps": BURN_BONUS_BPS}), at),
            ).fetchone()
            if ins:
                credited += usd_m
    if credited > 0:
        flags.clear_balance_cache(expected_addr)
    return {"tx": tx_hash, "creditedUsd": credited / 1e6}


@router.get("/burn/stats")
def burn_stats():
    bc = burn_credit()
    total_burned = "0"
    burn_count = 0
    if bc:
        try:
            tb, cnt = multicall([bc.functions.totalBurned(), bc.functions.burnCount()])
            total_burned = str(tb or 0)
            burn_count = int(cnt or 0)
        except Exception:
            pass
    px = float(stipend_price_usd())
    recent = db.all_("select addr, tx, data, at from chain_events where kind='CreditsBurned' order by at desc limit 15")
    return {
        "configured": bool(bc),
        "address": BURN_CREDIT,
        "token": STIPEND_TOKEN,
        "bonusBps": BURN_BONUS_BPS,
        "priceUsd": px,
        "effectivePriceUsd": px * BURN_BONUS_BPS / 10_000,
        "totalBurned": total_burned,
        "burnCount": burn_count,
        "recent": [{
            "addr": r["addr"], "tx": r["tx"], "tokens": r["data"].get("tokenAmount"),
            "usd": int(r["data"].get("usd_micro") or 0) / 1e6, "at": r["at"].isoformat(),
        } for r in recent],
    }


@router.get("/burn/quote")
def burn_quote(tokens: float):
    if tokens <= 0:
        raise HTTPException(400, "Enter a positive $STIPEND amount.")
    px = float(stipend_price_usd())
    spot = tokens * px
    credits = spot * (BURN_BONUS_BPS / 10_000)
    return {"tokens": tokens, "priceUsd": px, "spotUsd": spot, "bonusBps": BURN_BONUS_BPS,
            "creditsUsd": credits, "burnCredit": BURN_CREDIT, "token": STIPEND_TOKEN}


# ---------- $STIPEND Staking Vault (Update 4) ----------

@router.get("/stake")
def stake_state(addr: str | None = None):
    sv = stake_vault()
    if not sv:
        return {"configured": False}
    px_hype = float(hype_usd())
    px_tok = float(stipend_price_usd())
    calls = [sv.functions.totalStaked(), sv.functions.totalWeight(),
             sv.functions.totalRewardsDistributed(), sv.functions.undistributedHype()]
    ca = Web3.to_checksum_address(addr) if (addr and Web3.is_address(addr)) else None
    if ca:
        calls += [sv.functions.stakedBalance(ca), sv.functions.userWeight(ca),
                  sv.functions.pendingReward(ca), sv.functions.advanceMultiplierBps(ca)]
    vals = multicall(calls)
    total_staked = int(vals[0] or 0)
    total_weight = int(vals[1] or 0)
    total_dist = int(vals[2] or 0)
    undist = int(vals[3] or 0)
    out = {
        "configured": True,
        "address": STAKE_VAULT,
        "token": STIPEND_TOKEN,
        "totalStaked": str(total_staked),
        "totalStakedUsd": (total_staked / 1e18) * px_tok,
        "totalWeight": str(total_weight),
        "totalRewardsDistributedHype": str(total_dist),
        "totalRewardsDistributedUsd": (total_dist / 1e18) * px_hype,
        "undistributedHype": str(undist),
        "tiers": [
            {"tier": 0, "days": 7, "mult": "1.0x", "multBps": 100},
            {"tier": 1, "days": 30, "mult": "1.5x", "multBps": 150},
            {"tier": 2, "days": 90, "mult": "2.5x", "multBps": 250},
        ],
    }
    if ca:
        pos_raw = []
        try:
            pos_raw = sv.functions.positionsOf(ca).call()
        except Exception:
            pass
        positions = [{
            "id": i, "amount": str(p[0]), "weight": str(p[1]),
            "unlockAt": int(p[2]), "tier": int(p[3]), "active": bool(p[4]),
        } for i, p in enumerate(pos_raw) if p[4]]
        pend = int(vals[6] or 0)
        out["user"] = {
            "staked": str(vals[4] or 0),
            "weight": str(vals[5] or 0),
            "pendingHype": str(pend),
            "pendingUsd": (pend / 1e18) * px_hype,
            "advanceMultiplierBps": int(vals[7] or 100),
            "positions": positions,
        }
    return out


# ---------- Native Anthropic Messages API for Claude Code (Update 5) ----------

def _anthropic_to_openai_messages(body: dict) -> list[dict]:
    msgs = []
    sys_prompt = body.get("system")
    if isinstance(sys_prompt, str) and sys_prompt:
        msgs.append({"role": "system", "content": sys_prompt})
    elif isinstance(sys_prompt, list):
        txt = "\n".join(b.get("text", "") for b in sys_prompt if isinstance(b, dict) and b.get("type") == "text")
        if txt:
            msgs.append({"role": "system", "content": txt})
    for m in body.get("messages") or []:
        role = m.get("role", "user")
        content = m.get("content")
        if isinstance(content, list):
            parts = []
            for blk in content:
                if isinstance(blk, dict):
                    if blk.get("type") == "text":
                        parts.append(blk.get("text", ""))
                    elif blk.get("type") == "tool_result":
                        parts.append(str(blk.get("content", "")))
            content = "\n".join(p for p in parts if p)
        msgs.append({"role": role, "content": str(content or "")})
    return msgs


@router.post("/v1/messages")
def anthropic_messages(body: dict, req: Request):
    """Anthropic Messages API compatible endpoint so Claude Code runs directly on Stipend credits."""
    addr, kid = _key_from_req(req)
    req_model = str(body.get("model") or "auto").strip()
    mapped = ANTHROPIC_MODEL_MAP.get(req_model, req_model if "/" in req_model or req_model == "auto" else AUTO_FRONTIER_MODEL)
    oa_body = {
        "model": mapped,
        "messages": _anthropic_to_openai_messages(body),
        "max_tokens": int(body.get("max_tokens") or 4096),
        "stream": bool(body.get("stream")),
    }
    if body.get("temperature") is not None:
        oa_body["temperature"] = body["temperature"]
    if body.get("stop_sequences"):
        oa_body["stop"] = body["stop_sequences"]

    proof = req.headers.get("x-payment-proof")
    is_stream, res = gateway.run(oa_body, addr, key_id=kid, source="anthropic", ip=_ip(req), payment_proof=proof)
    msg_id = "msg_" + secrets.token_hex(12)

    if not is_stream:
        text = ((res.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        u = res.get("usage") or {}
        return {
            "id": msg_id,
            "type": "message",
            "role": "assistant",
            "model": u.get("routed_model") or mapped,
            "content": [{"type": "text", "text": text}],
            "stop_reason": "end_turn",
            "stop_sequence": None,
            "usage": {
                "input_tokens": int(u.get("prompt_tokens") or 0),
                "output_tokens": int(u.get("completion_tokens") or 0),
                "cache_read_input_tokens": int(u.get("cached_tokens") or 0),
            },
            "stipend": {
                "cost_usd": u.get("cost_usd"), "saved_usd": u.get("saved_usd"),
                "markup_bps": u.get("markup_bps"), "free_stipend": u.get("free_stipend", False),
            },
        }

    def anth_sse():
        yield f"event: message_start\ndata: {json.dumps({'type':'message_start','message':{'id':msg_id,'type':'message','role':'assistant','content':[],'model':mapped,'stop_reason':None,'usage':{'input_tokens':0,'output_tokens':0}}})}\n\n"
        yield f"event: content_block_start\ndata: {json.dumps({'type':'content_block_start','index':0,'content_block':{'type':'text','text':''}})}\n\n"
        tout = 0
        for chunk in res:
            if not chunk.startswith("data: "):
                continue
            raw = chunk[6:].strip()
            if raw == "[DONE]":
                continue
            try:
                j = json.loads(raw)
            except Exception:
                continue
            delta = (((j.get("choices") or [{}])[0].get("delta") or {}).get("content")) or ""
            if delta:
                yield f"event: content_block_delta\ndata: {json.dumps({'type':'content_block_delta','index':0,'delta':{'type':'text_delta','text':delta}})}\n\n"
            if j.get("usage"):
                tout = int(j["usage"].get("completion_tokens") or tout)
        yield f"event: content_block_stop\ndata: {json.dumps({'type':'content_block_stop','index':0})}\n\n"
        yield f"event: message_delta\ndata: {json.dumps({'type':'message_delta','delta':{'stop_reason':'end_turn','stop_sequence':None},'usage':{'output_tokens':tout}})}\n\n"
        yield f"event: message_stop\ndata: {json.dumps({'type':'message_stop'})}\n\n"

    return StreamingResponse(anth_sse(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---------- Webhook Test (Update 10) ----------

@router.post("/keys/{kid}/test-webhook")
def test_webhook(kid: int, addr: str = Depends(_need_user)):
    k = db.one("select name, webhook_url from api_keys where id=%s and addr=%s", kid, addr)
    if not k or not k["webhook_url"]:
        raise HTTPException(400, "No webhook URL configured on this key.")
    url = k["webhook_url"]
    if not (url.startswith("https://") or url.startswith("http://")):
        raise HTTPException(400, "Webhook URL must start with https:// or http://.")
    payload = {"event": "test", "key": k["name"], "message": f"Stipend alert webhook connected for key '{k['name']}'."}
    if "discord.com/api/webhooks" in url:
        payload = {"content": f"**Stipend Alert**: {payload['message']}"}
    try:
        r = httpx.post(url, json=payload, timeout=8)
        return {"ok": r.status_code < 400, "status": r.status_code}
    except Exception as e:
        raise HTTPException(502, f"Webhook failed: {str(e)[:120]}")


# ---------- Sponsor Credit Marketplace (Update 12) ----------

@router.get("/credit/requests")
def credit_requests():
    rows = db.all_("select * from credit_requests order by status='open' desc, id desc limit 40")
    cp = credit_pool()
    out = []
    for r in rows:
        score = {"repaidCount": 0, "defaultCount": 0, "scoreBps": 5000}
        if cp:
            try:
                rc, _rh, dc, sb = cp.functions.creditScore(Web3.to_checksum_address(r["borrower"])).call()
                score = {"repaidCount": int(rc), "defaultCount": int(dc), "scoreBps": int(sb)}
            except Exception:
                pass
        out.append({
            "id": r["id"], "borrower": r["borrower"], "amountHype": float(r["amount_hype"]),
            "feeBps": r["fee_bps"], "periodDays": r["period_days"], "purpose": r["purpose"],
            "status": r["status"], "lineId": r["line_id"], "created": r["created"].isoformat(),
            "score": score,
        })
    return {"requests": out, "sponsorBoostMinStake": SPONSOR_BOOST_STAKE_MIN, "baseShareBps": 2500, "boostShareBps": 4000}


@router.post("/credit/requests")
def credit_request_new(body: dict, addr: str = Depends(_need_user)):
    amt = Decimal(str(body.get("amountHype") or "0"))
    if amt <= 0 or amt > 500:
        raise HTTPException(400, "Amount must be between 0 and 500 HYPE.")
    fee_bps = max(50, min(int(body.get("feeBps") or 250), 1000))
    days = max(1, min(int(body.get("periodDays") or 14), 90))
    purpose = (body.get("purpose") or "").strip()[:240]
    if not purpose:
        raise HTTPException(400, "Describe what your agent or team will use the compute line for.")
    row = db.one(
        "insert into credit_requests(borrower,amount_hype,fee_bps,period_days,purpose) values(%s,%s,%s,%s,%s) returning id",
        addr, amt, fee_bps, days, purpose,
    )
    return {"id": row["id"], "ok": True}


@router.patch("/credit/requests/{rid}")
def credit_request_fill(rid: int, body: dict, addr: str = Depends(_need_user)):
    r = db.one("select id, borrower from credit_requests where id=%s", rid)
    if not r:
        raise HTTPException(404, "Request not found.")
    st = body.get("status")
    if st == "cancelled" and r["borrower"] != addr:
        raise HTTPException(403, "Only the borrower can cancel.")
    if st in ("funded", "cancelled"):
        db.one("update credit_requests set status=%s, line_id=%s where id=%s returning id",
               st, body.get("lineId"), rid)
    return {"ok": True}


# ---------- Team / DAO Shared Stipend Workspaces (Update 13) ----------

@router.get("/teams")
def teams_list(addr: str = Depends(_need_user)):
    t = flags.tier_of(addr)
    rows = db.all_("""select distinct tm_t.* from teams tm_t
        left join team_members m on m.team_id=tm_t.id
        where tm_t.owner_addr=%s or m.addr=%s order by tm_t.id desc""", addr, addr)
    out = []
    for tm in rows:
        members = db.all_("select addr, role, daily_cap_micro, added from team_members where team_id=%s order by added", tm["id"])
        keys = db.all_("""select id, name, prefix, daily_cap_micro, paused,
            coalesce((select sum(cost_micro) from usage u where u.key_id=api_keys.id and u.at>now()-interval '30 days'),0) spent30,
            coalesce((select count(*) from usage u where u.key_id=api_keys.id),0) calls
            from api_keys where team_id=%s order by id desc""", tm["id"])
        out.append({
            "id": tm["id"], "name": tm["name"], "owner": tm["owner_addr"],
            "poolBalanceUsd": db.balance(tm["owner_addr"]) / 1e6,
            "created": tm["created"].isoformat(),
            "members": [{"addr": m["addr"], "role": m["role"],
                         "dailyCapUsd": m["daily_cap_micro"] / 1e6 if m["daily_cap_micro"] is not None else None} for m in members],
            "keys": [{"id": k["id"], "name": k["name"], "prefix": k["prefix"], "paused": k["paused"],
                      "dailyCapUsd": k["daily_cap_micro"] / 1e6 if k["daily_cap_micro"] is not None else None,
                      "spent30": int(k["spent30"]) / 1e6, "calls": k["calls"]} for k in keys],
        })
    return {"teams": out, "eligible": t["teamGate"], "staked": t["stakedHeld"], "requiredStake": TEAM_STAKE_MIN}


@router.post("/teams")
def team_create(body: dict, addr: str = Depends(_need_user)):
    t = flags.tier_of(addr)
    if not t["teamGate"]:
        raise HTTPException(403, f"Stake at least {TEAM_STAKE_MIN:,} $STIPEND on /token to create a Team/DAO workspace.")
    name = (body.get("name") or "").strip()[:50]
    if not name:
        raise HTTPException(400, "Enter a workspace name.")
    row = db.one("insert into teams(name,owner_addr) values(%s,%s) returning id", name, addr)
    db.one("insert into team_members(team_id,addr,role) values(%s,%s,'owner') on conflict do nothing returning team_id", row["id"], addr)
    return {"id": row["id"], "name": name}


@router.post("/teams/{tid}/members")
def team_add_member(tid: int, body: dict, addr: str = Depends(_need_user)):
    tm = db.one("select id from teams where id=%s and owner_addr=%s", tid, addr)
    if not tm:
        raise HTTPException(403, "Only the workspace owner can add members.")
    member = (body.get("addr") or "").strip()
    if not Web3.is_address(member):
        raise HTTPException(400, "Invalid Elysium address.")
    cap = body.get("dailyCapUsd")
    cap_m = int(Decimal(str(cap)) * 1_000_000) if cap not in (None, "") else None
    db.one(
        """insert into team_members(team_id,addr,role,daily_cap_micro) values(%s,%s,'member',%s)
           on conflict(team_id,addr) do update set daily_cap_micro=excluded.daily_cap_micro returning team_id""",
        tid, member.lower(), cap_m,
    )
    return {"ok": True}


@router.delete("/teams/{tid}/members/{maddr}")
def team_remove_member(tid: int, maddr: str, addr: str = Depends(_need_user)):
    tm = db.one("select id from teams where id=%s and owner_addr=%s", tid, addr)
    if not tm:
        raise HTTPException(403, "Only the workspace owner can remove members.")
    db.one("delete from team_members where team_id=%s and addr=%s and role!='owner' returning team_id", tid, maddr.lower())
    return {"ok": True}


@router.post("/teams/{tid}/keys")
def team_new_key(tid: int, body: dict, addr: str = Depends(_need_user)):
    tm = db.one("select id, owner_addr from teams where id=%s and owner_addr=%s", tid, addr)
    if not tm:
        raise HTTPException(403, "Only the workspace owner can issue seat keys.")
    name = (body.get("name") or "seat").strip()[:40]
    cap = body.get("dailyCapUsd")
    cap_m = int(Decimal(str(cap)) * 1_000_000) if cap not in (None, "") else 5_000_000
    tok = "sk-stp-" + secrets.token_urlsafe(30)
    kh = "0x" + Web3.keccak(text="stipend:team:" + tok[:14] + ":" + secrets.token_hex(8)).hex().removeprefix("0x")
    row = db.one(
        """insert into api_keys(addr,name,prefix,hash,daily_cap_micro,key_hash,team_id)
           values(%s,%s,%s,%s,%s,%s,%s) returning id""",
        tm["owner_addr"], name, tok[:14], hashlib.sha256(tok.encode()).hexdigest(), cap_m, kh, tid,
    )
    return {"id": row["id"], "key": tok, "keyHash": kh}


# ---------- Floor Snapshots & Browser Keeper Console (Update 14) ----------

@router.get("/floor/history")
def floor_history():
    rows = db.all_("select hour, reserve_hype, circulating, backing_per_m, total_burned, spot_usd, hype_usd from floor_snapshots order by hour desc limit 168")
    return {"points": [{
        "hour": r["hour"].isoformat(),
        "reserveHype": float(r["reserve_hype"]),
        "circulating": float(r["circulating"]),
        "backingPerM": float(r["backing_per_m"]),
        "totalBurned": float(r["total_burned"]),
        "spotUsd": float(r["spot_usd"]) if r["spot_usd"] is not None else None,
        "hypeUsd": float(r["hype_usd"]) if r["hype_usd"] is not None else None,
    } for r in reversed(rows)]}


@router.get("/keepers")
def keepers_board():
    v = vault()
    o = oracle()
    cp = credit_pool()
    fl = floor_contract()
    rate, rate_at, dropped = o.functions.latest().call() if o else (0, 0, False)
    users = [r["addr"] for r in db.all_("select distinct addr from chain_events where kind='Deposited' limit 60")]
    harvestable = []
    if v and users and not dropped:
        fns = [v.functions.surplusAt(Web3.to_checksum_address(u), rate) for u in users]
        res = multicall(fns)
        for u, sur in zip(users, res):
            if sur and int(sur) > 0:
                harvestable.append({"addr": u, "surplusK": str(sur), "surplusHype": str(int(sur) * rate // 10**18)})
    overdue = []
    now_ts = int(datetime.now(timezone.utc).timestamp())
    if cp:
        nxt = int(cp.functions.nextLineId().call())
        for lid in range(1, min(nxt, 51)):
            ln = cp.functions.lines(lid).call()
            sponsor, borrower, _lim, _col, drawn, fee_due, _fb, _ps, due_at, active = ln
            if active and drawn > 0:
                bounty = min(drawn // 100, 5 * 10**16)
                overdue.append({
                    "id": lid, "sponsor": sponsor.lower(), "borrower": borrower.lower(),
                    "drawnHype": str(drawn), "feeDueHype": str(fee_due),
                    "dueAt": int(due_at), "isOverdue": now_ts > int(due_at),
                    "bountyHype": str(bounty),
                })
    epoch_rem = str(fl.functions.epochRemaining().call()) if fl else "0"
    next_epoch = ((now_ts // 3600) + 1) * 3600
    return {
        "vault": v.address if v else None,
        "creditPool": cp.address if cp else None,
        "rate": str(rate), "rateAt": rate_at, "rateDropped": dropped,
        "harvestable": harvestable,
        "activeCreditLines": overdue,
        "epochRemainingHype": epoch_rem,
        "nextEpochAt": next_epoch,
    }


# ---------- Interactive Merkle Receipt Verifier (Update 15) ----------

def _merkle_proof(leaves: list[bytes], target_idx: int) -> tuple[str, list[str]]:
    layer = [Web3.keccak(x) for x in leaves]
    proof: list[str] = []
    idx = target_idx
    while len(layer) > 1:
        sib_idx = idx + 1 if idx % 2 == 0 else idx - 1
        sib = layer[sib_idx] if sib_idx < len(layer) else layer[idx]
        proof.append("0x" + sib.hex())
        nxt = []
        for i in range(0, len(layer), 2):
            a = layer[i]
            b = layer[i + 1] if i + 1 < len(layer) else a
            nxt.append(Web3.keccak(min(a, b) + max(a, b)))
        layer = nxt
        idx //= 2
    return "0x" + layer[0].hex(), proof


@router.get("/verify/recent")
def verify_recent():
    rows = db.all_("select id, addr, kind, usd_micro, ref, at from ledger order by id desc limit 25")
    return {"rows": [{
        "id": r["id"], "addr": r["addr"], "kind": r["kind"],
        "usd": r["usd_micro"] / 1e6, "ref": r["ref"], "at": r["at"].isoformat(),
    } for r in rows]}


@router.get("/verify/{ledger_id}")
def verify_receipt(ledger_id: int):
    row = db.one("select id, addr, kind, usd_micro, ref, meta, at from ledger where id=%s", ledger_id)
    if not row:
        raise HTTPException(404, "Ledger entry not found.")
    hour = row["at"].astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    nxt = hour + timedelta(hours=1)
    hour_rows = db.all_("select id, addr, kind, usd_micro, ref from ledger where at>=%s and at<%s order by id", hour, nxt)
    leaves = [f"{r['id']}|{r['addr']}|{r['kind']}|{r['usd_micro']}|{r['ref']}".encode() for r in hour_rows]
    idx = next((i for i, r in enumerate(hour_rows) if r["id"] == ledger_id), None)
    if idx is None:
        raise HTTPException(404, "Entry missing from hour window.")
    root, proof = _merkle_proof(leaves, idx)
    anchor = db.one("select root, rows, tx from anchors where hour=%s", hour)
    leaf_str = leaves[idx].decode()
    leaf_hash = "0x" + Web3.keccak(leaves[idx]).hex()
    return {
        "id": row["id"], "addr": row["addr"], "kind": row["kind"],
        "usd": row["usd_micro"] / 1e6, "ref": row["ref"], "at": row["at"].isoformat(),
        "hour": hour.isoformat(), "hourTimestamp": int(hour.timestamp()),
        "leaf": leaf_str, "leafHash": leaf_hash, "index": idx, "totalLeaves": len(leaves),
        "proof": proof, "computedRoot": root,
        "anchored": bool(anchor and anchor["tx"]),
        "anchorTx": anchor["tx"] if anchor else None,
        "anchoredRoot": anchor["root"] if anchor else None,
        "matchesAnchor": bool(anchor and anchor["root"].lower() == root.lower()),
    }
