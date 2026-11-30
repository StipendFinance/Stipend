import hashlib
import json
import secrets
import time
from datetime import datetime, timezone
from decimal import Decimal

from eth_account import Account
from eth_account.messages import encode_defunct
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from web3 import Web3

from . import db, drops, flags, gateway, pro, wave2
from .chain import credit_pool, ely, floor_contract, hype_usd, khype, mandate_registry, oracle, vault
from .config import (BURN_BONUS_BPS, BURN_CREDIT, CHAIN_ID, CREDIT_POOL, EXPLORER, FLOOR, KHYPE,
                     MANDATE_REGISTRY, MARKUP_BPS, ORACLE, PRACTICE_DAILY_MICRO, PRACTICE_MODEL,
                     PRACTICE_PER_IP_MICRO, PUBLIC_ORIGIN, STAKE_VAULT, STIPEND_TOKEN,
                     USER_SHARE_BPS, VAULT)

app = FastAPI(docs_url="/api/docs", openapi_url="/api/openapi.json")
app.include_router(drops.router)
app.include_router(pro.router)
app.include_router(wave2.router)
COOKIE = "stp_session"


@app.on_event("startup")
def _start():
    db.init()


@app.exception_handler(gateway.GatewayError)
def _gw(_req, e: gateway.GatewayError):
    headers = {}
    body = {"error": {"message": e.msg}}
    if e.status == 402:
        headers["X-Payment-Required"] = "x402"
        headers["X-Stipend-X402-Chain"] = str(CHAIN_ID)
        headers["X-Stipend-X402-Vault"] = VAULT or ""
        headers["X-Stipend-X402-CreditPool"] = CREDIT_POOL or ""
        headers["X-Stipend-X402-BurnCredit"] = BURN_CREDIT or ""
        headers["X-Stipend-X402-Token"] = STIPEND_TOKEN or ""
        body["x402"] = {
            "scheme": "stipend-elysium-v1",
            "chainId": CHAIN_ID,
            "vault": VAULT,
            "creditPool": CREDIT_POOL,
            "burnCredit": BURN_CREDIT,
            "stipendToken": STIPEND_TOKEN,
            "burnBonusBps": BURN_BONUS_BPS,
            **e.extra,
        }
    return JSONResponse(body, status_code=e.status, headers=headers)


def ip_of(req: Request) -> str:
    return req.headers.get("cf-connecting-ip") or (req.client.host if req.client else "?")


# ---------- auth ----------

def session_addr(req: Request) -> str | None:
    tok = req.cookies.get(COOKIE)
    if not tok:
        return None
    r = db.one("select addr from sessions where token=%s and expires>now()", hashlib.sha256(tok.encode()).hexdigest())
    return r["addr"] if r else None


def need_user(req: Request) -> str:
    a = session_addr(req)
    if not a:
        raise HTTPException(401, "Sign in with your wallet first.")
    return a


def key_user(req: Request) -> tuple[str, int]:
    h = req.headers.get("authorization", "")
    tok = h.removeprefix("Bearer ").strip()
    if not tok.startswith("sk-stp-"):
        raise HTTPException(401, "Missing API key (Authorization: Bearer sk-stp-...).")
    r = db.one("select id, addr from api_keys where hash=%s", hashlib.sha256(tok.encode()).hexdigest())
    if not r:
        raise HTTPException(401, "Unknown API key.")
    return r["addr"], r["id"]


@app.get("/api/auth/nonce")
def nonce(addr: str):
    if not Web3.is_address(addr):
        raise HTTPException(400, "bad address")
    n = secrets.token_hex(12)
    db.one("insert into nonces(nonce) values(%s) returning nonce", n)
    issued = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    host = PUBLIC_ORIGIN.split("//")[-1]
    msg = (f"{host} wants you to sign in with your wallet.\n\n"
           f"Address: {Web3.to_checksum_address(addr)}\nChain: Elysium ({CHAIN_ID})\n"
           f"Nonce: {n}\nIssued: {issued}\n\nSigning is free and moves no funds.")
    return {"message": msg}


@app.post("/api/auth/verify")
def verify(body: dict, resp: Response):
    msg, sig = body.get("message", ""), body.get("signature", "")
    try:
        lines = dict(l.split(": ", 1) for l in msg.split("\n") if ": " in l)
        n, addr = lines["Nonce"], lines["Address"]
        rec = Account.recover_message(encode_defunct(text=msg), signature=sig)
    except Exception:
        raise HTTPException(400, "Could not read the signature.")
    if rec.lower() != addr.lower():
        raise HTTPException(401, "Signature does not match the address.")
    used = db.one("delete from nonces where nonce=%s and created>now()-interval '15 minutes' returning nonce", n)
    if not used:
        raise HTTPException(401, "Sign-in request expired. Try again.")
    tok = secrets.token_urlsafe(32)
    db.one("insert into sessions(token,addr,expires) values(%s,%s,now()+interval '30 days') returning token",
           hashlib.sha256(tok.encode()).hexdigest(), addr.lower())
    resp.set_cookie(COOKIE, tok, max_age=30 * 86400, httponly=True, secure=True, samesite="lax", path="/")
    return {"addr": addr.lower()}


@app.post("/api/auth/logout")
def logout(req: Request, resp: Response):
    tok = req.cookies.get(COOKIE)
    if tok:
        db.one("delete from sessions where token=%s returning token", hashlib.sha256(tok.encode()).hexdigest())
    resp.delete_cookie(COOKIE, path="/")
    return {"ok": True}


# ---------- public ----------

@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/config")
def config():
    return {"chainId": CHAIN_ID, "rpc": "https://rpc.elysium.kinetiq.xyz", "explorer": EXPLORER,
            "vault": VAULT, "oracle": ORACLE, "floor": FLOOR, "creditPool": CREDIT_POOL,
            "mandateRegistry": MANDATE_REGISTRY, "burnCredit": BURN_CREDIT, "stakeVault": STAKE_VAULT,
            "khype": KHYPE, "userShareBps": USER_SHARE_BPS,
            "markupBps": MARKUP_BPS, "burnBonusBps": BURN_BONUS_BPS, "practiceModel": PRACTICE_MODEL,
            "token": flags.token(), "ticker": flags.ticker(),
            "drops": {k: v for k, v in flags.drops().items()}, "changelog": flags.changelog()}


_stats = {"at": 0.0, "v": None}


@app.get("/api/stats")
def stats():
    if _stats["v"] and time.time() - _stats["at"] < 20:
        return _stats["v"]
    out = {"hypeUsd": float(hype_usd()), "block": ely.eth.block_number}
    if VAULT:
        v = vault()
        rate, at, dropped = oracle().functions.latest().call()
        out.update(totalK=str(v.functions.totalK().call()), harvestedHype=str(v.functions.totalHarvestedHype().call()),
                   advancedHype=str(v.functions.totalAdvancedHype().call()), rate=str(rate), rateAt=at,
                   rateDropped=dropped, paused=v.functions.paused().call(),
                   userCap=str(v.functions.userCap().call()), totalCap=str(v.functions.totalCap().call()),
                   maxAdvanceBps=v.functions.maxAdvanceBps().call())
    if FLOOR:
        fl = floor_contract()
        bal = ely.eth.get_balance(Web3.to_checksum_address(FLOOR))
        out.update(
            floorReserveHype=str(bal),
            floorTokenBound=bool(fl.functions.tokenBound().call()),
            floorEpochRemainingHype=str(fl.functions.epochRemaining().call()),
        )
    if CREDIT_POOL:
        cp = credit_pool()
        out.update(
            creditCollateralHype=str(cp.functions.totalCollateral().call()),
            creditDrawnHype=str(cp.functions.totalDrawn().call()),
            creditRepaidHype=str(cp.functions.totalRepaid().call()),
            creditLinesTotal=int(cp.functions.nextLineId().call()) - 1,
        )
    if MANDATE_REGISTRY:
        mr = mandate_registry()
        out.update(mandatesAnchored=int(mr.functions.totalAnchored().call()))

    r = db.one("""select
        (select count(distinct addr) from chain_events where kind='Deposited') depositors,
        (select coalesce(sum(usd_micro),0) from ledger where kind in ('yield','advance','credit_draw')) earned,
        (select coalesce(-sum(usd_micro),0) from ledger where kind='usage') spent,
        (select count(*) from usage) requests,
        (select coalesce(sum(tokens_in+tokens_out),0) from usage) tokens,
        (select count(*) from usage where at>now()-interval '1 day') requests24,
        (select coalesce(sum(saved_micro),0) from usage) saved_micro,
        (select count(*) from usage where escrow_status='refunded') refunded_calls,
        (select max(at) from chain_events where kind='Harvested') last_harvest""")
    out.update(depositors=r["depositors"], earnedUsd=int(r["earned"]) / 1e6, spentUsd=int(r["spent"]) / 1e6,
               requests=r["requests"], tokens=int(r["tokens"]), requests24=r["requests24"],
               savedUsd=int(r["saved_micro"]) / 1e6, refundedCalls=int(r["refunded_calls"]),
               lastHarvest=r["last_harvest"].isoformat() if r["last_harvest"] else None)
    _stats.update(at=time.time(), v=out)
    return out


_floor = {"at": 0.0, "v": None}


@app.get("/api/floor")
def floor_state():
    if not FLOOR:
        return {"configured": False}
    if _floor["v"] and time.time() - _floor["at"] < 15:
        return _floor["v"]
    from .chain import eth_balance_fn, multicall
    f = floor_contract().functions
    keys = ["bal", "redeem", "cap", "epoch", "bound", "token", "backing", "dep", "red", "burn"]
    try:
        vals = multicall([eth_balance_fn(FLOOR), f.REDEEM_BPS(), f.EPOCH_CAP_BPS(), f.epochRemaining(),
                          f.tokenBound(), f.token(), f.backingPerToken(), f.totalDeposited(),
                          f.totalRedeemedHype(), f.totalBurnedTokens()])
    except Exception:
        if _floor["v"]:
            return _floor["v"]
        raise
    r = dict(zip(keys, vals))
    r["px"] = hype_usd()
    bound = bool(r["bound"])
    out = {
        "configured": True,
        "address": FLOOR,
        "reserveHype": str(r["bal"]),
        "reserveUsd": float(Decimal(r["bal"]) / Decimal(10**18) * r["px"]),
        "redeemBps": int(r["redeem"]),
        "epochCapBps": int(r["cap"]),
        "epochRemainingHype": str(r["epoch"]),
        "tokenBound": bound,
        "token": r["token"] if bound else None,
        "backingPerToken": str(r["backing"]) if bound else "0",
        "totalDepositedHype": str(r["dep"]),
        "totalRedeemedHype": str(r["red"]),
        "totalBurnedTokens": str(r["burn"]),
    }
    _floor.update(at=time.time(), v=out)
    return out


@app.get("/api/credit")
def credit_state(addr: str | None = None):
    if not CREDIT_POOL:
        return {"configured": False, "lines": []}
    cp = credit_pool()
    nxt = int(cp.functions.nextLineId().call())
    lines = []
    for lid in range(1, min(nxt, 51)):
        sponsor, borrower, limit_h, col, drawn, fee_due, fee_bps, period_sec, due_at, active = cp.functions.lines(lid).call()
        rep_c, rep_h, def_c, score_bps = cp.functions.creditScore(borrower).call()
        lines.append({
            "id": lid,
            "sponsor": sponsor.lower(),
            "borrower": borrower.lower(),
            "limitHype": str(limit_h),
            "collateralHype": str(col),
            "drawnHype": str(drawn),
            "feeDueHype": str(fee_due),
            "feeBps": int(fee_bps),
            "periodSec": int(period_sec),
            "dueAt": int(due_at),
            "active": bool(active),
            "borrowerScore": {"repaidCount": int(rep_c), "repaidHype": str(rep_h), "defaultCount": int(def_c), "scoreBps": int(score_bps)},
        })
    my_score = None
    if addr and Web3.is_address(addr):
        rep_c, rep_h, def_c, score_bps = cp.functions.creditScore(Web3.to_checksum_address(addr)).call()
        my_score = {"repaidCount": int(rep_c), "repaidHype": str(rep_h), "defaultCount": int(def_c), "scoreBps": int(score_bps)}
    return {
        "configured": True,
        "address": CREDIT_POOL,
        "totalCollateralHype": str(cp.functions.totalCollateral().call()),
        "totalDrawnHype": str(cp.functions.totalDrawn().call()),
        "totalRepaidHype": str(cp.functions.totalRepaid().call()),
        "totalFeesToTreasuryHype": str(cp.functions.totalFeesToTreasury().call()),
        "lines": lines,
        "score": my_score,
    }


@app.get("/api/ledger")
def ledger(limit: int = 50):
    limit = max(1, min(limit, 200))
    ev = db.all_("select kind, addr, tx, block, data, at from chain_events order by at desc, ref desc limit %s", limit)
    rates = db.all_("select rate, tx, at from rate_posts order by id desc limit 24")
    anchors = db.all_("select hour, root, rows, tx from anchors order by hour desc limit 24")
    return {"events": [{**e, "at": e["at"].isoformat()} for e in ev],
            "rates": [{"rate": str(r["rate"]), "tx": r["tx"], "at": r["at"].isoformat()} for r in rates],
            "anchors": [{**a, "hour": a["hour"].isoformat()} for a in anchors]}


@app.get("/api/models")
def models_list():
    return {"data": gateway.featured(), "markupBps": MARKUP_BPS}


@app.post("/api/x402/quote")
def x402_quote(body: dict):
    """Returns a machine-readable x402 metered inference quote for autonomous agents."""
    msgs = body.get("messages") or [{"role": "user", "content": "quote"}]
    mid, routed_from, _ = gateway.resolve_model(body.get("model") or "auto", msgs)
    model = gateway.models().get(mid)
    if not model:
        raise HTTPException(400, f"Unknown model: {mid}")
    hold, mt = gateway.estimate_max(model, {**body, "messages": msgs})
    px = float(pro.stipend_price_usd())
    burn_tokens = round((hold / 1e6) / (px * (BURN_BONUS_BPS / 10_000)) * 1.02, 2) if px > 0 else None
    return {
        "scheme": "stipend-elysium-v1",
        "chainId": CHAIN_ID,
        "vault": VAULT,
        "creditPool": CREDIT_POOL,
        "mandateRegistry": MANDATE_REGISTRY,
        "burnCredit": BURN_CREDIT,
        "stipendToken": STIPEND_TOKEN,
        "burnBonusBps": BURN_BONUS_BPS,
        "suggestedBurnTokens": burn_tokens,
        "model": mid,
        "routedFrom": routed_from,
        "maxTokens": mt,
        "maxHoldUsd": hold / 1e6,
        "maxHoldMicro": hold,
        "markupBps": MARKUP_BPS,
    }


# ---------- account ----------

@app.get("/api/me")
def me(req: Request):
    addr = session_addr(req)
    if not addr:
        return {"addr": None}
    out = {"addr": addr, "balanceUsd": db.balance(addr) / 1e6}
    t = flags.tier_of(addr)
    used_free = db.one("select coalesce(sum(cost_micro),0) s from usage where addr=%s and free_tier_used=true and at>now()-interval '1 day'", addr)["s"]
    cache_saved = db.one("select coalesce(sum(cache_saved_micro),0) s from usage where addr=%s and at>now()-interval '30 days'", addr)["s"]
    out.update(tier=t, freeUsedTodayUsd=int(used_free) / 1e6, cacheSaved30Usd=int(cache_saved) / 1e6)
    if VAULT:
        v = vault()
        ca = Web3.to_checksum_address(addr)
        kb, principal, debt = v.functions.accounts(ca).call()
        out.update(kBal=str(kb), principal=str(principal), debt=str(debt),
                   maxAdvance=str(v.functions.maxAdvance(ca).call()),
                   withdrawable=str(v.functions.withdrawable(ca).call()),
                   wallet=str(khype().functions.balanceOf(ca).call()),
                   allowance=str(khype().functions.allowance(ca, Web3.to_checksum_address(VAULT)).call()),
                   hype=str(ely.eth.get_balance(ca)))
    rows = db.all_("select id, kind, usd_micro, meta, at from ledger where addr=%s order by id desc limit 60", addr)
    out["ledger"] = [{"id": r["id"], "kind": r["kind"], "usd": r["usd_micro"] / 1e6, "meta": r["meta"], "at": r["at"].isoformat()} for r in rows]
    daily = db.all_("""select date_trunc('day', at) d,
        sum(case when usd_micro>0 then usd_micro else 0 end) earned,
        sum(case when usd_micro<0 then -usd_micro else 0 end) spent
        from ledger where addr=%s and at>now()-interval '30 days' group by 1 order by 1""", addr)
    out["daily"] = [{"day": d["d"].date().isoformat(), "earned": int(d["earned"]) / 1e6, "spent": int(d["spent"]) / 1e6} for d in daily]
    return out


def _micro_or_none(v):
    if v in (None, ""):
        return None
    m = int(Decimal(str(v)) * 1_000_000)
    if m < 0:
        raise HTTPException(400, "Cap cannot be negative.")
    return m


@app.get("/api/keys")
def keys(addr: str = Depends(need_user)):
    rows = db.all_("""select k.id, k.name, k.prefix, k.per_call_cap_micro, k.daily_cap_micro,
        k.monthly_cap_micro, k.allowed_models, k.successor_addr, k.expires_at, k.mandate_tx,
        k.key_hash, k.paused, k.auto_paused_reason, k.routing_policy, k.fallback_models,
        k.cache_ttl_sec, k.max_rpm, k.max_5m_micro, k.webhook_url, k.team_id, k.zdr_only, k.created, k.last_used,
        coalesce((select sum(cost_micro) from usage u where u.key_id=k.id and u.at>now()-interval '1 day'),0) spent24,
        coalesce((select sum(cost_micro) from usage u where u.key_id=k.id and u.at>now()-interval '30 days'),0) spent30,
        coalesce((select sum(cache_saved_micro) from usage u where u.key_id=k.id and u.at>now()-interval '30 days'),0) cache_saved30,
        coalesce((select count(*) from usage u where u.key_id=k.id),0) calls
        from api_keys k where addr=%s order by id desc""", addr)
    return {"data": [{
        "id": r["id"], "name": r["name"], "prefix": r["prefix"],
        "keyHash": r["key_hash"] or ("0x" + Web3.keccak(text=f"stipend:key:{r['id']}").hex().removeprefix("0x")),
        "perCallCapUsd": r["per_call_cap_micro"] / 1e6 if r["per_call_cap_micro"] is not None else None,
        "dailyCapUsd": r["daily_cap_micro"] / 1e6 if r["daily_cap_micro"] is not None else None,
        "monthlyCapUsd": r["monthly_cap_micro"] / 1e6 if r["monthly_cap_micro"] is not None else None,
        "allowedModels": r["allowed_models"] or [],
        "successorAddr": r["successor_addr"],
        "expiresAt": r["expires_at"].isoformat() if r["expires_at"] else None,
        "mandateTx": r["mandate_tx"],
        "routingPolicy": r["routing_policy"] or "balanced",
        "fallbackModels": r["fallback_models"] or [],
        "cacheTtlSec": int(r["cache_ttl_sec"] or 0),
        "maxRpm": r["max_rpm"],
        "max5mUsd": r["max_5m_micro"] / 1e6 if r["max_5m_micro"] is not None else None,
        "webhookUrl": r["webhook_url"],
        "teamId": r["team_id"],
        "zdrOnly": bool(r.get("zdr_only")),
        "autoPausedReason": r["auto_paused_reason"],
        "paused": r["paused"], "created": r["created"].isoformat(),
        "lastUsed": r["last_used"].isoformat() if r["last_used"] else None,
        "spent24": int(r["spent24"]) / 1e6, "spent30": int(r["spent30"]) / 1e6,
        "cacheSaved30": int(r["cache_saved30"]) / 1e6, "calls": r["calls"],
    } for r in rows]}


@app.post("/api/keys")
def key_new(body: dict, addr: str = Depends(need_user)):
    name = (body.get("name") or "key").strip()[:40]
    per_call = _micro_or_none(body.get("perCallCapUsd"))
    daily = _micro_or_none(body.get("dailyCapUsd"))
    monthly = _micro_or_none(body.get("monthlyCapUsd"))
    max_5m = _micro_or_none(body.get("max5mUsd"))
    max_rpm = int(body["maxRpm"]) if body.get("maxRpm") not in (None, "") else None
    cache_ttl = max(0, min(int(body.get("cacheTtlSec") or 0), 86400))
    policy = str(body.get("routingPolicy") or "balanced").lower()
    if policy not in ("economy", "balanced", "frontier", "custom"):
        policy = "balanced"
    fallbacks = body.get("fallbackModels") or []
    webhook = (body.get("webhookUrl") or "").strip()[:300] or None
    allow = body.get("allowedModels") or []
    if not isinstance(allow, list) or len(allow) > 20:
        raise HTTPException(400, "allowedModels must be a list of up to 20 models.")
    succ = (body.get("successorAddr") or "").strip() or None
    if succ and not Web3.is_address(succ):
        raise HTTPException(400, "Invalid successor wallet address.")
    exp = body.get("expiresAt") or None
    tier_info = flags.tier_of(addr)
    max_keys = int(tier_info.get("maxKeys") or 20)
    if db.one("select count(*) n from api_keys where addr=%s", addr)["n"] >= max_keys:
        raise HTTPException(400, f"Up to {max_keys} keys for your tier ({tier_info['tierName']}). Hold more $STIPEND for up to 100 keys.")
    tok = "sk-stp-" + secrets.token_urlsafe(30)
    kh = "0x" + Web3.keccak(text="stipend:mandate:" + tok[:14] + ":" + secrets.token_hex(8)).hex().removeprefix("0x")
    row = db.one(
        """insert into api_keys(addr,name,prefix,hash,per_call_cap_micro,daily_cap_micro,monthly_cap_micro,
           allowed_models,successor_addr,expires_at,key_hash,routing_policy,fallback_models,
           cache_ttl_sec,max_rpm,max_5m_micro,webhook_url,zdr_only)
           values(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id""",
        addr, name, tok[:14], hashlib.sha256(tok.encode()).hexdigest(),
        per_call, daily, monthly, json.dumps(allow), succ.lower() if succ else None, exp, kh,
        policy, json.dumps(fallbacks[:6]), cache_ttl, max_rpm, max_5m, webhook, bool(body.get("zdrOnly")),
    )
    return {"id": row["id"], "key": tok, "keyHash": kh}


@app.patch("/api/keys/{kid}")
def key_edit(kid: int, body: dict, addr: str = Depends(need_user)):
    k = db.one("select id from api_keys where id=%s and addr=%s", kid, addr)
    if not k:
        raise HTTPException(404, "not found")
    if "paused" in body:
        db.one("update api_keys set paused=%s, auto_paused_reason=case when %s then auto_paused_reason else null end where id=%s returning id",
               bool(body["paused"]), bool(body["paused"]), kid)
    if "perCallCapUsd" in body:
        db.one("update api_keys set per_call_cap_micro=%s where id=%s returning id", _micro_or_none(body["perCallCapUsd"]), kid)
    if "dailyCapUsd" in body:
        db.one("update api_keys set daily_cap_micro=%s where id=%s returning id", _micro_or_none(body["dailyCapUsd"]), kid)
    if "monthlyCapUsd" in body:
        db.one("update api_keys set monthly_cap_micro=%s where id=%s returning id", _micro_or_none(body["monthlyCapUsd"]), kid)
    if "allowedModels" in body:
        db.one("update api_keys set allowed_models=%s where id=%s returning id", json.dumps(body["allowedModels"] or []), kid)
    if "mandateTx" in body:
        db.one("update api_keys set mandate_tx=%s where id=%s returning id", str(body["mandateTx"])[:80], kid)
    if "routingPolicy" in body and body["routingPolicy"] in ("economy", "balanced", "frontier", "custom"):
        db.one("update api_keys set routing_policy=%s where id=%s returning id", body["routingPolicy"], kid)
    if "fallbackModels" in body:
        db.one("update api_keys set fallback_models=%s where id=%s returning id", json.dumps((body["fallbackModels"] or [])[:6]), kid)
    if "cacheTtlSec" in body:
        db.one("update api_keys set cache_ttl_sec=%s where id=%s returning id", max(0, min(int(body["cacheTtlSec"] or 0), 86400)), kid)
    if "maxRpm" in body:
        db.one("update api_keys set max_rpm=%s where id=%s returning id", int(body["maxRpm"]) if body["maxRpm"] not in (None, "") else None, kid)
    if "max5mUsd" in body:
        db.one("update api_keys set max_5m_micro=%s where id=%s returning id", _micro_or_none(body["max5mUsd"]), kid)
    if "webhookUrl" in body:
        db.one("update api_keys set webhook_url=%s where id=%s returning id", (body["webhookUrl"] or "").strip()[:300] or None, kid)
    if "zdrOnly" in body:
        db.one("update api_keys set zdr_only=%s where id=%s returning id", bool(body["zdrOnly"]), kid)
    return {"ok": True}


@app.delete("/api/keys/{kid}")
def key_del(kid: int, addr: str = Depends(need_user)):
    db.one("delete from api_keys where id=%s and addr=%s returning id", kid, addr)
    return {"ok": True}


# ---------- chat ----------

def _respond(stream, res):
    if stream:
        return StreamingResponse(res, media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
    return res


@app.post("/api/chat")
def chat(body: dict, req: Request, addr: str = Depends(need_user)):
    body["stream"] = True
    return _respond(*gateway.run(body, addr, source="chat", ip=ip_of(req)))


@app.post("/api/practice/chat")
def practice_chat(body: dict, req: Request):
    body["stream"] = True
    return _respond(*gateway.run(body, None, source="practice", ip=ip_of(req),
                                 practice_limits=(PRACTICE_PER_IP_MICRO, PRACTICE_DAILY_MICRO),
                                 forced_model=PRACTICE_MODEL))


@app.post("/api/v1/chat/completions")
def completions(body: dict, req: Request):
    addr, kid = key_user(req)
    proof = req.headers.get("x-payment-proof")
    is_stream, res = gateway.run(body, addr, key_id=kid, source="api", ip=ip_of(req), payment_proof=proof)
    if is_stream:
        return _respond(True, res)
    u = res.get("usage") or {}
    hdrs = {
        "X-Stipend-Model": str(u.get("routed_model") or ""),
        "X-Stipend-Cost-Usd": f"{float(u.get('cost_usd') or 0):.6f}",
        "X-Stipend-Saved-Usd": f"{float(u.get('saved_usd') or 0):.6f}",
        "X-Stipend-Markup-Bps": str(u.get("markup_bps", MARKUP_BPS)),
        "X-Stipend-Cache-Hit": "1" if u.get("cache_hit") else "0",
        "X-Stipend-Zdr": "verified" if u.get("zdr_verified") else "standard",
    }
    return JSONResponse(res, headers=hdrs)


@app.get("/api/v1/models")
def v1_models():
    return {"object": "list", "data": [{"id": "auto", "object": "model", "owned_by": "stipend"}]
            + [{"id": m, "object": "model", "owned_by": m.split("/")[0]} for m in sorted(gateway.models())]}


@app.get("/api/v1/balance")
def v1_balance(req: Request):
    addr, _ = key_user(req)
    return {"addr": addr, "balanceUsd": db.balance(addr) / 1e6}


# ---------- MCP (streamable HTTP, JSON responses) ----------

MCP_TOOLS = [
    {"name": "ask", "description": "Ask any AI model (or 'auto' for smart cost routing); output-checked escrow auto-refunds failed calls.",
     "inputSchema": {"type": "object", "properties": {
         "prompt": {"type": "string"}, "model": {"type": "string", "description": "OpenRouter model id or 'auto'"},
         "max_tokens": {"type": "integer"}}, "required": ["prompt"]}},
    {"name": "balance", "description": "Credits left on this Stipend key's wallet, in USD.",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "models", "description": "Featured models with prices per million tokens.",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "web_search", "description": "Run a live web search with inline citations paid from Stipend credits.",
     "inputSchema": {"type": "object", "properties": {
         "query": {"type": "string"}, "url": {"type": "string"}}, "required": ["query"]}},
]


@app.post("/api/mcp")
def mcp(body: dict, req: Request):
    rid, method, params = body.get("id"), body.get("method"), body.get("params") or {}

    def ok(result):
        return {"jsonrpc": "2.0", "id": rid, "result": result}

    if method == "initialize":
        return ok({"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                   "serverInfo": {"name": "stipend", "version": "1.1.0"}})
    if method and method.startswith("notifications/"):
        return Response(status_code=202)
    if method == "tools/list":
        return ok({"tools": MCP_TOOLS})
    if method == "tools/call":
        addr, kid = key_user(req)
        name, args = params.get("name"), params.get("arguments") or {}
        try:
            if name == "balance":
                text = f"${db.balance(addr) / 1e6:.4f}"
            elif name == "models":
                text = json.dumps(gateway.featured())
            elif name == "ask":
                _, data = gateway.run({"model": args.get("model") or "auto",
                                       "messages": [{"role": "user", "content": args["prompt"]}],
                                       "max_tokens": args.get("max_tokens") or 2048}, addr, key_id=kid, source="mcp",
                                      ip=ip_of(req))
                text = data["choices"][0]["message"].get("content") or ""
            elif name == "web_search":
                _, data = gateway.run({"model": "auto", "web_search": True,
                                       "messages": [{"role": "user", "content": args["query"]}],
                                       "max_tokens": 1500}, addr, key_id=kid, source="mcp", ip=ip_of(req))
                text = data["choices"][0]["message"].get("content") or ""
            else:
                return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "unknown tool"}}
        except gateway.GatewayError as e:
            return ok({"content": [{"type": "text", "text": e.msg}], "isError": True})
        return ok({"content": [{"type": "text", "text": text}]})
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "method not found"}}
