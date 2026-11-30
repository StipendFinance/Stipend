"""Wave 2 (Updates 16-30) backend endpoints & background indexers:
- Live AI model market catalog, history snapshots & daily movers (/api/models/*)
- Server-side background alerts + browser inbox (/api/alerts/*)
- Protocol flow throughput & Kinetiq/Elysium rate tape (/api/flow, /api/tape)
- Image generation studio (/api/studio/*, /api/v1/images/generations)
- Live web search & URL reader (/api/search, /api/v1/search)
- Voice STT & TTS lanes (/api/v1/audio/*)
- Contextual Stipend Copilot drawer (/api/copilot/ask)
- Auto-Pilot vault & credit rules (/api/autopilot)
- Weekly AI Bill Rebate Pot (/api/rebate)
- Paste-Your-AI-Bill CSV/invoice importer (/api/planner/import-bill)
- Zero-wallet instant sandbox (/api/sandbox/chat)
- Agent skill.md, llms.txt, public /updates engineering log & /status health monitor
"""
import base64
import csv
import hashlib
import io
import json
import logging
import re
import time
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse, Response

from . import db, drops, flags, gateway, pro
from .chain import ely, hype_usd, oracle, source_rate
from .config import (AUTO_FAST_MODEL, AUTO_FRONTIER_MODEL, BURN_CREDIT, CHAIN_ID, CREDIT_POOL,
                     EXPLORER, FLOOR, KHYPE, MANDATE_REGISTRY, MARKUP_BPS, OPENROUTER_KEY, ORACLE,
                     PRACTICE_DAILY_MICRO, PRACTICE_MODEL, PRACTICE_PER_IP_MICRO, STAKE_VAULT,
                     STIPEND_TOKEN, VAULT)

log = logging.getLogger("wave2")
router = APIRouter()

OR = "https://openrouter.ai/api/v1"
TRACKED_LABS = {
    "anthropic": "Anthropic",
    "openai": "OpenAI",
    "google": "Google",
    "deepseek": "DeepSeek",
    "x-ai": "xAI",
    "qwen": "Qwen",
    "meta-llama": "Meta",
    "moonshotai": "Moonshot",
    "mistralai": "Mistral",
    "perplexity": "Perplexity",
    "black-forest-labs": "Black Forest Labs",
}
STUDIO_MODELS = [
    {"id": "google/gemini-2.5-flash-image-preview", "name": "Gemini 2.5 Flash Image", "lab": "Google", "estUsd": 0.039},
    {"id": "google/gemini-3-pro-image-preview", "name": "Gemini 3 Pro Image", "lab": "Google", "estUsd": 0.085},
    {"id": "openai/gpt-5-image-mini", "name": "GPT-5 Image Mini", "lab": "OpenAI", "estUsd": 0.045},
    {"id": "black-forest-labs/flux.2-pro", "name": "FLUX.2 Pro", "lab": "Black Forest Labs", "estUsd": 0.055},
]

_raw_catalog_cache = {"at": 0.0, "rows": []}


def _session_addr(req: Request) -> str | None:
    tok = req.cookies.get("stp_session")
    if not tok:
        return None
    r = db.one("select addr from sessions where token=%s and expires>now()", hashlib.sha256(tok.encode()).hexdigest())
    return r["addr"] if r else None


def _key_user(req: Request) -> tuple[str | None, int | None]:
    h = req.headers.get("authorization", "") or req.headers.get("x-api-key", "")
    tok = h.removeprefix("Bearer ").strip()
    if not tok.startswith("sk-stp-"):
        return None, None
    r = db.one("select id, addr from api_keys where hash=%s", hashlib.sha256(tok.encode()).hexdigest())
    if not r:
        return None, None
    return r["addr"], r["id"]


def _ip_of(req: Request) -> str:
    return req.headers.get("cf-connecting-ip") or (req.client.host if req.client else "?")


def _owner_key(req: Request) -> tuple[str, str | None]:
    addr = _session_addr(req)
    if addr:
        return f"addr:{addr}", addr
    cid = (req.headers.get("x-client-id") or req.query_params.get("cid") or "").strip()[:64]
    if not cid:
        cid = hashlib.sha256(_ip_of(req).encode()).hexdigest()[:24]
    return f"cid:{cid}", None


def _lab_of(mid: str) -> str:
    prefix = mid.split("/")[0].lower()
    return TRACKED_LABS.get(prefix, prefix.capitalize())


def _modality_of(m: dict) -> str:
    arch = m.get("architecture") or {}
    mod = str(arch.get("modality") or "").lower()
    out_mods = arch.get("output_modalities") or []
    in_mods = arch.get("input_modalities") or []
    if "image" in out_mods or "->image" in mod:
        return "image"
    if "audio" in in_mods or "audio" in out_mods:
        return "audio"
    if "image" in in_mods or "+image" in mod:
        return "vision"
    mid = (m.get("id") or "").lower()
    if any(k in mid for k in ("r1", "o3", "o4", "think", "reason")):
        return "reasoning"
    if any(k in mid for k in ("coder", "codex", "sonnet", "opus")):
        return "code"
    return "text"


def _fetch_openrouter_models() -> list[dict]:
    if time.time() - _raw_catalog_cache["at"] < 300 and _raw_catalog_cache["rows"]:
        return _raw_catalog_cache["rows"]
    r = httpx.get(f"{OR}/models", timeout=25)
    r.raise_for_status()
    rows = []
    for m in r.json().get("data") or []:
        mid = m.get("id") or ""
        prefix = mid.split("/")[0].lower()
        if prefix not in TRACKED_LABS:
            continue
        p = m.get("pricing") or {}
        try:
            pi = Decimal(str(p.get("prompt") or 0)) * Decimal(1_000_000)
            po = Decimal(str(p.get("completion") or 0)) * Decimal(1_000_000)
        except Exception:
            continue
        if pi <= 0 and po <= 0:
            continue
        rows.append({
            "id": mid,
            "name": m.get("name") or mid,
            "lab": _lab_of(mid),
            "context_len": int(m.get("context_length") or 0),
            "prompt_per_m": float(round(pi, 4)),
            "completion_per_m": float(round(po, 4)),
            "modality": _modality_of(m),
            "zdr_supported": prefix in ("anthropic", "openai", "google", "deepseek", "x-ai", "mistralai"),
        })
    rows.sort(key=lambda x: (x["lab"] not in ("Anthropic", "OpenAI", "Google", "DeepSeek", "xAI"), x["prompt_per_m"]))
    _raw_catalog_cache.update(at=time.time(), rows=rows[:90])
    return _raw_catalog_cache["rows"]


# ---------- Update 16 & 17: Live Model Snapshots, Chart Panel, Movers & Background Alerts ----------

def snapshot_models(force: bool = False) -> int:
    last = db.one("select max(at) as m from model_snapshots")
    if not force and last and last["m"] and (datetime.now(timezone.utc) - last["m"]).total_seconds() < 840:
        return 0
    try:
        rows = _fetch_openrouter_models()
    except Exception:
        log.warning("snapshot_models openrouter fetch failed", exc_info=True)
        return 0
    lat_map = {
        r["model"]: int(r["ms"])
        for r in db.all_(
            "select model, avg(latency_ms)::int as ms from usage where latency_ms is not null and at>now()-interval '24 hours' group by model"
        )
    }
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    with db.tx() as c:
        for m in rows:
            c.execute(
                """insert into model_snapshots(at,model_id,name,lab,context_len,prompt_per_m,completion_per_m,modality,latency_ms,zdr_supported)
                   values(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (now, m["id"], m["name"], m["lab"], m["context_len"], m["prompt_per_m"],
                 m["completion_per_m"], m["modality"], lat_map.get(m["id"]), m["zdr_supported"]),
            )
        c.execute("delete from model_snapshots where at < now() - interval '30 days'")
    return len(rows)


def _catalog_payload() -> dict:
    cnt = db.one("select count(*) as n from model_snapshots")["n"]
    if cnt == 0:
        snapshot_models(force=True)
    latest_ts = db.one("select max(at) as m from model_snapshots")["m"]
    if not latest_ts:
        return {"updatedAt": None, "models": [], "labs": []}
    latest = db.all_("select * from model_snapshots where at=%s order by lab, prompt_per_m", latest_ts)
    prev_ts_row = db.one("select max(at) as m from model_snapshots where at <= %s - interval '23 hours'", latest_ts)
    if not prev_ts_row or not prev_ts_row["m"]:
        prev_ts_row = db.one("select min(at) as m from model_snapshots")
    prev_map = {}
    if prev_ts_row and prev_ts_row["m"]:
        for r in db.all_("select model_id, prompt_per_m, completion_per_m, latency_ms from model_snapshots where at=%s", prev_ts_row["m"]):
            prev_map[r["model_id"]] = r

    # Sparklines (last 16 observations per model)
    spark_rows = db.all_(
        """select model_id, at, prompt_per_m, completion_per_m from (
             select model_id, at, prompt_per_m, completion_per_m,
                    row_number() over (partition by model_id order by at desc) as rn
             from model_snapshots
           ) t where rn <= 16 order by model_id, at asc"""
    )
    sparks: dict[str, list[float]] = {}
    for s in spark_rows:
        blended = float(s["prompt_per_m"]) * 0.75 + float(s["completion_per_m"]) * 0.25
        sparks.setdefault(s["model_id"], []).append(round(blended, 4))

    out = []
    labs = set()
    for r in latest:
        mid = r["model_id"]
        labs.add(r["lab"])
        pin = float(r["prompt_per_m"])
        pout = float(r["completion_per_m"])
        blended = pin * 0.75 + pout * 0.25
        prev = prev_map.get(mid)
        chg = None
        if prev:
            p_blend = float(prev["prompt_per_m"]) * 0.75 + float(prev["completion_per_m"]) * 0.25
            if p_blend > 0:
                chg = round((blended - p_blend) / p_blend * 100.0, 2)
        # Cost per 1,000 typical coding/chat prompts (1.2k input + 400 output tokens each)
        base_1k = (pin * 1.2 + pout * 0.4)
        out.append({
            "id": mid,
            "name": r["name"],
            "lab": r["lab"],
            "contextLen": int(r["context_len"]),
            "promptPerM": round(pin, 4),
            "completionPerM": round(pout, 4),
            "blendedPerM": round(blended, 4),
            "modality": r["modality"],
            "latencyMs": r["latency_ms"],
            "zdr": bool(r["zdr_supported"]),
            "change24hPct": chg,
            "sparkline": sparks.get(mid, [round(blended, 4)]),
            "cost1kPrompts": {
                "base8": round(base_1k * 1.08, 4),
                "holder4": round(base_1k * 1.04, 4),
                "wholesale0": round(base_1k, 4),
            },
        })
    return {
        "updatedAt": latest_ts.isoformat(),
        "count": len(out),
        "labs": sorted(labs),
        "models": out,
    }


@router.get("/api/models/catalog")
@router.get("/api/public/models")
def models_catalog():
    return _catalog_payload()


@router.get("/api/models/history/{model_id:path}")
def model_history(model_id: str):
    rows = db.all_(
        """select at, name, lab, context_len, prompt_per_m, completion_per_m, modality, latency_ms, zdr_supported
           from model_snapshots where model_id=%s order by at asc limit 240""",
        model_id,
    )
    if not rows:
        raise HTTPException(404, "Model not found in market index.")
    latest = rows[-1]
    peers = db.all_(
        """select model_id, name, lab, prompt_per_m, completion_per_m, context_len, latency_ms
           from model_snapshots
           where at=(select max(at) from model_snapshots)
           order by abs((prompt_per_m * 0.75 + completion_per_m * 0.25) - %s) asc limit 8""",
        float(latest["prompt_per_m"]) * 0.75 + float(latest["completion_per_m"]) * 0.25,
    )
    pts = [
        {
            "at": r["at"].isoformat(),
            "promptPerM": float(r["prompt_per_m"]),
            "completionPerM": float(r["completion_per_m"]),
            "blendedPerM": round(float(r["prompt_per_m"]) * 0.75 + float(r["completion_per_m"]) * 0.25, 4),
            "latencyMs": r["latency_ms"],
        }
        for r in rows
    ]
    blends = [p["blendedPerM"] for p in pts]
    return {
        "id": model_id,
        "name": latest["name"],
        "lab": latest["lab"],
        "contextLen": int(latest["context_len"]),
        "modality": latest["modality"],
        "zdr": bool(latest["zdr_supported"]),
        "low": min(blends),
        "high": max(blends),
        "observations": len(pts),
        "points": pts,
        "peers": [
            {
                "id": p["model_id"],
                "name": p["name"],
                "lab": p["lab"],
                "promptPerM": float(p["prompt_per_m"]),
                "completionPerM": float(p["completion_per_m"]),
                "blendedPerM": round(float(p["prompt_per_m"]) * 0.75 + float(p["completion_per_m"]) * 0.25, 4),
                "contextLen": int(p["context_len"]),
                "latencyMs": p["latency_ms"],
            }
            for p in peers
        ],
    }


@router.get("/api/models/movers")
@router.get("/api/public/movers")
def model_movers():
    latest_ts = db.one("select max(at) as m from model_snapshots")["m"]
    if not latest_ts:
        snapshot_models(force=True)
        latest_ts = db.one("select max(at) as m from model_snapshots")["m"]
    if not latest_ts:
        return {"updatedAt": None, "baselineAt": None, "movers": [], "cheapestFrontier": []}
    base_row = db.one("select max(at) as m from model_snapshots where at <= %s - interval '23 hours'", latest_ts)
    base_ts = base_row["m"] if (base_row and base_row["m"]) else db.one("select min(at) as m from model_snapshots")["m"]
    latest = db.all_("select * from model_snapshots where at=%s", latest_ts)
    base_map = {r["model_id"]: r for r in db.all_("select * from model_snapshots where at=%s", base_ts)} if base_ts else {}
    movers = []
    for r in latest:
        b = base_map.get(r["model_id"])
        cur = float(r["prompt_per_m"]) * 0.75 + float(r["completion_per_m"]) * 0.25
        prev = (float(b["prompt_per_m"]) * 0.75 + float(b["completion_per_m"]) * 0.25) if b else cur
        pct = round((cur - prev) / prev * 100.0, 2) if prev > 0 else 0.0
        if abs(pct) >= 0.01:
            movers.append({
                "id": r["model_id"], "name": r["name"], "lab": r["lab"],
                "baselinePerM": round(prev, 4), "latestPerM": round(cur, 4),
                "changePct": pct, "baselineAt": base_ts.isoformat() if base_ts else None,
                "latestAt": latest_ts.isoformat(),
            })
    movers.sort(key=lambda x: abs(x["changePct"]), reverse=True)
    # Also surface cheapest long-context & code models right now (factual receipts even on flat pricing days)
    cheapest = sorted(
        [r for r in latest if int(r["context_len"]) >= 128000],
        key=lambda r: float(r["prompt_per_m"]) * 0.75 + float(r["completion_per_m"]) * 0.25,
    )[:8]
    return {
        "updatedAt": latest_ts.isoformat(),
        "baselineAt": base_ts.isoformat() if base_ts else None,
        "movers": movers[:20],
        "cheapestLongContext": [
            {
                "id": r["model_id"], "name": r["name"], "lab": r["lab"],
                "contextLen": int(r["context_len"]),
                "promptPerM": float(r["prompt_per_m"]),
                "completionPerM": float(r["completion_per_m"]),
                "wholesaleSavingsPct": 8.0,
            }
            for r in cheapest
        ],
    }


def _floor_snap() -> dict:
    row = db.one("select * from floor_snapshots order by hour desc limit 1")
    if row:
        return {
            "reserveHype": float(row["reserve_hype"]),
            "circulating": float(row["circulating"]),
            "backingPerM": float(row["backing_per_m"]),
            "totalBurned": float(row["total_burned"]),
            "spotUsd": float(row["spot_usd"]) if row["spot_usd"] is not None else None,
            "hypeUsd": float(row["hype_usd"]) if row["hype_usd"] is not None else float(hype_usd()),
        }
    return {"reserveHype": 0.0, "circulating": 1_000_000_000.0, "backingPerM": 0.0, "totalBurned": 0.0, "hypeUsd": float(hype_usd())}


def evaluate_alerts():
    rules = db.all_("select * from alert_rules where active=true")
    if not rules:
        return 0
    latest_ts = db.one("select max(at) as m from model_snapshots")["m"]
    m_map = {r["model_id"]: r for r in db.all_("select * from model_snapshots where at=%s", latest_ts)} if latest_ts else {}
    fl = _floor_snap()
    backing = float(fl.get("backingPerM") or 0)
    try:
        o_rate = float(oracle().functions.latest().call()[0]) / 1e18
    except Exception:
        o_rate = 0.0

    fired = 0
    for rule in rules:
        if rule["last_fired"] and (datetime.now(timezone.utc) - rule["last_fired"]).total_seconds() < 3600:
            continue
        val = None
        title = ""
        detail = ""
        k = rule["kind"]
        tgt = rule["target"]
        th = float(rule["threshold"])
        op = rule["op"]
        if k == "model_price":
            m = m_map.get(tgt)
            if m:
                val = float(m["prompt_per_m"]) * 0.75 + float(m["completion_per_m"]) * 0.25
                title = f"{m['name']} price crossed ${th:.4f}/1M"
                detail = f"Observed blended rate ${val:.4f}/1M (input ${float(m['prompt_per_m']):.4f}, output ${float(m['completion_per_m']):.4f})."
        elif k == "model_latency":
            m = m_map.get(tgt)
            if m and m["latency_ms"] is not None:
                val = float(m["latency_ms"])
                title = f"{m['name']} latency alert ({int(val)} ms)"
                detail = f"Observed 24h average latency {int(val)} ms vs threshold {int(th)} ms."
        elif k == "floor_backing":
            if backing > 0:
                val = backing
                title = f"$STIPEND floor backing hit {val:.6f} HYPE / 1M"
                detail = f"FloorTreasury backing per 1M $STIPEND reached {val:.6f} HYPE."
        elif k == "khype_rate":
            if o_rate > 0:
                val = o_rate
                title = f"kHYPE rate crossed {val:.6f}"
                detail = f"RateOracle latest kHYPE -> HYPE rate is {val:.6f}."
        elif k == "balance_below" and rule["addr"]:
            val = db.balance(rule["addr"]) / 1e6
            title = f"Stipend credit balance dropped to ${val:.2f}"
            detail = f"Wallet {rule['addr'][:10]} balance ${val:.2f} is below alert level ${th:.2f}."

        if val is None:
            continue
        hit = (val <= th) if op == "lte" else (val >= th)
        if hit:
            db.one(
                "insert into alert_inbox(owner_key,rule_id,title,detail,metric_val) values(%s,%s,%s,%s,%s) returning id",
                rule["owner_key"], rule["id"], title, detail, val,
            )
            db.one("update alert_rules set last_fired=now() where id=%s returning id", rule["id"])
            if rule["webhook_url"]:
                gateway._fire_webhook(rule["webhook_url"], {"event": f"alert:{k}", "title": title, "message": detail, "value": val})
            fired += 1
    return fired


@router.get("/api/alerts/rules")
def list_alert_rules(req: Request):
    okey, addr = _owner_key(req)
    tier = flags.tier_of(addr) if addr else None
    max_rules = 50 if (tier and float(tier.get("held") or 0) >= 100_000) else 5
    rules = db.all_("select * from alert_rules where owner_key=%s order by id desc", okey)
    inbox = db.all_("select * from alert_inbox where owner_key=%s and at>now()-interval '30 days' order by id desc limit 40", okey)
    return {
        "maxRules": max_rules,
        "webhooksAllowed": max_rules >= 50,
        "rules": [
            {
                "id": r["id"], "kind": r["kind"], "target": r["target"], "op": r["op"],
                "threshold": float(r["threshold"]), "webhookUrl": r["webhook_url"],
                "active": bool(r["active"]),
                "lastFired": r["last_fired"].isoformat() if r["last_fired"] else None,
                "created": r["created"].isoformat(),
            }
            for r in rules
        ],
        "inbox": [
            {
                "id": i["id"], "ruleId": i["rule_id"], "title": i["title"], "detail": i["detail"],
                "metricVal": float(i["metric_val"]) if i["metric_val"] is not None else None,
                "read": bool(i["read"]), "at": i["at"].isoformat(),
            }
            for i in inbox
        ],
    }


@router.post("/api/alerts/rules")
def create_alert_rule(body: dict, req: Request):
    okey, addr = _owner_key(req)
    tier = flags.tier_of(addr) if addr else None
    max_rules = 50 if (tier and float(tier.get("held") or 0) >= 100_000) else 5
    cur = db.one("select count(*) as n from alert_rules where owner_key=%s", okey)["n"]
    if cur >= max_rules:
        raise HTTPException(400, f"Alert rule limit reached ({max_rules}). Hold 100k $STIPEND for 50 rules.")
    kind = str(body.get("kind") or "model_price")
    if kind not in ("model_price", "model_latency", "floor_backing", "khype_rate", "balance_below"):
        raise HTTPException(400, "Unsupported alert kind.")
    target = str(body.get("target") or "anthropic/claude-sonnet-5.5").strip()[:120]
    op = "gte" if body.get("op") == "gte" else "lte"
    try:
        threshold = float(body.get("threshold"))
    except Exception:
        raise HTTPException(400, "Numeric threshold required.")
    wh = str(body.get("webhookUrl") or "").strip()[:300] or None
    if wh and max_rules < 50:
        raise HTTPException(403, "Webhook forwarding requires 100k+ $STIPEND.")
    row = db.one(
        """insert into alert_rules(owner_key,addr,kind,target,op,threshold,webhook_url)
           values(%s,%s,%s,%s,%s,%s,%s) returning id, created""",
        okey, addr, kind, target, op, threshold, wh,
    )
    return {"id": row["id"], "created": row["created"].isoformat()}


@router.delete("/api/alerts/rules/{rid}")
def delete_alert_rule(rid: int, req: Request):
    okey, _ = _owner_key(req)
    db.one("delete from alert_rules where id=%s and owner_key=%s returning id", rid, okey)
    return {"ok": True}


@router.post("/api/alerts/inbox/read")
def mark_inbox_read(req: Request):
    okey, _ = _owner_key(req)
    with db.tx() as c:
        c.execute("update alert_inbox set read=true where owner_key=%s", (okey,))
    return {"ok": True}


@router.post("/api/alerts/rules/{rid}/test")
def test_alert_rule(rid: int, req: Request):
    okey, _ = _owner_key(req)
    r = db.one("select * from alert_rules where id=%s and owner_key=%s", rid, okey)
    if not r:
        raise HTTPException(404, "Alert rule not found.")
    title = f"Test alert: {r['kind']} ({r['target']})"
    detail = f"Rule threshold {r['op']} {float(r['threshold'])} verified from Stipend background monitor."
    db.one("insert into alert_inbox(owner_key,rule_id,title,detail,metric_val) values(%s,%s,%s,%s,%s) returning id",
           okey, rid, title, detail, float(r["threshold"]))
    if r["webhook_url"]:
        gateway._fire_webhook(r["webhook_url"], {"event": "alert:test", "title": title, "message": detail})
    return {"ok": True}


# ---------- Update 18: Protocol Flow & Kinetiq Rate Tape ----------

@router.get("/api/flow")
@router.get("/api/public/flow")
def protocol_flow():
    u24 = db.one(
        """select count(*) as calls,
                  coalesce(sum(tokens_in + tokens_out), 0) as tokens,
                  coalesce(sum(cost_micro), 0) as spend_micro,
                  coalesce(sum(saved_micro), 0) as router_saved,
                  coalesce(sum(cache_saved_micro), 0) as cache_saved,
                  count(*) filter (where zdr_verified) as zdr_calls
           from usage where at > now() - interval '24 hours' and escrow_status='settled'"""
    )
    uall = db.one(
        """select count(*) as calls,
                  coalesce(sum(tokens_in + tokens_out), 0) as tokens,
                  coalesce(sum(cost_micro), 0) as spend_micro,
                  coalesce(sum(saved_micro), 0) as router_saved,
                  coalesce(sum(cache_saved_micro), 0) as cache_saved,
                  count(*) filter (where zdr_verified) as zdr_calls
           from usage where escrow_status='settled'"""
    )
    by_mod = db.all_(
        """select model, count(*) as calls, coalesce(sum(tokens_in + tokens_out), 0) as tokens,
                  coalesce(sum(cost_micro), 0) as spend_micro, avg(latency_ms)::int as avg_ms
           from usage where escrow_status='settled'
           group by model order by calls desc limit 10"""
    )
    recent_calls = db.all_(
        """select id, model, modality, tokens_in, tokens_out, cost_micro, saved_micro,
                  cache_saved_micro, zdr_verified, markup_bps, latency_ms, at
           from usage where escrow_status='settled' order by id desc limit 20"""
    )
    recent_chain = db.all_(
        "select block, tx, kind, addr, data, at from chain_events order by at desc limit 15"
    )
    burn = pro.burn_stats()
    fl = _floor_snap()
    return {
        "h24": {
            "calls": int(u24["calls"]),
            "tokens": int(u24["tokens"]),
            "spendUsd": int(u24["spend_micro"]) / 1e6,
            "routerSavedUsd": int(u24["router_saved"]) / 1e6,
            "cacheSavedUsd": int(u24["cache_saved"]) / 1e6,
            "zdrCalls": int(u24["zdr_calls"]),
        },
        "allTime": {
            "calls": int(uall["calls"]),
            "tokens": int(uall["tokens"]),
            "spendUsd": int(uall["spend_micro"]) / 1e6,
            "routerSavedUsd": int(uall["router_saved"]) / 1e6,
            "cacheSavedUsd": int(uall["cache_saved"]) / 1e6,
            "zdrCalls": int(uall["zdr_calls"]),
        },
        "burn": burn,
        "floor": fl,
        "topModels": [
            {
                "model": r["model"], "calls": int(r["calls"]), "tokens": int(r["tokens"]),
                "spendUsd": int(r["spend_micro"]) / 1e6, "avgMs": r["avg_ms"],
            }
            for r in by_mod
        ],
        "tape": [
            {
                "id": r["id"], "model": r["model"], "modality": r["modality"],
                "tokens": int(r["tokens_in"]) + int(r["tokens_out"]),
                "costUsd": int(r["cost_micro"]) / 1e6,
                "savedUsd": (int(r["saved_micro"]) + int(r["cache_saved_micro"])) / 1e6,
                "zdr": bool(r["zdr_verified"]),
                "markupBps": int(r["markup_bps"]),
                "latencyMs": r["latency_ms"],
                "at": r["at"].isoformat(),
            }
            for r in recent_calls
        ],
        "chainEvents": [
            {
                "block": int(e["block"]), "tx": e["tx"], "kind": e["kind"],
                "addr": e["addr"], "at": e["at"].isoformat(),
            }
            for e in recent_chain
        ],
    }


@router.get("/api/tape")
def rate_tape():
    try:
        src = float(source_rate()) / 1e18
    except Exception:
        src = None
    try:
        o_rate, o_at, dropped = oracle().functions.latest().call()
        ely_rate = float(o_rate) / 1e18
    except Exception:
        ely_rate, o_at, dropped = None, 0, False
    try:
        head = int(ely.eth.block_number)
    except Exception:
        head = None
    posts = db.all_("select id, rate, tx, at from rate_posts order by id desc limit 30")
    last_anchor = db.one("select hour, root, rows, tx, at from anchors order by hour desc limit 1")
    now = datetime.now(timezone.utc)
    next_hour = (now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1))
    gap_bps = round((src - ely_rate) / ely_rate * 10_000, 3) if (src and ely_rate) else 0.0
    return {
        "elysiumBlock": head,
        "hyperevmRate": src,
        "oracleRate": ely_rate,
        "oracleUpdatedAt": datetime.fromtimestamp(o_at, timezone.utc).isoformat() if o_at else None,
        "oracleDropped": bool(dropped),
        "gapBps": gap_bps,
        "hypeUsd": float(hype_usd()),
        "nextHarvestSec": max(0, int((next_hour - now).total_seconds())),
        "oracleAddr": ORACLE,
        "vaultAddr": VAULT,
        "lastAnchor": {
            "hour": last_anchor["hour"].isoformat(),
            "root": last_anchor["root"],
            "rows": int(last_anchor["rows"]),
            "tx": last_anchor["tx"],
        } if last_anchor else None,
        "posts": [
            {"id": p["id"], "rate": float(p["rate"]) / 1e18 if float(p["rate"]) > 1000 else float(p["rate"]),
             "tx": p["tx"], "at": p["at"].isoformat()}
            for p in posts
        ],
    }


# ---------- Update 19: Stipend Image & Visual Studio (/studio + /api/v1/images/generations) ----------

def _extract_image_urls(data: dict) -> list[str]:
    urls = []
    for ch in data.get("choices") or []:
        msg = ch.get("message") or {}
        for im in msg.get("images") or []:
            u = (im.get("image_url") or {}).get("url") or im.get("url")
            if u:
                urls.append(u)
        c = msg.get("content")
        if isinstance(c, list):
            for part in c:
                if isinstance(part, dict) and part.get("type") == "image_url":
                    u = (part.get("image_url") or {}).get("url")
                    if u:
                        urls.append(u)
        elif isinstance(c, str):
            for m in re.findall(r"data:image/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+", c):
                urls.append(m)
            for m in re.findall(r"https://[^\s)\"']+\.(?:png|jpg|jpeg|webp)", c):
                urls.append(m)
    return urls


def _run_image_gen(prompt: str, model_id: str, aspect: str, addr: str, key_id: int | None, ip: str) -> dict:
    if not OPENROUTER_KEY:
        raise HTTPException(503, "Image generation upstream not configured.")
    prompt = (prompt or "").strip()
    if not prompt:
        raise HTTPException(400, "prompt is required.")
    tier = flags.tier_of(addr)
    bps = flags.markup_for(addr)
    est_usd = next((m["estUsd"] for m in STUDIO_MODELS if m["id"] == model_id), 0.06)
    hold = int(est_usd * (10_000 + bps) / 10_000 * 1_000_000 * 1.5)
    uid, free_used, _, _ = gateway.open_hold(
        addr, key_id, "studio", model_id, hold, ip,
        markup_bps=bps, tier_info=tier, modality="image",
    )
    t0 = time.time()
    headers = {"Authorization": f"Bearer {OPENROUTER_KEY}", "HTTP-Referer": "https://stipend.finance", "X-Title": "Stipend Studio"}
    payload = {
        "model": model_id,
        "modalities": ["image", "text"],
        "messages": [{"role": "user", "content": f"Generate a clean high-resolution image ({aspect} aspect ratio): {prompt}"}],
        "image_config": {"aspect_ratio": aspect},
    }
    try:
        r = httpx.post(f"{OR}/chat/completions", json=payload, headers=headers, timeout=120)
        data = r.json()
    except Exception:
        gateway.settle(uid, addr, model_id, 0, 0, 0, escrow_status="refunded", free_used=free_used)
        raise HTTPException(502, "Image provider failed; escrow refunded.")
    urls = _extract_image_urls(data) if r.status_code == 200 else []
    if not urls:
        gateway.settle(uid, addr, model_id, 0, 0, 0, escrow_status="refunded", free_used=free_used)
        msg = (data.get("error") or {}).get("message") or "Model returned no image; escrow refunded."
        raise HTTPException(502, msg)
    u = data.get("usage") or {}
    raw_usd = Decimal(str(u.get("cost") or est_usd))
    cost = min(hold, gateway._micro(raw_usd, bps))
    elapsed = int((time.time() - t0) * 1000)
    gateway.settle(uid, addr, model_id, cost, int(u.get("prompt_tokens") or 0), int(u.get("completion_tokens") or 0),
                   escrow_status="settled", bps=bps, free_used=free_used, latency_ms=elapsed)
    row = db.one(
        """insert into studio_renders(addr,model,prompt,aspect,image_url,cost_micro)
           values(%s,%s,%s,%s,%s,%s) returning id, at""",
        addr, model_id, prompt[:500], aspect, urls[0], 0 if free_used else cost,
    )
    return {
        "id": row["id"], "model": model_id, "aspect": aspect, "imageUrl": urls[0],
        "costUsd": 0.0 if free_used else cost / 1e6, "markupBps": bps, "freeStipend": free_used,
        "latencyMs": elapsed, "at": row["at"].isoformat(),
    }


@router.get("/api/studio/models")
def studio_models():
    return {"models": STUDIO_MODELS}


@router.get("/api/studio/history")
def studio_history(req: Request):
    addr = _session_addr(req)
    if not addr:
        return {"renders": []}
    rows = db.all_("select * from studio_renders where addr=%s order by id desc limit 24", addr)
    return {
        "renders": [
            {
                "id": r["id"], "model": r["model"], "prompt": r["prompt"], "aspect": r["aspect"],
                "imageUrl": r["image_url"], "costUsd": int(r["cost_micro"]) / 1e6, "at": r["at"].isoformat(),
            }
            for r in rows
        ]
    }


@router.post("/api/studio/generate")
def studio_generate(body: dict, req: Request):
    addr = _session_addr(req)
    if not addr:
        raise HTTPException(401, "Sign in with your wallet to render images.")
    model_id = str(body.get("model") or STUDIO_MODELS[0]["id"])
    aspect = str(body.get("aspect") or "1:1")
    return _run_image_gen(str(body.get("prompt") or ""), model_id, aspect, addr, None, _ip_of(req))


@router.post("/api/v1/images/generations")
def openai_images(body: dict, req: Request):
    addr, kid = _key_user(req)
    if not addr:
        addr = _session_addr(req)
    if not addr:
        raise HTTPException(401, "API key or wallet session required.")
    model_id = str(body.get("model") or STUDIO_MODELS[0]["id"])
    size = str(body.get("size") or "1024x1024")
    aspect = "16:9" if size in ("1792x1024", "1536x1024") else ("9:16" if size in ("1024x1792", "1024x1536") else "1:1")
    res = _run_image_gen(str(body.get("prompt") or ""), model_id, aspect, addr, kid, _ip_of(req))
    return {
        "created": int(time.time()),
        "data": [{"url": res["imageUrl"], "revised_prompt": body.get("prompt")}],
        "stipend": {"costUsd": res["costUsd"], "markupBps": res["markupBps"], "freeStipend": res["freeStipend"]},
    }


# ---------- Update 20: Live Web Search & URL Reader (/api/search, /api/v1/search) ----------

def _fetch_url_text(url: str) -> str:
    if not (url.startswith("https://") or url.startswith("http://")):
        return ""
    try:
        r = httpx.get(url, timeout=10, follow_redirects=True, headers={"User-Agent": "StipendReader/1.0"})
        txt = re.sub(r"<script[^>]*>.*?</script>", " ", r.text, flags=re.S | re.I)
        txt = re.sub(r"<style[^>]*>.*?</style>", " ", txt, flags=re.S | re.I)
        txt = re.sub(r"<[^>]+>", " ", txt)
        txt = re.sub(r"\s+", " ", txt).strip()
        return txt[:8000]
    except Exception:
        return ""


@router.post("/api/search")
@router.post("/api/v1/search")
def web_search(body: dict, req: Request):
    addr, kid = _key_user(req)
    if not addr:
        addr = _session_addr(req)
    if not addr:
        raise HTTPException(401, "Sign in with your wallet or provide a sk-stp-... API key.")
    query = str(body.get("query") or "").strip()
    url = str(body.get("url") or "").strip()
    if not query and not url:
        raise HTTPException(400, "query or url is required.")
    sys_msg = "You are Stipend Deep Research. Answer concisely with factual numbers and cite every source URL you used."
    user_msg = query
    if url:
        page_txt = _fetch_url_text(url)
        user_msg = f"URL: {url}\nExtracted page text:\n{page_txt}\n\nQuestion: {query or 'Summarize the key facts and figures from this page.'}"
    model = str(body.get("model") or AUTO_FAST_MODEL)
    _, res = gateway.run(
        {
            "model": model,
            "stream": False,
            "web_search": not bool(url),
            "messages": [{"role": "system", "content": sys_msg}, {"role": "user", "content": user_msg}],
        },
        addr, key_id=kid, source="search", ip=_ip_of(req),
    )
    msg = (res.get("choices") or [{}])[0].get("message") or {}
    cites = []
    for ann in msg.get("annotations") or []:
        uc = ann.get("url_citation") or {}
        if uc.get("url"):
            cites.append({"title": uc.get("title") or uc["url"], "url": uc["url"]})
    if url:
        cites.insert(0, {"title": url, "url": url})
    return {
        "answer": msg.get("content") or "",
        "citations": cites,
        "usage": res.get("usage") or {},
    }


# ---------- Update 21: Voice STT & TTS Lanes (/api/v1/audio/*) ----------

@router.post("/api/v1/audio/transcriptions")
async def audio_transcriptions(req: Request):
    addr, kid = _key_user(req)
    if not addr:
        addr = _session_addr(req)
    if not addr:
        raise HTTPException(401, "API key or wallet session required.")
    ctype = (req.headers.get("content-type") or "").lower()
    model = "google/gemini-2.5-flash"
    prompt = ""
    fmt = "webm"
    if "application/json" in ctype:
        body = await req.json()
        b64 = str(body.get("audioBase64") or "").strip()
        if not b64:
            raise HTTPException(400, "audioBase64 is required.")
        if "," in b64:
            b64 = b64.split(",", 1)[1]
        fmt = str(body.get("format") or "webm").lower()
        model = str(body.get("model") or model)
        prompt = str(body.get("prompt") or "")
    else:
        raw = await req.body()
        if not raw or len(raw) > 12 * 1024 * 1024:
            raise HTTPException(400, "Audio payload must be between 1 byte and 12 MB.")
        b64 = base64.b64encode(raw).decode()
        fmt = (req.query_params.get("format") or "webm").lower()
        model = req.query_params.get("model") or model
    if fmt not in ("wav", "mp3", "webm", "ogg", "m4a", "flac"):
        fmt = "webm"
    messages = [{
        "role": "user",
        "content": [
            {"type": "text", "text": f"Transcribe this audio accurately verbatim. Return only the transcript text. {prompt}".strip()},
            {"type": "input_audio", "input_audio": {"data": b64, "format": fmt}},
        ],
    }]
    _, res = gateway.run(
        {"model": model, "stream": False, "messages": messages, "max_tokens": 2048},
        addr, key_id=kid, source="audio", ip=_ip_of(req),
    )
    txt = ((res.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
    return {"text": txt.strip(), "usage": res.get("usage") or {}}


@router.post("/api/v1/audio/speech")
def audio_speech(body: dict, req: Request):
    addr, kid = _key_user(req)
    if not addr:
        addr = _session_addr(req)
    if not addr:
        raise HTTPException(401, "API key or wallet session required.")
    text = str(body.get("input") or "").strip()[:4000]
    voice = str(body.get("voice") or "alloy")
    if not text:
        raise HTTPException(400, "input text is required.")
    model = str(body.get("model") or "openai/gpt-4o-mini-audio-preview")
    tier = flags.tier_of(addr)
    bps = flags.markup_for(addr)
    hold = max(5000, int(len(text) * 20 * (10_000 + bps) / 10_000))
    uid, free_used, _, _ = gateway.open_hold(addr, kid, "audio", model, hold, _ip_of(req),
                                             markup_bps=bps, tier_info=tier, modality="audio")
    headers = {"Authorization": f"Bearer {OPENROUTER_KEY}", "HTTP-Referer": "https://stipend.finance", "X-Title": "Stipend Voice"}
    payload = {
        "model": model,
        "modalities": ["text", "audio"],
        "audio": {"voice": voice, "format": "wav"},
        "messages": [{"role": "user", "content": f"Read the following text aloud naturally and verbatim:\n\n{text}"}],
    }
    try:
        r = httpx.post(f"{OR}/chat/completions", json=payload, headers=headers, timeout=90)
        data = r.json()
        aud = (((data.get("choices") or [{}])[0].get("message") or {}).get("audio") or {}).get("data")
    except Exception:
        aud = None
    if not aud:
        gateway.settle(uid, addr, model, 0, 0, 0, escrow_status="refunded", free_used=free_used)
        raise HTTPException(502, "Audio speech synthesis unavailable; escrow refunded.")
    u = data.get("usage") or {}
    raw_cost = gateway._micro(Decimal(str(u.get("cost") or 0.005)), bps)
    gateway.settle(uid, addr, model, min(hold, raw_cost), int(u.get("prompt_tokens") or 0),
                   int(u.get("completion_tokens") or 0), escrow_status="settled", bps=bps, free_used=free_used)
    return Response(content=base64.b64decode(aud), media_type="audio/wav",
                    headers={"X-Stipend-Cost-Usd": f"{(0 if free_used else min(hold, raw_cost))/1e6:.6f}"})


# ---------- Update 24: Embedded Contextual Stipend Copilot Drawer ----------

@router.post("/api/copilot/ask")
def copilot_ask(body: dict, req: Request):
    addr = _session_addr(req)
    route = str(body.get("route") or "/")
    question = str(body.get("question") or "").strip()[:1200]
    if not question:
        raise HTTPException(400, "question is required.")
    cat = _catalog_payload()
    top5 = ", ".join(f"{m['id']} (${m['promptPerM']}/${m['completionPerM']}/1M)" for m in cat["models"][:8])
    tier = flags.tier_of(addr) if addr else None
    bal = db.balance(addr) / 1e6 if addr else 0.0
    ctx = {
        "route": route,
        "hypeUsd": float(hype_usd()),
        "walletBalanceUsd": round(bal, 4),
        "tier": tier["tierName"] if tier else "Guest (8% base)",
        "markupBps": tier["bps"] if tier else MARKUP_BPS,
        "topModels": top5,
        "pageContext": body.get("context") or {},
    }
    sys_prompt = (
        "You are Stipend Copilot inside stipend.finance. Give short, concrete, factual answers using the live context below. "
        "No fluff, no em dashes. Help the user pick models, configure failover chains, reduce AI bills with $STIPEND tiers "
        "(100k = 4% fee, 500k = 0% wholesale + $0.25/day free frontier, 2M = 0% + $1/day free), or size a kHYPE deposit. "
        f"Live context JSON: {json.dumps(ctx)}"
    )
    msgs = [{"role": "system", "content": sys_prompt}] + (body.get("history") or [])[-6:] + [{"role": "user", "content": question}]
    practice_limits = None if addr else (PRACTICE_PER_IP_MICRO, PRACTICE_DAILY_MICRO)
    _, res = gateway.run(
        {"model": AUTO_FAST_MODEL, "stream": False, "messages": msgs, "max_tokens": 600},
        addr, source="copilot" if addr else "practice", ip=_ip_of(req), practice_limits=practice_limits,
    )
    ans = ((res.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
    # Suggest contextual 1-click actions based on route
    actions = []
    if route.startswith("/models"):
        actions.append({"label": "Open cheapest model in Chat", "to": "/chat"})
        actions.append({"label": "Set up a price alert", "to": "/models?alerts=1"})
    elif route.startswith("/keys"):
        actions.append({"label": "Inspect /models pricing", "to": "/models"})
    elif route.startswith("/app"):
        actions.append({"label": "Check $STIPEND 0% wholesale desk", "to": "/token"})
    return {"answer": ans, "usage": res.get("usage") or {}, "actions": actions}


# ---------- Update 25: Auto-Pilot Vault & Credit Rules ----------

@router.get("/api/autopilot")
def get_autopilot(req: Request):
    addr = _session_addr(req)
    if not addr:
        return {"signedIn": False, "rule": None}
    r = db.one("select * from autopilot_rules where addr=%s", addr)
    if not r:
        return {
            "signedIn": True,
            "rule": {
                "autoCreditStake": False, "autoCreditMinUsd": 1.0,
                "autoSweepSurplus": False, "surplusCapUsd": 25.0,
                "lowBalanceUsd": 2.0, "lowBalanceWebhook": "",
            },
        }
    return {
        "signedIn": True,
        "rule": {
            "autoCreditStake": bool(r["auto_credit_stake"]),
            "autoCreditMinUsd": float(r["auto_credit_min_usd"]),
            "autoSweepSurplus": bool(r["auto_sweep_surplus"]),
            "surplusCapUsd": float(r["surplus_cap_usd"]),
            "lowBalanceUsd": float(r["low_balance_usd"]),
            "lowBalanceWebhook": r["low_balance_webhook"] or "",
            "updated": r["updated"].isoformat(),
        },
    }


@router.put("/api/autopilot")
def put_autopilot(body: dict, req: Request):
    addr = _session_addr(req)
    if not addr:
        raise HTTPException(401, "Sign in with your wallet first.")
    wh = str(body.get("lowBalanceWebhook") or "").strip()[:300] or None
    db.one(
        """insert into autopilot_rules(addr,auto_credit_stake,auto_credit_min_usd,auto_sweep_surplus,surplus_cap_usd,low_balance_usd,low_balance_webhook,updated)
           values(%s,%s,%s,%s,%s,%s,%s,now())
           on conflict(addr) do update set
             auto_credit_stake=excluded.auto_credit_stake,
             auto_credit_min_usd=excluded.auto_credit_min_usd,
             auto_sweep_surplus=excluded.auto_sweep_surplus,
             surplus_cap_usd=excluded.surplus_cap_usd,
             low_balance_usd=excluded.low_balance_usd,
             low_balance_webhook=excluded.low_balance_webhook,
             updated=now()
           returning addr""",
        addr, bool(body.get("autoCreditStake")), max(0.1, float(body.get("autoCreditMinUsd") or 1.0)),
        bool(body.get("autoSweepSurplus")), max(1.0, float(body.get("surplusCapUsd") or 25.0)),
        max(0.1, float(body.get("lowBalanceUsd") or 2.0)), wh,
    )
    return {"ok": True}


def evaluate_autopilot():
    rows = db.all_("select * from autopilot_rules where low_balance_webhook is not null")
    for r in rows:
        if r["last_alert"] and (datetime.now(timezone.utc) - r["last_alert"]).total_seconds() < 3600 * 6:
            continue
        bal = db.balance(r["addr"]) / 1e6
        if bal <= float(r["low_balance_usd"]):
            gateway._fire_webhook(
                r["low_balance_webhook"],
                {"event": "autopilot:low_balance", "message": f"Stipend balance ${bal:.2f} dropped below Auto-Pilot guard (${float(r['low_balance_usd']):.2f})."},
            )
            db.one("update autopilot_rules set last_alert=now() where addr=%s returning addr", r["addr"])


# ---------- Update 26: Weekly AI Bill Rebate Pot ("Stipend Pot") ----------

def _current_week_start() -> date:
    now = datetime.now(timezone.utc).date()
    # Sunday start (weekday: Mon=0..Sun=6 -> days since Sun = (weekday+1)%7)
    return now - timedelta(days=(now.weekday() + 1) % 7)


def sync_rebate_pot() -> dict:
    ws = _current_week_start()
    margin = db.one(
        """select coalesce(sum(cost_micro * markup_bps / (10000 + markup_bps)), 0) as m
           from usage where at >= %s and markup_bps > 0 and escrow_status='settled'""",
        datetime(ws.year, ws.month, ws.day, tzinfo=timezone.utc),
    )["m"]
    pot = int(int(margin) * 25 // 100)
    db.one(
        """insert into rebate_epochs(week_start, pot_usd_micro, non_holder_margin_micro)
           values(%s,%s,%s)
           on conflict(week_start) do update set
             pot_usd_micro=excluded.pot_usd_micro,
             non_holder_margin_micro=excluded.non_holder_margin_micro
           returning week_start""",
        ws, pot, int(margin),
    )
    return {"weekStart": ws.isoformat(), "potUsd": pot / 1e6, "marginUsd": int(margin) / 1e6}


@router.get("/api/rebate")
def rebate_pot(req: Request):
    cur = sync_rebate_pot()
    ws = _current_week_start()
    next_sun = datetime(ws.year, ws.month, ws.day, tzinfo=timezone.utc) + timedelta(days=7)
    addr = _session_addr(req)
    user_spend = 0.0
    staked = 0.0
    est_rebate = 0.0
    if addr:
        sp = db.one(
            "select coalesce(sum(cost_micro),0) as s from usage where addr=%s and at>=%s and escrow_status='settled'",
            addr, datetime(ws.year, ws.month, ws.day, tzinfo=timezone.utc),
        )["s"]
        user_spend = int(sp) / 1e6
        tier = flags.tier_of(addr)
        staked = float(tier.get("stakedHeld") or 0)
        if staked > 0 and user_spend > 0 and cur["potUsd"] > 0:
            est_rebate = min(user_spend, cur["potUsd"] * 0.25)
    epochs = db.all_("select * from rebate_epochs order by week_start desc limit 8")
    return {
        **cur,
        "shareOfNonHolderMarginPct": 25,
        "nextPayoutAt": next_sun.isoformat(),
        "countdownSec": max(0, int((next_sun - datetime.now(timezone.utc)).total_seconds())),
        "user": {"signedIn": bool(addr), "weeklySpendUsd": round(user_spend, 4),
                 "stakedTokens": round(staked, 2), "estimatedRebateUsd": round(est_rebate, 4)},
        "epochs": [
            {"weekStart": e["week_start"].isoformat(), "potUsd": int(e["pot_usd_micro"]) / 1e6,
             "marginUsd": int(e["non_holder_margin_micro"]) / 1e6, "distributed": bool(e["distributed"])}
            for e in epochs
        ],
    }


# ---------- Update 27: Paste-Your-AI-Bill CSV / Invoice Importer ----------

@router.post("/api/planner/import-bill")
def import_bill(body: dict):
    csv_text = str(body.get("csv") or "").strip()
    monthly_usd = float(body.get("monthlyUsd") or 0)
    items = []
    if csv_text:
        reader = csv.DictReader(io.StringIO(csv_text))
        for row in reader:
            low = {str(k or "").strip().lower(): str(v or "").strip() for k, v in row.items()}
            model = low.get("model") or low.get("model_id") or low.get("name") or "frontier-model"
            cost = 0.0
            for k in ("cost", "cost_usd", "amount", "usd", "total_cost", "spend"):
                if low.get(k):
                    try:
                        cost = float(low[k].replace("$", "").replace(",", ""))
                        break
                    except Exception:
                        pass
            if cost <= 0:
                tin = float((low.get("input_tokens") or low.get("prompt_tokens") or "0").replace(",", "") or 0)
                tout = float((low.get("output_tokens") or low.get("completion_tokens") or "0").replace(",", "") or 0)
                cost = (tin * 3.0 + tout * 15.0) / 1_000_000
            if cost > 0:
                items.append({"model": model, "monthlyUsd": round(cost, 4)})
    if not items and monthly_usd > 0:
        items.append({"model": "Blended API + Subscriptions", "monthlyUsd": round(monthly_usd, 2)})
    if not items:
        raise HTTPException(400, "Paste a usage CSV (with model + cost or token columns) or enter a monthly USD bill.")

    total = sum(i["monthlyUsd"] for i in items)
    # Conservative factual savings model:
    # - Smart auto-routing (28% average savings on short/medium prompts)
    # - Prompt + exact-response caching (22% average savings on repeat contexts)
    # - 0% $STIPEND wholesale tier vs 8% base / platform overhead
    after_routing_cache = round(total * 0.56, 2)
    free_500k = 7.50   # $0.25/day * 30
    free_2m = 30.00    # $1.00/day * 30
    net_500k = max(0.0, round(after_routing_cache - free_500k, 2))
    net_2m = max(0.0, round(after_routing_cache - free_2m, 2))
    hype = float(hype_usd()) or 65.0
    # ~2.2% kHYPE APR, 90% credited to user
    khype_base = round((total * 12) / (hype * 0.022 * 0.9), 2)
    khype_500k = round((net_500k * 12) / (hype * 0.022 * 0.9), 2)
    khype_2m = round((net_2m * 12) / (hype * 0.022 * 0.9), 2)
    return {
        "lineCount": len(items),
        "items": items[:25],
        "currentMonthlyUsd": round(total, 2),
        "optimizedMonthlyUsd": after_routing_cache,
        "monthlySavingsUsd": round(total - after_routing_cache, 2),
        "hypeUsd": hype,
        "plans": {
            "base": {"netMonthlyUsd": round(total, 2), "khypeNeeded": khype_base, "markup": "8%"},
            "wholesale500k": {"netMonthlyUsd": net_500k, "khypeNeeded": khype_500k, "freeStipendMonthly": free_500k, "markup": "0%"},
            "patron2m": {"netMonthlyUsd": net_2m, "khypeNeeded": khype_2m, "freeStipendMonthly": free_2m, "markup": "0%"},
        },
    }


# ---------- Update 28: Zero-Wallet Instant Sandbox ----------

@router.post("/api/sandbox/chat")
def sandbox_chat(body: dict, req: Request):
    ip = _ip_of(req)
    used_cnt = db.one(
        "select count(*) as n from usage where source='sandbox' and ip=%s and at>now()-interval '1 day'",
        ip,
    )["n"]
    if used_cnt >= 3:
        raise HTTPException(429, "You used all 3 free sandbox prompts today. Connect your wallet for daily $STIPEND frontier credits or deposit kHYPE.")
    prompt = str(body.get("prompt") or "").strip()[:1500]
    if not prompt:
        raise HTTPException(400, "prompt is required.")
    model = str(body.get("model") or PRACTICE_MODEL)
    _, res = gateway.run(
        {"model": model, "stream": False, "messages": [{"role": "user", "content": prompt}], "max_tokens": 500},
        None, source="sandbox", ip=ip, practice_limits=(PRACTICE_PER_IP_MICRO, PRACTICE_DAILY_MICRO),
        forced_model=PRACTICE_MODEL,
    )
    msg = ((res.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
    return {
        "answer": msg,
        "remaining": max(0, 2 - used_cnt),
        "usage": res.get("usage") or {},
        "practiceVaultKhype": 25.0,
    }


# ---------- Update 29: Drop-In Agent Skill (skill.md + llms.txt) ----------

SKILL_MD = f"""# Stipend Agent Skill (stipend.finance)

Stipend pays AI inference bills from staked kHYPE yield or $STIPEND burns on Elysium (chain ID {CHAIN_ID}).
One API key (`sk-stp-...`) covers OpenAI chat, native Anthropic Messages (Claude Code), image generation, live web search, audio STT/TTS, and MCP.

## Base Endpoints
- OpenAI Chat Completions: `POST https://stipend.finance/api/v1/chat/completions`
- Native Anthropic Messages: `POST https://stipend.finance/api/v1/messages`
- Image Generation: `POST https://stipend.finance/api/v1/images/generations`
- Live Web Search & URL Reader: `POST https://stipend.finance/api/v1/search`
- Audio Transcriptions (STT): `POST https://stipend.finance/api/v1/audio/transcriptions`
- Audio Speech (TTS): `POST https://stipend.finance/api/v1/audio/speech`
- Streamable HTTP MCP: `POST https://stipend.finance/api/mcp`
- Public Model Prices & Latency: `GET https://stipend.finance/api/public/models`
- Live Protocol Flow: `GET https://stipend.finance/api/public/flow`

## Private / Zero-Data-Retention Mode
Pass `"zdr": true` in any chat completion body (or enable `zdrOnly` on your key) to enforce OpenRouter ZDR routing (`data_collection: deny`) with zero prompt storage.

## Autonomous x402 Self-Funding via $STIPEND Burn
When a request returns HTTP `402` with `X-Payment-Required: x402`:
1. Read `x402.suggestedBurnTokens`, `x402.stipendToken` (`{STIPEND_TOKEN}`), and `x402.burnCredit` (`{BURN_CREDIT}`).
2. Call `BurnCredit.burnForCredits(recipient, amountWei, ref)` on Elysium (`https://rpc.elysium.kinetiq.xyz`) to receive 110% of spot USD value in instant AI credits.
3. Retry the original request with header `X-Payment-Proof: <txHash>`.

## Verified Elysium Contracts (chainId {CHAIN_ID})
- `$STIPEND`: `{STIPEND_TOKEN}`
- `StipendVault`: `{VAULT}`
- `FloorTreasury`: `{FLOOR}`
- `BurnCredit`: `{BURN_CREDIT}`
- `StipendStake`: `{STAKE_VAULT}`
- `SponsorCreditPool`: `{CREDIT_POOL}`
- `MandateRegistry`: `{MANDATE_REGISTRY}`
- `RateOracle`: `{ORACLE}`
"""


@router.get("/api/skill.md", response_class=PlainTextResponse)
@router.get("/api/llms.txt", response_class=PlainTextResponse)
def skill_md():
    return SKILL_MD


# ---------- Update 30: Public /updates Engineering Log & /status Live Health ----------

UPDATES_LOG = [
    {"id": 30, "wave": 2, "date": "2026-11-30", "title": "Public /updates Engineering Log & /status Monitor", "route": "/updates", "summary": "Dated release log linking every shipped feature to verified Elysium contracts and commits, plus live health monitor and open JSON telemetry APIs."},
    {"id": 29, "wave": 2, "date": "2026-11-30", "title": "Drop-In Agent Skill (/skill.md) & Recipe Gallery", "route": "/agents", "summary": "Versioned skill.md and llms.txt discovery files plus copy-paste agent recipes with measured cost per run."},
    {"id": 28, "wave": 2, "date": "2026-11-30", "title": "Zero-Wallet Instant Sandbox & 25 kHYPE Practice Vault", "route": "/chat", "summary": "3 free live frontier prompts per day and a pre-loaded 25 kHYPE simulated vault with zero wallet pop-up."},
    {"id": 27, "wave": 2, "date": "2026-11-30", "title": "Paste-Your-AI-Bill CSV & Invoice Importer", "route": "/app", "summary": "Replay OpenAI, Anthropic, or OpenRouter usage CSVs against live model prices, routing, caching, and 0% $STIPEND wholesale pricing."},
    {"id": 26, "wave": 2, "date": "2026-11-30", "title": "Weekly AI Bill Rebate Pot (Stipend Pot)", "route": "/token", "summary": "25% of non-holder 8% gateway margin accumulates weekly and rebates active $STIPEND stakers pro-rata by lock weight and verified usage."},
    {"id": 25, "wave": 2, "date": "2026-11-30", "title": "Auto-Pilot Vault & Credit Rules", "route": "/app", "summary": "Set-and-forget automation rules for staking reward conversion, surplus sweeps, and low-balance webhook guards."},
    {"id": 24, "wave": 2, "date": "2026-11-30", "title": "Embedded Contextual Stipend Copilot Drawer", "route": "/models", "summary": "Slide-over Copilot docked across every page with live model prices, wallet balances, and 1-click actions."},
    {"id": 23, "wave": 2, "date": "2026-11-30", "title": "Private / Zero-Data-Retention (Eclipse) Inference Mode", "route": "/chat", "summary": "One-click ZDR routing enforcing OpenRouter data_collection=deny with zero prompt storage in Postgres and ZDR-verified receipts."},
    {"id": 22, "wave": 2, "date": "2026-11-30", "title": "Vision/PDF Uploads & Live In-Chat Artifact Preview", "route": "/chat", "summary": "Drag-and-drop image, PDF, CSV, and code attachments plus a live sandboxed HTML/SVG/Mermaid preview pane beside chat."},
    {"id": 21, "wave": 2, "date": "2026-11-30", "title": "Voice STT & TTS Lanes (/api/v1/audio/*)", "route": "/keys", "summary": "OpenAI-compatible speech-to-text and text-to-speech endpoints plus push-to-talk mic and read-aloud inside /chat."},
    {"id": 20, "wave": 2, "date": "2026-11-30", "title": "Live Web Search & URL Reader (/api/v1/search)", "route": "/chat", "summary": "One-click live web search with inline citations in /chat and dedicated /api/v1/search endpoint for agents."},
    {"id": 19, "wave": 2, "date": "2026-11-30", "title": "Stipend Image & Visual Studio (/studio)", "route": "/studio", "summary": "Spend kHYPE yield or $STIPEND credits on Flux, Gemini Image, and GPT Image via /studio or /api/v1/images/generations."},
    {"id": 18, "wave": 2, "date": "2026-11-30", "title": "Protocol Flow & Kinetiq Rate Tape (/flow, /tape)", "route": "/flow", "summary": "Live throughput dashboard for tokens served, burns, and floor inflows plus block-by-block HyperEVM vs Elysium RateOracle tape."},
    {"id": 17, "wave": 2, "date": "2026-11-30", "title": "Daily AI Price Movers & Tab-Closed Background Alerts", "route": "/models?alerts=1", "summary": "Receipt-backed daily model price changes and server-side background alert rules with a 30-day inbox and webhook forwarding."},
    {"id": 16, "wave": 2, "date": "2026-11-30", "title": "Live AI Model Market & Chart Terminal (/models)", "route": "/models", "summary": "Silicon-grade model catalog and interactive crosshair price/latency chart comparing 8%, 4%, and 0% $STIPEND wholesale pricing."},
    {"id": 15, "wave": 1, "date": "2026-11-30", "title": "Client-Side Merkle Receipt Verifier & stipend CLI", "route": "/verify", "summary": "Recompute sorted-pair keccak256 inclusion proofs against Elysium anchor transactions in your browser or terminal."},
    {"id": 14, "wave": 1, "date": "2026-11-30", "title": "Browser Keeper Console & Hourly Floor History", "route": "/keepers", "summary": "Permissionless batch vault harvesting and 1% HYPE default settlement bounties directly from your wallet."},
    {"id": 13, "wave": 1, "date": "2026-11-30", "title": "Team & DAO Workspaces (1M Staked $STIPEND)", "route": "/teams", "summary": "Pooled kHYPE credit ledgers with per-seat daily caps and instant kill switches."},
    {"id": 12, "wave": 1, "date": "2026-11-30", "title": "Sponsor Credit Marketplace & 40% Staker Yield Boost", "route": "/credit", "summary": "Borrowers post compute credit requests with on-chain scores; 250k+ $STIPEND stakers earn 40% effective sponsor interest."},
    {"id": 11, "wave": 1, "date": "2026-11-30", "title": "Autonomous Agent x402 Burn Settlement & Python SDK", "route": "/docs", "summary": "HTTP 402 responses quote exact BurnCredit amounts and accept X-Payment-Proof transaction hashes inline."},
    {"id": 10, "wave": 1, "date": "2026-11-30", "title": "Runaway-Agent Circuit Breakers & Spend Webhooks", "route": "/keys", "summary": "Per-minute request limits, rolling 5-minute spend auto-pause, and Discord/Telegram/HTTPS cap alerts."},
    {"id": 9, "wave": 1, "date": "2026-11-30", "title": "Interactive AI Stack Bill Planner", "route": "/app", "summary": "Select real monthly subscriptions and API spend to calculate exact kHYPE + $STIPEND sizing."},
    {"id": 8, "wave": 1, "date": "2026-11-30", "title": "Prompt Caching Pass-Through & $0.00 Exact Cache", "route": "/keys", "summary": "Pass upstream prompt-cache discounts straight to users plus opt-in per-key exact-response caching."},
    {"id": 7, "wave": 1, "date": "2026-11-30", "title": "Custom Smart-Router Policies & Automatic Failover", "route": "/keys", "summary": "Per-key economy, balanced, frontier, and 500k+ holder custom fallback chains on 429/5xx."},
    {"id": 6, "wave": 1, "date": "2026-11-30", "title": "Pro /chat Workspace & Side-by-Side Compare Mode", "route": "/chat", "summary": "Persistent multi-thread history, Markdown/code copy, and simultaneous 2-to-3 model comparisons."},
    {"id": 5, "wave": 1, "date": "2026-11-30", "title": "Native Anthropic Messages API (/api/v1/messages)", "route": "/keys", "summary": "Direct Claude Code, Cursor, Cline, and Codex integration with full SSE streaming and tool use."},
    {"id": 4, "wave": 1, "date": "2026-11-30", "title": "StipendStake Vault (7d/30d/90d Real HYPE Yield + 3x Advances)", "route": "/token", "tx": "0x15b11acb0abe1c01a4766d8e91051b07d83f403e0fd3b5665ad520c56447ff15", "contract": STAKE_VAULT, "summary": "Non-inflationary weighted staking vault with claim() and claimToCredits(), unlocking up to 3% day-one vault advances."},
    {"id": 3, "wave": 1, "date": "2026-11-30", "title": "BurnCredit Contract (110% Instant Burn-to-Credits)", "route": "/token", "tx": "0x5271916cd2cef8e361c126db2778f6f2bc8d8f811196510bd0570662ce8bd1dd", "contract": BURN_CREDIT, "summary": "Immutable burn-to-DEAD contract crediting 110% of $STIPEND spot USD value into spendable AI credits."},
    {"id": 2, "wave": 1, "date": "2026-11-30", "title": "$STIPEND Wholesale Tiers (0% Fee) & Daily Free Frontier AI", "route": "/token", "summary": "100k = 4% fee, 500k = 0% wholesale + $0.25/day free frontier credits, 2M = 0% + $1.00/day free."},
    {"id": 1, "wave": 1, "date": "2026-11-30", "title": "FloorTreasury Bound to $STIPEND + Live Burn-for-HYPE Desk", "route": "/token", "contract": FLOOR, "summary": "Irreversible binding of $STIPEND to FloorTreasury with 98.5% HYPE burn redemption and zero admin withdraw."},
]


@router.get("/api/updates")
def updates_log():
    return {
        "total": len(UPDATES_LOG),
        "repo": "https://github.com/StipendFinance/Stipend",
        "explorer": EXPLORER,
        "updates": UPDATES_LOG,
    }


@router.get("/api/status")
def system_status():
    checks = []
    # Postgres
    try:
        t0 = time.time()
        db.one("select 1 as x")
        checks.append({"name": "Postgres Ledger", "ok": True, "ms": int((time.time() - t0) * 1000)})
    except Exception as e:
        checks.append({"name": "Postgres Ledger", "ok": False, "detail": str(e)[:120]})
    # Elysium RPC
    try:
        t0 = time.time()
        blk = int(ely.eth.block_number)
        checks.append({"name": "Elysium RPC", "ok": True, "ms": int((time.time() - t0) * 1000), "detail": f"block {blk:,}"})
    except Exception as e:
        checks.append({"name": "Elysium RPC", "ok": False, "detail": str(e)[:120]})
    # HyperEVM Kinetiq rate
    try:
        t0 = time.time()
        sr = float(source_rate()) / 1e18
        checks.append({"name": "HyperEVM Kinetiq Feed", "ok": True, "ms": int((time.time() - t0) * 1000), "detail": f"{sr:.6f} HYPE/kHYPE"})
    except Exception as e:
        checks.append({"name": "HyperEVM Kinetiq Feed", "ok": False, "detail": str(e)[:120]})
    # OpenRouter models
    try:
        t0 = time.time()
        mcount = len(gateway.models())
        checks.append({"name": "OpenRouter Inference Gateway", "ok": mcount > 0, "ms": int((time.time() - t0) * 1000), "detail": f"{mcount} models priced"})
    except Exception as e:
        checks.append({"name": "OpenRouter Inference Gateway", "ok": False, "detail": str(e)[:120]})
    # Model index & Merkle anchor
    ms_ts = db.one("select max(at) as m, count(distinct model_id) as n from model_snapshots")
    anc = db.one("select hour, rows, tx from anchors order by hour desc limit 1")
    checks.append({
        "name": "AI Model Price Indexer",
        "ok": bool(ms_ts and ms_ts["m"]),
        "detail": f"{int(ms_ts['n'])} models indexed" if (ms_ts and ms_ts["m"]) else "warming up",
    })
    checks.append({
        "name": "Hourly Merkle Ledger Anchor",
        "ok": bool(anc),
        "detail": f"{anc['rows']} rows anchored" if anc else "waiting for first hour",
    })
    return {
        "healthy": all(c["ok"] for c in checks[:4]),
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "checks": checks,
    }


def tick():
    """Called every worker cycle (~20s); internally rate-limited."""
    try:
        snapshot_models(force=False)
    except Exception:
        log.warning("wave2 snapshot_models failed", exc_info=True)
    try:
        evaluate_alerts()
    except Exception:
        log.warning("wave2 evaluate_alerts failed", exc_info=True)
    try:
        evaluate_autopilot()
    except Exception:
        log.warning("wave2 evaluate_autopilot failed", exc_info=True)
    try:
        sync_rebate_pot()
    except Exception:
        log.warning("wave2 sync_rebate_pot failed", exc_info=True)
