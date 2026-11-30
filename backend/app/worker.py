"""Keeper loop: index vault, credit pool & floor events into the ledger, relay the kHYPE rate,
harvest yield, and anchor each hour of the ledger on Elysium."""
import json
import logging
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from web3 import Web3

from . import db, jobs, pro, wave2
from .chain import (burn_credit, credit_pool, ely, floor_contract, hype_usd, keeper, oracle, send,
                    send_data, source_rate, stake_vault, vault)
from .config import (BURN_BONUS_BPS, BURN_CREDIT, CREDIT_POOL, FLOOR, STAKE_VAULT, START_BLOCK,
                     TOKENOMICS_BLOCK, UPGRADES_BLOCK, USER_SHARE_BPS, VAULT)

log = logging.getLogger("worker")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

CHUNK = 20_000
RATE_EVERY = 45 * 60
HARVEST_EVERY = 60 * 60


def _ts(block_number: int) -> datetime:
    b = ely.eth.get_block(block_number)
    return datetime.fromtimestamp(b["timestamp"], timezone.utc)


def credit_usd(hype_wei: int) -> int:
    """HYPE value (1e18) -> user's share in micro-USD."""
    usd = Decimal(hype_wei) / Decimal(10**18) * hype_usd()
    return int(usd * Decimal(USER_SHARE_BPS) / Decimal(10_000) * Decimal(1_000_000))


def index_events():
    v = vault()
    row = db.one("select block from cursor where name='vault'")
    start = row["block"] + 1 if row else START_BLOCK
    head = ely.eth.block_number
    if start > head:
        return
    end = min(head, start + CHUNK)
    names = ["Deposited", "Withdrawn", "Harvested", "Advanced"]
    found = []
    for n in names:
        ev = getattr(v.events, n)
        for lg in ev.get_logs(from_block=start, to_block=end):
            found.append((n, lg))
    found.sort(key=lambda x: (x[1]["blockNumber"], x[1]["logIndex"]))
    ts_cache: dict[int, datetime] = {}
    with db.tx() as c:
        for n, lg in found:
            bn = lg["blockNumber"]
            at = ts_cache.setdefault(bn, _ts(bn))
            txh = "0x" + lg["transactionHash"].hex().removeprefix("0x")
            ref = f"{txh}:{lg['logIndex']}"
            a = dict(lg["args"])
            user = a["user"].lower()
            data = {k: str(val) for k, val in a.items() if k != "user"}
            data["hype_usd"] = str(hype_usd())
            ins = c.execute(
                "insert into chain_events(ref,block,tx,kind,addr,data,at) values(%s,%s,%s,%s,%s,%s,%s)"
                " on conflict do nothing returning ref",
                (ref, bn, txh, n, user, json.dumps(data), at)).fetchone()
            if not ins:
                continue
            if n == "Harvested":
                net = int(a["hypeValue"]) - int(a["debtRepaid"])
                if net > 0:
                    c.execute("insert into ledger(addr,kind,usd_micro,ref,meta,at) values(%s,'yield',%s,%s,%s,%s)"
                              " on conflict do nothing",
                              (user, credit_usd(net), ref, json.dumps({"hype": str(net), "tx": txh}), at))
            elif n == "Advanced":
                c.execute("insert into ledger(addr,kind,usd_micro,ref,meta,at) values(%s,'advance',%s,%s,%s,%s)"
                          " on conflict do nothing",
                          (user, credit_usd(int(a["hypeAmount"])), ref,
                           json.dumps({"hype": str(a["hypeAmount"]), "tx": txh}), at))
        c.execute("insert into cursor(name,block) values('vault',%s) on conflict(name) do update set block=excluded.block",
                  (end,))
    if found:
        log.info("indexed %d vault events up to %d", len(found), end)


def index_upgrade_events():
    if not (CREDIT_POOL or FLOOR):
        return
    row = db.one("select block from cursor where name='upgrades'")
    start = row["block"] + 1 if row else UPGRADES_BLOCK
    head = ely.eth.block_number
    if start > head:
        return
    end = min(head, start + CHUNK)
    found = []
    if CREDIT_POOL:
        cp = credit_pool()
        for n in ("LineOpened", "LineClosed", "CreditDrawn", "CreditRepaid", "DefaultSettled"):
            ev = getattr(cp.events, n)
            for lg in ev.get_logs(from_block=start, to_block=end):
                found.append((n, lg))
    if FLOOR:
        fl = floor_contract()
        for n in ("ReserveDeposited", "Redeemed", "TokenBound"):
            ev = getattr(fl.events, n)
            for lg in ev.get_logs(from_block=start, to_block=end):
                found.append((n, lg))
    found.sort(key=lambda x: (x[1]["blockNumber"], x[1]["logIndex"]))
    ts_cache: dict[int, datetime] = {}
    with db.tx() as c:
        for n, lg in found:
            bn = lg["blockNumber"]
            at = ts_cache.setdefault(bn, _ts(bn))
            txh = "0x" + lg["transactionHash"].hex().removeprefix("0x")
            ref = f"{txh}:{lg['logIndex']}"
            a = dict(lg["args"])
            addr = (a.get("borrower") or a.get("user") or a.get("sponsor") or a.get("from") or "0x0").lower()
            data = {k: str(val) for k, val in a.items()}
            data["hype_usd"] = str(hype_usd())
            ins = c.execute(
                "insert into chain_events(ref,block,tx,kind,addr,data,at) values(%s,%s,%s,%s,%s,%s,%s)"
                " on conflict do nothing returning ref",
                (ref, bn, txh, n, addr, json.dumps(data), at)).fetchone()
            if not ins:
                continue
            if n == "CreditDrawn":
                amt = int(a["amountHype"])
                c.execute(
                    "insert into ledger(addr,kind,usd_micro,ref,meta,at) values(%s,'credit_draw',%s,%s,%s,%s) on conflict do nothing",
                    (addr, credit_usd(amt), ref, json.dumps({"hype": str(amt), "lineId": str(a["lineId"]), "tx": txh}), at),
                )
        c.execute("insert into cursor(name,block) values('upgrades',%s) on conflict(name) do update set block=excluded.block",
                  (end,))
    if found:
        log.info("indexed %d upgrade events up to %d", len(found), end)


def index_tokenomics_events():
    if not (BURN_CREDIT or STAKE_VAULT):
        return
    row = db.one("select block from cursor where name='tokenomics'")
    start = row["block"] + 1 if row else TOKENOMICS_BLOCK
    head = ely.eth.block_number
    if start > head:
        return
    end = min(head, start + CHUNK)
    found = []
    bc = burn_credit()
    if bc:
        for lg in bc.events.CreditsBurned.get_logs(from_block=start, to_block=end):
            found.append(("CreditsBurned", lg))
    sv = stake_vault()
    if sv:
        for n in ("Staked", "Unstaked", "RewardNotified", "RewardClaimed", "RewardCredited"):
            ev = getattr(sv.events, n)
            for lg in ev.get_logs(from_block=start, to_block=end):
                found.append((n, lg))
    found.sort(key=lambda x: (x[1]["blockNumber"], x[1]["logIndex"]))
    ts_cache: dict[int, datetime] = {}
    with db.tx() as c:
        for n, lg in found:
            bn = lg["blockNumber"]
            at = ts_cache.setdefault(bn, _ts(bn))
            txh = "0x" + lg["transactionHash"].hex().removeprefix("0x")
            ref = f"{txh}:{lg['logIndex']}"
            a = dict(lg["args"])
            addr = (a.get("user") or a.get("from") or "0x0").lower()
            data = {k: (val.hex() if isinstance(val, (bytes, bytearray)) else str(val)) for k, val in a.items()}
            if n == "CreditsBurned":
                usd_m = pro.burn_credit_usd_micro(int(a["tokenAmount"]))
                data["usd_micro"] = str(usd_m)
                ins = c.execute(
                    "insert into chain_events(ref,block,tx,kind,addr,data,at) values(%s,%s,%s,%s,%s,%s,%s) on conflict do nothing returning ref",
                    (ref, bn, txh, n, addr, json.dumps(data), at),
                ).fetchone()
                if ins:
                    c.execute(
                        "insert into ledger(addr,kind,usd_micro,ref,meta,at) values(%s,'burn_credit',%s,%s,%s,%s) on conflict do nothing",
                        (addr, usd_m, ref, json.dumps({"tokens": str(a["tokenAmount"]), "burnId": str(a["burnId"]), "tx": txh, "bonusBps": BURN_BONUS_BPS}), at),
                    )
            else:
                ins = c.execute(
                    "insert into chain_events(ref,block,tx,kind,addr,data,at) values(%s,%s,%s,%s,%s,%s,%s) on conflict do nothing returning ref",
                    (ref, bn, txh, n, addr, json.dumps(data), at),
                ).fetchone()
                if ins and n == "RewardCredited":
                    hype_w = int(a["hypeAmount"])
                    usd_m = int(Decimal(hype_w) / Decimal(10**18) * hype_usd() * Decimal(1_000_000))
                    c.execute(
                        "insert into ledger(addr,kind,usd_micro,ref,meta,at) values(%s,'stake_credit',%s,%s,%s,%s) on conflict do nothing",
                        (addr, usd_m, ref, json.dumps({"hype": str(hype_w), "tx": txh}), at),
                    )
        c.execute("insert into cursor(name,block) values('tokenomics',%s) on conflict(name) do update set block=excluded.block", (end,))
    if found:
        log.info("indexed %d tokenomics events up to %d", len(found), end)


def relay_rate(force=False):
    o = oracle()
    cur, at, dropped = o.functions.latest().call()
    src = source_rate()
    age = time.time() - at
    if src == cur and age < RATE_EVERY and not force:
        return cur
    step = o.functions.maxStep().call()
    if src > cur + cur * step // 10**18:
        log.error("source rate %s jumped above step from %s; not posting", src, cur)
        return cur
    h = send(o.functions.post(src), gas=120_000)
    db.one("insert into rate_posts(rate,tx) values(%s,%s) returning id", Decimal(src) / Decimal(10**18), h)
    log.info("posted rate %s tx %s", src, h)
    return src


def harvest_all():
    v = vault()
    o = oracle()
    rate, _, dropped = o.functions.latest().call()
    if dropped or v.functions.paused().call():
        return
    users = [r["addr"] for r in db.all_("select distinct addr from chain_events where kind='Deposited'")]
    todo = []
    for u in users:
        s = v.functions.surplusAt(Web3.to_checksum_address(u), rate).call()
        if s > 0:
            todo.append(Web3.to_checksum_address(u))
    for i in range(0, len(todo), 40):
        h = send(v.functions.harvest(todo[i:i + 40]), gas=120_000 + 90_000 * len(todo[i:i + 40]))
        log.info("harvested %d users tx %s", len(todo[i:i + 40]), h)


def merkle_root(leaves: list[bytes]) -> bytes:
    if not leaves:
        return b"\x00" * 32
    layer = [Web3.keccak(x) for x in leaves]
    while len(layer) > 1:
        nxt = []
        for i in range(0, len(layer), 2):
            a = layer[i]
            b = layer[i + 1] if i + 1 < len(layer) else a
            nxt.append(Web3.keccak(min(a, b) + max(a, b)))
        layer = nxt
    return layer[0]


def leaf(r) -> bytes:
    return f"{r['id']}|{r['addr']}|{r['kind']}|{r['usd_micro']}|{r['ref']}".encode()


def anchor_hour():
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    hour = now - timedelta(hours=1)
    if db.one("select 1 as x from anchors where hour=%s", hour):
        return
    rows = db.all_("select id,addr,kind,usd_micro,ref from ledger where at>=%s and at<%s order by id", hour, now)
    root = merkle_root([leaf(r) for r in rows])
    h = send_data(b"stipend:ledger:" + int(hour.timestamp()).to_bytes(8, "big") + root) if rows else None
    db.one("insert into anchors(hour,root,rows,tx) values(%s,%s,%s,%s) on conflict do nothing returning hour",
           hour, "0x" + root.hex(), len(rows), h)
    log.info("anchored %s rows=%d tx=%s", hour, len(rows), h)


def record_price():
    t = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    db.one("insert into prices(at,hype_usd) values(%s,%s) on conflict do nothing returning at", t, hype_usd())


def main():
    db.init()
    if not VAULT:
        log.error("no vault address configured; idle")
        while True:
            time.sleep(60)
    log.info("worker up, keeper %s", keeper().address if keeper() else None)
    last_rate = last_harvest = last_price = 0.0
    while True:
        try:
            index_events()
            index_upgrade_events()
            index_tokenomics_events()
            if time.time() - last_rate > 300:
                relay_rate()
                last_rate = time.time()
            if time.time() - last_harvest > HARVEST_EVERY:
                harvest_all()
                last_harvest = time.time()
                index_events()
            if time.time() - last_price > 300:
                record_price()
                last_price = time.time()
            anchor_hour()
            jobs.tick()
            wave2.tick()
        except Exception:
            log.exception("loop error")
        time.sleep(20)


if __name__ == "__main__":
    main()
