"""Worker jobs for the post-launch drops: kHYPE holder index (drop 1), daily markup feed to the
floor (drop 3) and post drafts for X (every live drop)."""
import logging
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from web3 import Web3

from . import db, flags
from .chain import ely, floor_contract, hype_usd, keeper, send
from .config import KHYPE

log = logging.getLogger("jobs")

TRANSFER = Web3.keccak(text="Transfer(address,address,uint256)")
ZERO = "0x" + "0" * 40


# ---------- kHYPE holders ----------

def index_khype(max_chunks: int = 8):
    row = db.one("select block from cursor where name='khype'")
    start = row["block"] + 1 if row else 0
    head = ely.eth.block_number
    span = 500_000
    for _ in range(max_chunks):
        if start > head:
            return
        end = min(head, start + span - 1)
        try:
            logs = ely.eth.get_logs({"address": Web3.to_checksum_address(KHYPE), "fromBlock": start,
                                     "toBlock": end, "topics": [TRANSFER]})
        except Exception as e:
            if span > 2_000:
                span //= 4
                continue
            raise e
        deltas: dict[str, Decimal] = {}
        for lg in logs:
            frm = "0x" + lg["topics"][1].hex().removeprefix("0x")[-40:]
            to = "0x" + lg["topics"][2].hex().removeprefix("0x")[-40:]
            v = Decimal(int(lg["data"].hex().removeprefix("0x") or "0", 16)) / Decimal(10**18)
            if frm != ZERO:
                deltas[frm] = deltas.get(frm, Decimal(0)) - v
            if to != ZERO:
                deltas[to] = deltas.get(to, Decimal(0)) + v
        with db.tx() as c:
            for a, d in deltas.items():
                c.execute("""insert into khype_holders(addr,bal,first_block,last_block) values(%s,%s,%s,%s)
                    on conflict(addr) do update set bal=khype_holders.bal+excluded.bal, last_block=excluded.last_block""",
                          (a, d, start, end))
            c.execute("insert into cursor(name,block) values('khype',%s) on conflict(name) do update set block=excluded.block",
                      (end,))
        if logs:
            log.info("khype: %d transfers in %d..%d", len(logs), start, end)
        start = end + 1


# ---------- markup -> floor (drop 3) ----------

FEED_SHARE_BPS = 5_000  # half of the markup
GAS_BUFFER = 5 * 10**17  # keep 0.5 HYPE in the keeper for gas


def feed_floor():
    if not flags.live(3):
        return
    fl = floor_contract()
    if not fl or not keeper():
        return
    day = (datetime.now(timezone.utc) - timedelta(days=1)).date()
    if db.one("select 1 x from floor_feeds where day=%s", day):
        return
    r = db.one("""select coalesce(sum(cost_micro * markup_bps::numeric / (10000 + markup_bps)),0) m from usage
        where addr is not null and escrow_status='settled' and at>=%s and at<%s""",
               datetime(day.year, day.month, day.day, tzinfo=timezone.utc),
               datetime(day.year, day.month, day.day, tzinfo=timezone.utc) + timedelta(days=1))
    markup_micro = int(r["m"])
    usd = Decimal(markup_micro) / Decimal(10**6) * Decimal(FEED_SHARE_BPS) / Decimal(10_000)
    cap = Decimal(str(flags.get("floor_feed_cap_hype", 5)))
    hype = min(usd / hype_usd(), cap) if usd > 0 else Decimal(0)
    wei = int(hype * Decimal(10**18))
    tx = None
    if wei >= 10**15:  # at least 0.001 HYPE, or it is not worth the gas
        bal = ely.eth.get_balance(keeper().address)
        if bal - wei < GAS_BUFFER:
            log.warning("floor feed: keeper balance %s too low for %s", bal, wei)
            return
        tx = send(fl.functions.depositReserve(), gas=120_000, value=wei)
        log.info("floor feed %s: %s HYPE tx %s", day, hype, tx)
    db.one("insert into floor_feeds(day,markup_usd_micro,hype_wei,tx) values(%s,%s,%s,%s) on conflict do nothing returning id",
           day, markup_micro, wei, tx)


# ---------- post drafts ----------

def _draft(kind: str, text: str):
    day = datetime.now(timezone.utc).date()
    db.one("insert into post_drafts(kind,day,text) values(%s,%s,%s) on conflict do nothing returning id", kind, day, text)


def _usd(v: float) -> str:
    return f"${v:,.2f}" if v < 1000 else f"${v:,.0f}"


def draft_posts():
    """Fills post_drafts once a day per live drop, and once per floor event. Read them with
    `python -m app.ops posts`."""
    from . import drops
    now = datetime.now(timezone.utc)
    T = flags.ticker()
    explorer = "https://elysium.kinetiq.xyz/tx/"
    if now.hour >= 1:  # daily posts, after the first hour of the UTC day
        if flags.live(1):
            b = drops.yield_board()
            _draft("yield24", f"kHYPE on Elysium earned {_usd(b['earned24Usd'])} in yield in the last 24h.\n\n"
                              f"That's {b['chats24']:,} Sonnet chats. Deposit and let it pay your AI bill.\n\n"
                              "stipend.finance/yield")
        if flags.live(0):
            f = db.one("select coalesce(sum((data->>'amount')::numeric),0) s from chain_events where kind='ReserveDeposited' and at>now()-interval '1 day'")
            if f and Decimal(f["s"]) > 0:
                _draft("floor24", f"{Decimal(f['s']) / Decimal(10**18):,.4f} HYPE went into the {T} floor in the last 24h.\n\n"
                                  f"Burn {T} any time for 98.5% of its backing.\n\nstipend.finance/token")
        if flags.live(5):
            a = drops.agents()
            if a["calls24"]:
                _draft("agents24", f"{a['active24']} agents ran on Stipend credits today. {a['calls24']:,} requests, "
                                   f"{_usd(a['spend24Usd'])} of AI, all paid by staking yield.\n\nstipend.finance/agents")
        s = db.one("""select (select coalesce(sum(usd_micro),0) from ledger where kind='yield' and at>now()-interval '7 days') earned,
            (select count(*) from usage where at>now()-interval '7 days') reqs""")
        if now.weekday() == 0 and (int(s["earned"]) > 0 or s["reqs"] > 0):
            _draft("week", f"This week on Stipend:\n\n{_usd(int(s['earned']) / 1e6)} in credits earned from kHYPE yield\n"
                           f"{s['reqs']:,} AI requests served\n\nstipend.finance")
    if flags.live(0):
        for e in db.all_("""select ref, tx, data from chain_events where kind='Redeemed' and at>now()-interval '1 day'
                and not exists (select 1 from post_drafts p where p.kind='redeem:'||chain_events.ref)"""):
            burned = Decimal(e["data"]["tokenBurned"]) / Decimal(10 ** (flags.token() or {}).get("decimals", 18))
            hype = Decimal(e["data"]["hypeOut"]) / Decimal(10**18)
            _draft("redeem:" + e["ref"], f"Someone just burned {burned:,.0f} {T} for {hype:,.4f} HYPE.\n\n"
                                         f"Every burn raises the backing of every {T} left.\n\n{explorer}{e['tx']}")


def snapshot_floor():
    """Record hourly FloorTreasury reserve, circulating supply, backing per 1M $STIPEND, and burns."""
    from . import drops
    from .chain import burn_credit, eth_balance_fn, multicall
    fl = floor_contract()
    if not fl:
        return
    hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    if db.one("select 1 x from floor_snapshots where hour=%s", hour):
        return
    calls = [eth_balance_fn(fl.address), fl.functions.circulatingSupply(),
             fl.functions.backingPerToken(), fl.functions.totalBurnedTokens()]
    bc = burn_credit()
    if bc:
        calls.append(bc.functions.totalBurned())
    vals = multicall(calls)
    res_h = Decimal(vals[0] or 0) / Decimal(10**18)
    circ = Decimal(vals[1] or 0) / Decimal(10**18)
    bpt = Decimal(vals[2] or 0) / Decimal(10**18)
    burned = (Decimal(vals[3] or 0) + Decimal(vals[4] or 0 if len(vals) > 4 else 0)) / Decimal(10**18)
    mkt = drops.market() or {}
    spot = Decimal(str(mkt["priceUsd"])) if mkt.get("priceUsd") else None
    px = hype_usd()
    db.one(
        """insert into floor_snapshots(hour,reserve_hype,circulating,backing_per_m,total_burned,spot_usd,hype_usd)
           values(%s,%s,%s,%s,%s,%s,%s) on conflict do nothing returning hour""",
        hour, res_h, circ, bpt * Decimal(1_000_000), burned, spot, px,
    )
    # Also prune expired response cache entries
    db.one("delete from response_cache where expires<now() returning cache_key")


_last: dict[str, float] = {}


def tick():
    """Called from the worker loop every 20 s; each job keeps its own pace."""
    for name, every, fn in (
        ("khype", 60, index_khype),
        ("floor", 600, feed_floor),
        ("snapshot", 900, snapshot_floor),
        ("posts", 900, draft_posts),
    ):
        if time.time() - _last.get(name, 0) < every:
            continue
        _last[name] = time.time()
        try:
            fn()
        except Exception:
            log.exception("job %s failed", name)
