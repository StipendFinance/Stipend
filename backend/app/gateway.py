"""OpenRouter proxy with Bursar/Meryal mandate caps, Raeto auto-routing savings,
Assay output-checked escrow refunds, and x402 challenge metadata."""
import json
import math
import time
from datetime import datetime, timezone
from decimal import Decimal

import httpx

from . import db
from .config import AUTO_FAST_MODEL, AUTO_FRONTIER_MODEL, FEATURED, MARKUP_BPS, OPENROUTER_KEY

OR = "https://openrouter.ai/api/v1"
_models = {"at": 0.0, "by_id": {}}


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


def _micro(usd: Decimal) -> int:
    return int(math.ceil(usd * (10_000 + MARKUP_BPS) / 10_000 * 1_000_000))


def resolve_model(requested: str | None, messages: list[dict]) -> tuple[str, str | None]:
    """Raeto-style smart router: when model=='auto', pick fast model for short simple prompts
    and frontier model for long/code/reasoning prompts."""
    req = (requested or "").strip() or AUTO_FRONTIER_MODEL
    if req != "auto":
        return req, None
    by = models()
    text = " ".join(str(m.get("content") or "") for m in messages[-4:])
    complex_markers = ("```", "solidity", "audit", "prove", "architecture", "refactor", "debug", "theorem")
    is_complex = len(text) > 500 or any(tok in text.lower() for tok in complex_markers) or len(messages) > 8
    chosen = AUTO_FRONTIER_MODEL if is_complex else AUTO_FAST_MODEL
    if chosen not in by:
        chosen = next((m for m in FEATURED if m in by), next(iter(by)))
    return chosen, "auto"


def _frontier_reference_cost(tin: int, tout: int) -> int:
    by = models()
    ref = by.get(AUTO_FRONTIER_MODEL)
    if not ref:
        return 0
    return _micro(ref["in"] * tin + ref["out"] * tout)


def estimate_max(model: dict, body: dict) -> tuple[int, int]:
    chars = len(json.dumps(body.get("messages", [])))
    tin = chars // 3 + 50
    mt = int(body.get("max_tokens") or body.get("max_completion_tokens") or 4096)
    mt = max(16, min(mt, 32_000))
    return _micro(model["in"] * tin + model["out"] * mt), mt


def _cost_from_usage(model: dict, usage: dict) -> int:
    if usage.get("cost") is not None:
        return _micro(Decimal(str(usage["cost"])))
    return _micro(model["in"] * int(usage.get("prompt_tokens") or 0)
                  + model["out"] * int(usage.get("completion_tokens") or 0))


def open_hold(addr: str | None, key_id, source: str, model_id: str, hold: int, ip: str | None,
              practice_limits: tuple[int, int] | None = None, routed_from: str | None = None) -> int:
    with db.tx() as c:
        if addr:
            c.execute("select pg_advisory_xact_lock(hashtext(%s))", (addr,))
            bal = db.balance(addr, c)
            if bal < hold:
                raise GatewayError(
                    402,
                    f"Not enough credits: balance ${bal/1e6:.4f}, this request may cost up to ${hold/1e6:.4f}.",
                    extra={"required_usd_micro": hold, "balance_usd_micro": bal, "shortfall_usd_micro": hold - bal},
                )
            if key_id is not None:
                k = c.execute(
                    """select per_call_cap_micro, daily_cap_micro, monthly_cap_micro,
                              allowed_models, expires_at, paused
                       from api_keys where id=%s""",
                    (key_id,),
                ).fetchone()
                if k["paused"]:
                    raise GatewayError(403, "This key mandate is paused (kill switch active).")
                if k["expires_at"] and k["expires_at"] <= datetime.now(timezone.utc):
                    raise GatewayError(403, "This key mandate has expired.")
                allow = k["allowed_models"] or []
                if allow and model_id not in allow and (routed_from or "") not in allow:
                    raise GatewayError(403, f"Model {model_id} is outside this key's mandate allowlist.")
                if k["per_call_cap_micro"] is not None and hold > k["per_call_cap_micro"]:
                    raise GatewayError(429, f"Estimated call cost ${hold/1e6:.4f} exceeds per-call mandate cap ${k['per_call_cap_micro']/1e6:.4f}.")
                if k["daily_cap_micro"] is not None:
                    spent = c.execute(
                        "select coalesce(sum(cost_micro),0) s from usage where key_id=%s and at>now()-interval '1 day'",
                        (key_id,),
                    ).fetchone()["s"]
                    if spent + hold > k["daily_cap_micro"]:
                        raise GatewayError(429, "This key reached its daily mandate cap.")
                if k["monthly_cap_micro"] is not None:
                    spent_m = c.execute(
                        "select coalesce(sum(cost_micro),0) s from usage where key_id=%s and at>now()-interval '30 days'",
                        (key_id,),
                    ).fetchone()["s"]
                    if spent_m + hold > k["monthly_cap_micro"]:
                        raise GatewayError(429, "This key reached its 30-day mandate cap.")
        else:
            c.execute("select pg_advisory_xact_lock(42)")
            per_ip, total = practice_limits
            s_ip = c.execute("select coalesce(sum(cost_micro),0) s from usage where source='practice' and ip=%s and at>now()-interval '1 day'", (ip,)).fetchone()["s"]
            s_all = c.execute("select coalesce(sum(cost_micro),0) s from usage where source='practice' and at>now()-interval '1 day'").fetchone()["s"]
            if s_ip + hold > per_ip or s_all + hold > total:
                raise GatewayError(429, "The free practice allowance for today is used up. Deposit kHYPE to keep chatting.")
        uid = c.execute(
            "insert into usage(addr,key_id,source,model,cost_micro,ip,routed_from,escrow_status) values(%s,%s,%s,%s,%s,%s,%s,'held') returning id",
            (addr, key_id, source, model_id, hold, ip, routed_from),
        ).fetchone()["id"]
        if addr:
            c.execute(
                "insert into ledger(addr,kind,usd_micro,ref,meta) values(%s,'usage',%s,%s,%s)",
                (addr, -hold, f"usage:{uid}", json.dumps({"model": model_id, "source": source, "pending": True, "routed_from": routed_from})),
            )
        if key_id is not None:
            c.execute("update api_keys set last_used=now() where id=%s", (key_id,))
    return uid


def settle(uid: int, addr: str | None, model_id: str, cost: int, tin: int, tout: int,
           routed_from: str | None = None, escrow_status: str = "settled") -> int:
    direct = _frontier_reference_cost(tin, tout) if (routed_from == "auto" and escrow_status == "settled" and (tin or tout)) else cost
    saved = max(0, direct - cost) if escrow_status == "settled" else 0
    with db.tx() as c:
        c.execute(
            """update usage set cost_micro=%s, tokens_in=%s, tokens_out=%s,
               direct_cost_micro=%s, saved_micro=%s, escrow_status=%s where id=%s""",
            (cost, tin, tout, direct, saved, escrow_status, uid),
        )
        if addr:
            c.execute(
                "update ledger set usd_micro=%s, meta=%s where ref=%s",
                (-cost, json.dumps({
                    "model": model_id, "in": tin, "out": tout,
                    "saved_micro": saved, "routed_from": routed_from, "escrow": escrow_status,
                }), f"usage:{uid}"),
            )
    return saved


def run(body: dict, addr: str | None, key_id=None, source="chat", ip=None, practice_limits=None, forced_model=None):
    """Returns (stream: bool, iterator or dict)."""
    if not OPENROUTER_KEY:
        raise GatewayError(503, "Inference is not configured.")
    if not isinstance(body.get("messages"), list) or not body["messages"]:
        raise GatewayError(400, "messages is required")
    if forced_model:
        mid, routed_from = forced_model, None
    else:
        mid, routed_from = resolve_model(body.get("model"), body["messages"])
    model = models().get(mid)
    if not model:
        raise GatewayError(400, f"Unknown or unpriced model: {mid}")
    hold, mt = estimate_max(model, body)
    if practice_limits:
        mt = min(mt, 1024)
        hold, _ = estimate_max(model, {**body, "max_tokens": mt})
    uid = open_hold(addr, key_id, source, mid, hold, ip, practice_limits, routed_from=routed_from)
    allowed = {"messages", "temperature", "top_p", "stop", "tools", "tool_choice", "response_format",
               "seed", "presence_penalty", "frequency_penalty", "reasoning"}
    up = {k: v for k, v in body.items() if k in allowed}
    stream = bool(body.get("stream"))
    up.update(model=mid, max_tokens=mt, stream=stream, usage={"include": True})
    headers = {"Authorization": f"Bearer {OPENROUTER_KEY}", "HTTP-Referer": "https://stipend.finance",
               "X-Title": "Stipend"}

    if not stream:
        try:
            r = httpx.post(f"{OR}/chat/completions", json=up, headers=headers, timeout=300)
            data = r.json()
        except Exception:
            settle(uid, addr, mid, 0, 0, 0, routed_from=routed_from, escrow_status="refunded")
            raise GatewayError(502, "Upstream model provider failed; escrow refunded.")
        if r.status_code != 200 or "choices" not in data or not data["choices"]:
            settle(uid, addr, mid, 0, 0, 0, routed_from=routed_from, escrow_status="refunded")
            raise GatewayError(r.status_code if r.status_code >= 400 else 502,
                               (data.get("error") or {}).get("message", "Upstream error; escrow refunded."))
        # Assay output check: verify non-empty content or tool call before settling charge
        msg_obj = data["choices"][0].get("message") or {}
        if not (msg_obj.get("content") or msg_obj.get("tool_calls")):
            settle(uid, addr, mid, 0, 0, 0, routed_from=routed_from, escrow_status="refunded")
            raise GatewayError(502, "Empty upstream reply failed output check; escrow refunded.")
        u = data.get("usage") or {}
        tin, tout = int(u.get("prompt_tokens") or 0), int(u.get("completion_tokens") or 0)
        cost = min(_cost_from_usage(model, u), hold)
        saved = settle(uid, addr, mid, cost, tin, tout, routed_from=routed_from, escrow_status="settled")
        data["usage"] = {k: u.get(k) for k in ("prompt_tokens", "completion_tokens", "total_tokens")}
        data["usage"].update(cost_usd=cost / 1e6, saved_usd=saved / 1e6, routed_model=mid, escrow_checked=True)
        return False, data

    tin_est = len(json.dumps(up["messages"])) // 3 + 50

    def gen():
        usage = {}
        ok = False
        out_chars = 0
        try:
            with httpx.stream("POST", f"{OR}/chat/completions", json=up, headers=headers, timeout=300) as r:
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
                        cost = min(_cost_from_usage(model, usage), hold)
                        direct = _frontier_reference_cost(tin, tout) if routed_from == "auto" else cost
                        saved = max(0, direct - cost)
                        j["usage"] = {k: usage.get(k) for k in ("prompt_tokens", "completion_tokens", "total_tokens")}
                        j["usage"].update(cost_usd=cost / 1e6, saved_usd=saved / 1e6, routed_model=mid, escrow_checked=True)
                    yield f"data: {json.dumps(j)}\n\n"
            yield "data: [DONE]\n\n"
        finally:
            if ok and out_chars > 0:
                settle(uid, addr, mid, min(_cost_from_usage(model, usage), hold),
                       int(usage.get("prompt_tokens") or 0), int(usage.get("completion_tokens") or 0),
                       routed_from=routed_from, escrow_status="settled")
            elif out_chars == 0:
                settle(uid, addr, mid, 0, 0, 0, routed_from=routed_from, escrow_status="refunded")
            else:
                est = _micro(model["in"] * tin_est + model["out"] * (out_chars // 3 + 1))
                settle(uid, addr, mid, min(est, hold), tin_est, out_chars // 3,
                       routed_from=routed_from, escrow_status="settled")

    return True, gen()
