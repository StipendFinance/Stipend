"""OpenRouter proxy with spend mandates, $STIPEND holder wholesale tiers + free daily frontier
stipend, custom routing & failover chains, prompt/response caching, runaway-agent circuit breakers,
output-checked escrow refunds, and x402 burn-proof instant top-ups."""
import hashlib
import json
import math
import threading
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import httpx

from . import db, flags
from .config import (AUTO_FAST_MODEL, AUTO_FRONTIER_MODEL, BURN_BONUS_BPS, BURN_CREDIT, FEATURED,
                     HOLDER_FREE_GLOBAL_MICRO, MARKUP_BPS, OPENROUTER_KEY, STIPEND_TOKEN)

OR = "https://openrouter.ai/api/v1"
_models = {"at": 0.0, "by_id": {}}
DEFAULT_FAILOVER = [
    "anthropic/claude-sonnet-5.5",
    "openai/gpt-6.2-astra",
    "google/gemini-4-neon",
    "deepseek/deepseek-v4.1-flash",
]


class GatewayError(Exception):
    def __init__(self, status: int, msg: str, extra: dict | None = None):
        self.status, self.msg, self.extra = status, msg, extra or {}


def models() -> dict:
    if time.time() - _models["at"] > 600 or not _models["by_id"]:
        r = httpx.get(f"{OR}/models", timeout=20)
        r.raise_for_status()
        by = {}
        for m in r.json()["data"]:
            p = m.get("pricing") or {}
            try:
                pi, po = Decimal(p.get("prompt") or 0), Decimal(p.get("completion") or 0)
            except Exception:
                continue
            if pi <= 0 and po <= 0:
                continue
            by[m["id"]] = {"id": m["id"], "name": m.get("name", m["id"]), "in": pi, "out": po,
                           "context": m.get("context_length")}
        _models.update(at=time.time(), by_id=by)
    return _models["by_id"]


def featured() -> list[dict]:
    by = models()
    out = []
    for mid in FEATURED:
        m = by.get(mid)
        if m:
            out.append({"id": mid, "name": m["name"], "context": m["context"],
                        "in_per_m": float(m["in"] * 1_000_000 * (10_000 + MARKUP_BPS) / 10_000),
                        "out_per_m": float(m["out"] * 1_000_000 * (10_000 + MARKUP_BPS) / 10_000)})
    return out


def _micro(usd: Decimal, bps: int = MARKUP_BPS) -> int:
    return int(math.ceil(usd * (10_000 + bps) / 10_000 * 1_000_000))


def _fire_webhook(url: str | None, payload: dict):
    if not url or not (url.startswith("https://") or url.startswith("http://")):
        return

    def _go():
        try:
            body = payload
            if "discord.com/api/webhooks" in url:
                body = {"content": f"**Stipend Alert ({payload.get('event')})**: {payload.get('message')}"}
            httpx.post(url, json=body, timeout=5)
        except Exception:
            pass

    threading.Thread(target=_go, daemon=True).start()


def resolve_model(requested: str | None, messages: list[dict], policy: str = "balanced",
                  fallbacks: list[str] | None = None) -> tuple[str, str | None, list[str]]:
    """Returns (chosen_model, routed_from, fallback_chain)."""
    req = (requested or "").strip() or AUTO_FRONTIER_MODEL
    by = models()
    fb = [m for m in (fallbacks or []) if m in by]
    if req != "auto":
        chain = [m for m in fb if m != req]
        return req, None, chain

    pol = (policy or "balanced").lower()
    if pol == "economy":
        chosen = AUTO_FAST_MODEL
        chain = [m for m in (fb or DEFAULT_FAILOVER) if m != chosen]
    elif pol == "frontier":
        chosen = fb[0] if fb else AUTO_FRONTIER_MODEL
        chain = [m for m in (fb[1:] if fb else DEFAULT_FAILOVER) if m != chosen]
    elif pol == "custom" and fb:
        chosen = fb[0]
        chain = fb[1:]
    else:
        parts = []
        for m in messages[-4:]:
            c = m.get("content")
            if isinstance(c, list):
                parts.append(" ".join(str(p.get("text") or "") for p in c if isinstance(p, dict)))
            else:
                parts.append(str(c or ""))
        text = " ".join(parts)
        complex_markers = ("```", "solidity", "audit", "prove", "architecture", "refactor", "debug", "theorem")
        is_complex = len(text) > 500 or any(tok in text.lower() for tok in complex_markers) or len(messages) > 8
        chosen = AUTO_FRONTIER_MODEL if is_complex else AUTO_FAST_MODEL
        chain = [m for m in (fb or DEFAULT_FAILOVER) if m != chosen]

    if chosen not in by:
        chosen = next((m for m in FEATURED if m in by), next(iter(by)))
    return chosen, "auto", chain


def _frontier_reference_cost(tin: int, tout: int, bps: int = MARKUP_BPS) -> int:
    by = models()
    ref = by.get(AUTO_FRONTIER_MODEL)
    if not ref:
        return 0
    return _micro(ref["in"] * tin + ref["out"] * tout, bps)


def estimate_max(model: dict, body: dict, bps: int = MARKUP_BPS) -> tuple[int, int]:
    chars = len(json.dumps(body.get("messages", [])))
    tin = chars // 3 + 50
    mt = int(body.get("max_tokens") or body.get("max_completion_tokens") or 4096)
    mt = max(16, min(mt, 32_000))
    return _micro(model["in"] * tin + model["out"] * mt, bps), mt


def _cost_and_cache(model: dict, usage: dict, bps: int = MARKUP_BPS) -> tuple[int, int, int]:
    """Returns (cost_micro, cached_tokens, cache_saved_micro)."""
    tin = int(usage.get("prompt_tokens") or 0)
    tout = int(usage.get("completion_tokens") or 0)
    details = usage.get("prompt_tokens_details") or {}
    cached = int(details.get("cached_tokens") or usage.get("cache_read_input_tokens") or 0)
    full_cost = _micro(model["in"] * tin + model["out"] * tout, bps)
    if usage.get("cost") is not None:
        actual = _micro(Decimal(str(usage["cost"])), bps)
    elif cached > 0:
        # Upstream cached tokens bill at ~10% of input rate
        bill_in = max(0, tin - cached) + Decimal(cached) * Decimal("0.1")
        actual = _micro(model["in"] * bill_in + model["out"] * tout, bps)
    else:
        actual = full_cost
    saved = max(0, full_cost - actual) if cached > 0 else 0
    return actual, cached, saved


def _cache_digest(addr: str, model_id: str, body: dict) -> str:
    norm = json.dumps({
        "m": model_id,
        "msgs": body.get("messages") or [],
        "t": body.get("temperature", 0),
        "rf": body.get("response_format"),
    }, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(f"{addr}:{norm}".encode()).hexdigest()


def _x402_extra(hold: int, bal: int) -> dict:
    from . import drops
    shortfall = max(0, hold - bal)
    mkt = drops.market() or {}
    px = float(mkt.get("priceUsd") or 0)
    burn_tokens = None
    if px > 0 and shortfall > 0:
        # 110% credit bonus means user needs shortfall / (1.10 * priceUsd) tokens
        burn_tokens = round((shortfall / 1e6) / (px * (BURN_BONUS_BPS / 10_000)) * 1.02, 2)
    return {
        "required_usd_micro": hold,
        "balance_usd_micro": bal,
        "shortfall_usd_micro": shortfall,
        "burnCredit": BURN_CREDIT or None,
        "stipendToken": STIPEND_TOKEN or None,
        "burnBonusBps": BURN_BONUS_BPS,
        "suggestedBurnTokens": burn_tokens,
    }


def open_hold(addr: str | None, key_id, source: str, model_id: str, hold: int, ip: str | None,
              practice_limits: tuple[int, int] | None = None, routed_from: str | None = None,
              markup_bps: int = MARKUP_BPS, tier_info: dict | None = None,
              zdr: bool = False, modality: str = "chat") -> tuple[int, bool, str | None, dict]:
    """Returns (usage_id, free_tier_used, webhook_url, key_cfg)."""
    free_used = False
    webhook_url = None
    key_cfg: dict = {}
    with db.tx() as c:
        if addr:
            c.execute("select pg_advisory_xact_lock(hashtext(%s))", (addr,))
            if key_id is not None:
                k = c.execute(
                    """select id, name, per_call_cap_micro, daily_cap_micro, monthly_cap_micro,
                              allowed_models, expires_at, paused, auto_paused_reason,
                              routing_policy, fallback_models, cache_ttl_sec,
                              max_rpm, max_5m_micro, webhook_url, team_id
                       from api_keys where id=%s""",
                    (key_id,),
                ).fetchone()
                if not k:
                    raise GatewayError(401, "Unknown API key.")
                key_cfg = dict(k)
                webhook_url = k["webhook_url"]
                if k["paused"]:
                    reason = f" ({k['auto_paused_reason']})" if k.get("auto_paused_reason") else ""
                    raise GatewayError(403, f"This key mandate is paused{reason}.")
                if k["expires_at"] and k["expires_at"] <= datetime.now(timezone.utc):
                    raise GatewayError(403, "This key mandate has expired.")
                allow = k["allowed_models"] or []
                if allow and model_id not in allow and (routed_from or "") not in allow:
                    raise GatewayError(403, f"Model {model_id} is outside this key's mandate allowlist.")
                if k["per_call_cap_micro"] is not None and hold > k["per_call_cap_micro"]:
                    raise GatewayError(429, f"Estimated call cost ${hold/1e6:.4f} exceeds per-call mandate cap ${k['per_call_cap_micro']/1e6:.4f}.")
                if k["max_rpm"] is not None:
                    rpm = c.execute(
                        "select count(*) n from usage where key_id=%s and at>now()-interval '1 minute'",
                        (key_id,),
                    ).fetchone()["n"]
                    if rpm >= k["max_rpm"]:
                        raise GatewayError(429, f"Key rate limit reached ({k['max_rpm']} req/min).")
                if k["max_5m_micro"] is not None:
                    sp5 = c.execute(
                        "select coalesce(sum(cost_micro),0) s from usage where key_id=%s and at>now()-interval '5 minutes'",
                        (key_id,),
                    ).fetchone()["s"]
                    if sp5 + hold > k["max_5m_micro"]:
                        reason = f"Circuit breaker: 5m spend exceeded ${k['max_5m_micro']/1e6:.4f}"
                        c.execute("update api_keys set paused=true, auto_paused_reason=%s where id=%s", (reason, key_id))
                        _fire_webhook(webhook_url, {"event": "circuit_breaker", "key": k["name"], "message": reason})
                        raise GatewayError(429, reason + ". Key auto-paused.")
                if k["daily_cap_micro"] is not None:
                    spent = c.execute(
                        "select coalesce(sum(cost_micro),0) s from usage where key_id=%s and at>now()-interval '1 day'",
                        (key_id,),
                    ).fetchone()["s"]
                    if spent + hold > k["daily_cap_micro"]:
                        _fire_webhook(webhook_url, {"event": "daily_cap_100", "key": k["name"], "message": f"Key '{k['name']}' hit its daily cap (${k['daily_cap_micro']/1e6:.2f})."})
                        raise GatewayError(429, "This key reached its daily mandate cap.")
                    if webhook_url and k["daily_cap_micro"] > 0:
                        pct_before = spent / k["daily_cap_micro"]
                        pct_after = (spent + hold) / k["daily_cap_micro"]
                        for th in (0.5, 0.8):
                            if pct_before < th <= pct_after:
                                _fire_webhook(webhook_url, {"event": f"daily_cap_{int(th*100)}", "key": k["name"], "message": f"Key '{k['name']}' crossed {int(th*100)}% of daily cap."})
                if k["monthly_cap_micro"] is not None:
                    spent_m = c.execute(
                        "select coalesce(sum(cost_micro),0) s from usage where key_id=%s and at>now()-interval '30 days'",
                        (key_id,),
                    ).fetchone()["s"]
                    if spent_m + hold > k["monthly_cap_micro"]:
                        raise GatewayError(429, "This key reached its 30-day mandate cap.")

            bal = db.balance(addr, c)
            if bal < hold:
                # Check $STIPEND Holder Free Daily Frontier Stipend (500k+ -> $0.25/day, 2M+ -> $1.00/day)
                free_cap = int((tier_info or {}).get("freeDailyMicro") or 0)
                if free_cap > 0:
                    used_user = c.execute(
                        "select coalesce(sum(cost_micro),0) s from usage where addr=%s and free_tier_used=true and at>now()-interval '1 day'",
                        (addr,),
                    ).fetchone()["s"]
                    used_all = c.execute(
                        "select coalesce(sum(cost_micro),0) s from usage where free_tier_used=true and at>now()-interval '1 day'",
                    ).fetchone()["s"]
                    if used_user + hold <= free_cap and used_all + hold <= HOLDER_FREE_GLOBAL_MICRO:
                        free_used = True
                if not free_used:
                    raise GatewayError(
                        402,
                        f"Not enough credits: balance ${bal/1e6:.4f}, this request may cost up to ${hold/1e6:.4f}.",
                        extra=_x402_extra(hold, bal),
                    )
        else:
            c.execute("select pg_advisory_xact_lock(42)")
            per_ip, total = practice_limits
            s_ip = c.execute("select coalesce(sum(cost_micro),0) s from usage where source='practice' and ip=%s and at>now()-interval '1 day'", (ip,)).fetchone()["s"]
            s_all = c.execute("select coalesce(sum(cost_micro),0) s from usage where source='practice' and at>now()-interval '1 day'").fetchone()["s"]
            if s_ip + hold > per_ip or s_all + hold > total:
                raise GatewayError(429, "The free practice allowance for today is used up. Deposit kHYPE or hold 500k $STIPEND for daily free frontier AI.")
        uid = c.execute(
            """insert into usage(addr,key_id,source,model,cost_micro,ip,routed_from,escrow_status,markup_bps,free_tier_used,zdr_verified,modality)
               values(%s,%s,%s,%s,%s,%s,%s,'held',%s,%s,%s,%s) returning id""",
            (addr, key_id, source, model_id, hold, ip, routed_from, markup_bps, free_used, zdr, modality),
        ).fetchone()["id"]
        if addr and not free_used:
            c.execute(
                "insert into ledger(addr,kind,usd_micro,ref,meta) values(%s,'usage',%s,%s,%s)",
                (addr, -hold, f"usage:{uid}", json.dumps({"model": model_id, "source": source, "pending": True, "routed_from": routed_from})),
            )
        if key_id is not None:
            c.execute("update api_keys set last_used=now() where id=%s", (key_id,))
    return uid, free_used, webhook_url, key_cfg


def settle(uid: int, addr: str | None, model_id: str, cost: int, tin: int, tout: int,
           routed_from: str | None = None, escrow_status: str = "settled", bps: int = MARKUP_BPS,
           cached_tokens: int = 0, cache_saved_micro: int = 0, free_used: bool = False,
           latency_ms: int | None = None) -> int:
    direct = _frontier_reference_cost(tin, tout, bps) if (routed_from == "auto" and escrow_status == "settled" and (tin or tout)) else cost
    saved = max(0, direct - cost) if escrow_status == "settled" else 0
    with db.tx() as c:
        c.execute(
            """update usage set model=%s, cost_micro=%s, tokens_in=%s, tokens_out=%s,
               direct_cost_micro=%s, saved_micro=%s, escrow_status=%s,
               cached_tokens=%s, cache_saved_micro=%s, latency_ms=%s where id=%s""",
            (model_id, cost, tin, tout, direct, saved, escrow_status, cached_tokens, cache_saved_micro, latency_ms, uid),
        )
        if addr and not free_used:
            c.execute(
                "update ledger set usd_micro=%s, meta=%s where ref=%s",
                (-cost, json.dumps({
                    "model": model_id, "in": tin, "out": tout,
                    "saved_micro": saved, "cache_saved_micro": cache_saved_micro,
                    "routed_from": routed_from, "escrow": escrow_status,
                }), f"usage:{uid}"),
            )
    return saved


def _key_routing(key_id) -> tuple[str, list[str], int, bool]:
    if key_id is None:
        return "balanced", [], 0, False
    r = db.one("select routing_policy, fallback_models, cache_ttl_sec, zdr_only from api_keys where id=%s", key_id)
    if not r:
        return "balanced", [], 0, False
    return (r["routing_policy"] or "balanced"), (r["fallback_models"] or []), int(r["cache_ttl_sec"] or 0), bool(r.get("zdr_only"))


def run(body: dict, addr: str | None, key_id=None, source="chat", ip=None, practice_limits=None,
        forced_model=None, payment_proof: str | None = None):
    """Returns (stream: bool, iterator or dict)."""
    if not OPENROUTER_KEY:
        raise GatewayError(503, "Inference is not configured.")
    if not isinstance(body.get("messages"), list) or not body["messages"]:
        raise GatewayError(400, "messages is required")

    # Optional x402 instant burn-proof settlement before opening hold
    if payment_proof and addr:
        from . import pro
        pro.settle_burn_proof(payment_proof, addr)

    tier_info = flags.tier_of(addr) if addr else None
    policy, fallbacks, cache_ttl, key_zdr = _key_routing(key_id)
    zdr = bool(body.get("zdr") or key_zdr)
    web_search = bool(body.get("web_search"))
    modality = "search" if web_search else "chat"
    if body.get("routing_policy") in ("economy", "balanced", "frontier", "custom"):
        policy = body["routing_policy"]
    if policy == "custom" and not (tier_info and tier_info.get("customRouting")):
        policy = "balanced"
        fallbacks = []

    if forced_model:
        mid, routed_from, chain = forced_model, None, []
    else:
        mid, routed_from, chain = resolve_model(body.get("model"), body["messages"], policy=policy, fallbacks=fallbacks)

    model = models().get(mid)
    if not model:
        raise GatewayError(400, f"Unknown or unpriced model: {mid}")

    stream = bool(body.get("stream"))
    bps = flags.markup_for(addr)

    # Exact-response cache check for non-streaming keyed requests with cache_ttl > 0 (never cache ZDR or web search)
    ckey = None
    if addr and not stream and cache_ttl > 0 and not zdr and not web_search:
        ckey = _cache_digest(addr, mid, body)
        hit = db.one("select response from response_cache where cache_key=%s and expires>now()", ckey)
        if hit:
            cached_resp = dict(hit["response"])
            u = dict(cached_resp.get("usage") or {})
            prev_cost = int(round(float(u.get("cost_usd") or 0) * 1e6))
            db.one(
                """insert into usage(addr,key_id,source,model,tokens_in,tokens_out,cost_micro,
                   direct_cost_micro,saved_micro,cache_saved_micro,cache_hit,ip,routed_from,escrow_status,markup_bps,latency_ms)
                   values(%s,%s,%s,%s,%s,%s,0,%s,0,%s,true,%s,%s,'settled',%s,4) returning id""",
                addr, key_id, source, mid, int(u.get("prompt_tokens") or 0), int(u.get("completion_tokens") or 0),
                prev_cost, prev_cost, ip, routed_from, bps,
            )
            u.update(cost_usd=0.0, cache_hit=True, cache_saved_usd=prev_cost / 1e6, routed_model=mid, markup_bps=bps)
            cached_resp["usage"] = u
            return False, cached_resp

    hold, mt = estimate_max(model, body, bps)
    if practice_limits:
        mt = min(mt, 1024)
        hold, _ = estimate_max(model, {**body, "max_tokens": mt}, bps)
    uid, free_used, _wh, _kcfg = open_hold(
        addr, key_id, source, mid, hold, ip, practice_limits,
        routed_from=routed_from, markup_bps=bps, tier_info=tier_info,
        zdr=zdr, modality=modality,
    )
    allowed = {"messages", "temperature", "top_p", "stop", "tools", "tool_choice", "response_format",
               "seed", "presence_penalty", "frequency_penalty", "reasoning"}
    up = {k: v for k, v in body.items() if k in allowed}
    up.update(model=mid, max_tokens=mt, stream=stream, usage={"include": True})
    if zdr:
        up["provider"] = {"zdr": True, "data_collection": "deny"}
    if web_search:
        up["plugins"] = [{"id": "web", "max_results": 5}]
    headers = {"Authorization": f"Bearer {OPENROUTER_KEY}", "HTTP-Referer": "https://stipend.finance",
               "X-Title": "Stipend"}

    candidates = [mid] + [m for m in chain[:3] if m in models()]
    t0 = time.time()

    if not stream:
        last_err = (502, "Upstream model provider failed; escrow refunded.")
        for try_mid in candidates:
            up["model"] = try_mid
            try_model = models()[try_mid]
            try:
                r = httpx.post(f"{OR}/chat/completions", json=up, headers=headers, timeout=300)
                data = r.json()
            except Exception:
                last_err = (502, "Upstream model provider failed; escrow refunded.")
                continue
            if r.status_code in (429, 500, 502, 503, 504):
                last_err = (r.status_code, (data.get("error") or {}).get("message", "Upstream error; trying fallback."))
                continue
            if r.status_code != 200 or "choices" not in data or not data["choices"]:
                settle(uid, addr, try_mid, 0, 0, 0, routed_from=routed_from, escrow_status="refunded", free_used=free_used)
                raise GatewayError(r.status_code if r.status_code >= 400 else 502,
                                   (data.get("error") or {}).get("message", "Upstream error; escrow refunded."))
            msg_obj = data["choices"][0].get("message") or {}
            if not (msg_obj.get("content") or msg_obj.get("tool_calls")):
                last_err = (502, "Empty upstream reply failed output check; escrow refunded.")
                continue
            u = data.get("usage") or {}
            tin, tout = int(u.get("prompt_tokens") or 0), int(u.get("completion_tokens") or 0)
            raw_cost, cached_toks, cache_saved = _cost_and_cache(try_model, u, bps)
            cost = min(raw_cost, hold)
            elapsed_ms = int((time.time() - t0) * 1000)
            saved = settle(uid, addr, try_mid, cost, tin, tout, routed_from=routed_from,
                           escrow_status="settled", bps=bps, cached_tokens=cached_toks,
                           cache_saved_micro=cache_saved, free_used=free_used, latency_ms=elapsed_ms)
            data["usage"] = {k: u.get(k) for k in ("prompt_tokens", "completion_tokens", "total_tokens")}
            data["usage"].update(
                cost_usd=0.0 if free_used else cost / 1e6,
                saved_usd=saved / 1e6,
                cached_tokens=cached_toks,
                cache_saved_usd=cache_saved / 1e6,
                cache_hit=False,
                routed_model=try_mid,
                escrow_checked=True,
                markup_bps=bps,
                free_stipend=free_used,
                zdr_verified=zdr,
                web_search=web_search,
                latency_ms=elapsed_ms,
            )
            if ckey and cache_ttl > 0:
                exp = datetime.now(timezone.utc) + timedelta(seconds=min(cache_ttl, 86400))
                db.one(
                    """insert into response_cache(cache_key,addr,model,response,expires)
                       values(%s,%s,%s,%s,%s)
                       on conflict(cache_key) do update set response=excluded.response, expires=excluded.expires
                       returning cache_key""",
                    ckey, addr, try_mid, json.dumps(data), exp,
                )
            return False, data
        settle(uid, addr, mid, 0, 0, 0, routed_from=routed_from, escrow_status="refunded", free_used=free_used)
        raise GatewayError(last_err[0], last_err[1])

    tin_est = len(json.dumps(up["messages"])) // 3 + 50

    def gen():
        usage = {}
        ok = False
        out_chars = 0
        used_mid = mid
        used_model = model
        try:
            for idx, try_mid in enumerate(candidates):
                up["model"] = try_mid
                used_mid = try_mid
                used_model = models()[try_mid]
                with httpx.stream("POST", f"{OR}/chat/completions", json=up, headers=headers, timeout=300) as r:
                    if r.status_code in (429, 500, 502, 503, 504) and idx + 1 < len(candidates):
                        continue
                    if r.status_code != 200:
                        msg = r.read().decode(errors="ignore")[:400]
                        yield f"data: {json.dumps({'error': {'message': msg, 'status': r.status_code}})}\n\n"
                        return
                    for line in r.iter_lines():
                        if not line.startswith("data: "):
                            continue
                        payload = line[6:]
                        if payload.strip() == "[DONE]":
                            continue
                        try:
                            j = json.loads(payload)
                        except Exception:
                            continue
                        for ch in j.get("choices") or []:
                            d = ch.get("delta") or {}
                            out_chars += len(d.get("content") or "") + len(d.get("reasoning") or "")
                        if j.get("usage"):
                            usage = j["usage"]
                            ok = True
                            tin = int(usage.get("prompt_tokens") or 0)
                            tout = int(usage.get("completion_tokens") or 0)
                            raw_cost, cached_toks, cache_saved = _cost_and_cache(used_model, usage, bps)
                            cost = min(raw_cost, hold)
                            direct = _frontier_reference_cost(tin, tout, bps) if routed_from == "auto" else cost
                            saved = max(0, direct - cost)
                            j["usage"] = {k: usage.get(k) for k in ("prompt_tokens", "completion_tokens", "total_tokens")}
                            j["usage"].update(
                                cost_usd=0.0 if free_used else cost / 1e6,
                                saved_usd=saved / 1e6,
                                cached_tokens=cached_toks,
                                cache_saved_usd=cache_saved / 1e6,
                                routed_model=used_mid,
                                escrow_checked=True,
                                markup_bps=bps,
                                free_stipend=free_used,
                                zdr_verified=zdr,
                                web_search=web_search,
                                latency_ms=int((time.time() - t0) * 1000),
                            )
                        yield f"data: {json.dumps(j)}\n\n"
                    break
            yield "data: [DONE]\n\n"
        finally:
            elapsed_ms = int((time.time() - t0) * 1000)
            if ok and out_chars > 0:
                raw_cost, cached_toks, cache_saved = _cost_and_cache(used_model, usage, bps)
                settle(uid, addr, used_mid, min(raw_cost, hold),
                       int(usage.get("prompt_tokens") or 0), int(usage.get("completion_tokens") or 0),
                       routed_from=routed_from, escrow_status="settled", bps=bps,
                       cached_tokens=cached_toks, cache_saved_micro=cache_saved, free_used=free_used,
                       latency_ms=elapsed_ms)
            elif out_chars == 0:
                settle(uid, addr, used_mid, 0, 0, 0, routed_from=routed_from, escrow_status="refunded",
                       free_used=free_used, latency_ms=elapsed_ms)
            else:
                est = _micro(used_model["in"] * tin_est + used_model["out"] * (out_chars // 3 + 1), bps)
                settle(uid, addr, used_mid, min(est, hold), tin_est, out_chars // 3,
                       routed_from=routed_from, escrow_status="settled", bps=bps,
                       free_used=free_used, latency_ms=elapsed_ms)

    return True, gen()
