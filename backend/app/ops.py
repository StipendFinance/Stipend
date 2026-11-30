"""Launch-day controls. Run inside the api container (ops/drop.sh does that for you):

  python -m app.ops status
  python -m app.ops launch <CA>          # store the token, drop 0 live (bind the floor first: ops/launch.sh)
  python -m app.ops drop <N> [off]       # turn a drop on or off (1..6)
  python -m app.ops tiers 2500000:0,500000:400   # holder tiers, tokens:markup_bps
  python -m app.ops feedcap 5            # max HYPE the markup feed sends to the floor per day
  python -m app.ops pool add <name> <token> <min_hold> <daily_usd> <budget_usd> [funding_tx]
  python -m app.ops pool off <id> | pool list
  python -m app.ops posts [all]          # post drafts made from live numbers
  python -m app.ops posts used <id>
"""
import sys
from datetime import datetime, timezone
from decimal import Decimal

from web3 import Web3

from . import db, flags
from .chain import ely, floor_contract, keeper


def _meta(addr: str) -> dict:
    a = Web3.to_checksum_address(addr)
    if len(ely.eth.get_code(a)) == 0:
        raise SystemExit(f"{a} has no contract code on Elysium.")
    c = ely.eth.contract(address=a, abi=flags.ERC20_META)
    return {"address": a.lower(), "symbol": c.functions.symbol().call(), "name": c.functions.name().call(),
            "decimals": int(c.functions.decimals().call()), "supply": str(c.functions.totalSupply().call())}


def status():
    print("drops live:", flags.drops() or "none")
    tok = flags.token()
    print("token:", tok or "not set")
    print("tiers:", flags.tiers())
    fl = floor_contract()
    if fl:
        bound = fl.functions.tokenBound().call()
        print("floor bound:", bound, fl.functions.token().call() if bound else "")
        print("floor reserve HYPE:", Decimal(ely.eth.get_balance(fl.address)) / Decimal(10**18))
    k = keeper()
    if k:
        print("keeper", k.address, "HYPE:", Decimal(ely.eth.get_balance(k.address)) / Decimal(10**18))
    print("feed cap HYPE/day:", flags.get("floor_feed_cap_hype", 5))
    for p in db.all_("select id,name,symbol,active,daily_micro,budget_micro from community_pools order by id"):
        print("pool", p["id"], p["name"], p["symbol"], "active" if p["active"] else "off",
              f"${p['daily_micro']/1e6}/day budget ${p['budget_micro']/1e6}")
    n = db.one("select count(*) n from post_drafts where not used")["n"]
    print("unused post drafts:", n)
    h = db.one("select block from cursor where name='khype'")
    print("kHYPE index at block:", h["block"] if h else "not started", "head", ely.eth.block_number)


def set_drop(n: int, on: bool):
    d = dict(flags.drops())
    if on:
        if n == 0 and not flags.token():
            raise SystemExit("Drop 0 needs the token: python -m app.ops launch <CA>")
        if n in (2, 3) and not flags.live(0):
            raise SystemExit(f"Drop {n} needs drop 0 (the token) first.")
        d[str(n)] = d.get(str(n)) or datetime.now(timezone.utc).isoformat()
    else:
        d.pop(str(n), None)
    flags.put("drops", d)
    print(f"drop {n} {'live' if on else 'off'}: {flags.DROPS[n][1].replace('{T}', flags.ticker())}")


def launch(ca: str):
    m = _meta(ca)
    fl = floor_contract()
    if fl:
        bound = fl.functions.tokenBound().call()
        if not bound:
            print("WARNING: FloorTreasury is not bound yet. Run ops/launch.sh on the host, it binds then calls this.")
        elif fl.functions.token().call().lower() != m["address"]:
            raise SystemExit(f"FloorTreasury is bound to {fl.functions.token().call()}, not {m['address']}.")
    flags.put("token", m)
    print("token set:", m)
    set_drop(0, True)


def main(argv: list[str]):
    db.init()
    if not argv or argv[0] in ("-h", "help"):
        print(__doc__)
        return
    cmd, rest = argv[0], argv[1:]
    if cmd == "status":
        status()
    elif cmd == "launch":
        launch(rest[0])
    elif cmd == "drop":
        set_drop(int(rest[0]), not (len(rest) > 1 and rest[1] == "off"))
    elif cmd == "tiers":
        t = [{"min": float(x.split(":")[0]), "bps": int(x.split(":")[1])} for x in rest[0].split(",")]
        flags.put("tiers", t)
        print("tiers:", flags.tiers())
    elif cmd == "feedcap":
        flags.put("floor_feed_cap_hype", float(rest[0]))
        print("feed cap:", rest[0])
    elif cmd == "pool":
        if rest[0] == "add":
            name, token, min_hold, daily, budget = rest[1:6]
            m = _meta(token)
            row = db.one("""insert into community_pools(name,token,symbol,decimals,min_balance,daily_micro,budget_micro,funded_tx)
                values(%s,%s,%s,%s,%s,%s,%s,%s) returning id""", name, m["address"], m["symbol"], m["decimals"],
                         Decimal(min_hold), int(Decimal(daily) * 10**6), int(Decimal(budget) * 10**6),
                         rest[6] if len(rest) > 6 else None)
            print("pool", row["id"], "added for", m["symbol"])
        elif rest[0] == "off":
            db.one("update community_pools set active=false where id=%s returning id", int(rest[1]))
            print("pool", rest[1], "off")
        else:
            for p in db.all_("select * from community_pools order by id"):
                print(dict(p))
    elif cmd == "posts":
        if rest[:1] == ["used"]:
            db.one("update post_drafts set used=true where id=%s returning id", int(rest[1]))
            return
        q = "select id, kind, day, text, used from post_drafts" + ("" if rest[:1] == ["all"] else " where not used") + " order by id desc limit 30"
        for p in db.all_(q):
            print(f"--- #{p['id']} {p['kind']} {p['day']}{' (used)' if p['used'] else ''}\n{p['text']}\n")
    else:
        print(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
