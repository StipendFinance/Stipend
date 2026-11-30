"""End-to-end against an anvil fork of Elysium + real OpenRouter (tiny spend)."""
import json, os, subprocess
from eth_account import Account
from eth_account.messages import encode_defunct
from fastapi.testclient import TestClient
from app.main import app
from app import db, worker

UPK = os.environ["TEST_USER_PK"]
acct = Account.from_key(UPK)
c = TestClient(app, base_url="https://testserver")
with c:
    m = c.get("/api/auth/nonce", params={"addr": acct.address}).json()["message"]
    sig = Account.sign_message(encode_defunct(text=m), UPK).signature.hex()
    r = c.post("/api/auth/verify", json={"message": m, "signature": "0x" + sig.removeprefix("0x")})
    assert r.status_code == 200, r.text
    me = c.get("/api/me").json()
    print("me", me["balanceUsd"], me["kBal"], me["maxAdvance"])
    # advance on chain from the user's wallet, then index
    amt = int(me["maxAdvance"]) // 2
    out = subprocess.run(["cast", "send", os.environ["VAULT_ADDRESS"], "advance(uint256)", str(amt),
                          "--private-key", UPK, "--rpc-url", os.environ["ELYSIUM_RPC"], "--json"], capture_output=True, text=True)
    print("advance tx", json.loads(out.stdout)["status"])
    worker.index_events()
    me = c.get("/api/me").json()
    print("after advance balance", me["balanceUsd"], "debt", me["debt"])
    k = c.post("/api/keys", json={"name": "test", "dailyCapUsd": 1}).json()["key"]
    r = c.post("/api/v1/chat/completions", headers={"Authorization": f"Bearer {k}"},
               json={"model": "anthropic/claude-haiku-5.5", "messages": [{"role": "user", "content": "Say hi in 3 words."}], "max_tokens": 20})
    print("api", r.status_code, r.json().get("choices", [{}])[0].get("message", {}).get("content"), r.json().get("usage"))
    r = c.post("/api/chat", json={"model": "deepseek/deepseek-v4.1-flash", "messages": [{"role": "user", "content": "Count 1 to 5."}]})
    print("stream", r.status_code, r.text.count("data:"), r.text[-200:].replace("\n", " "))
    r = c.post("/api/practice/chat", json={"messages": [{"role": "user", "content": "One word: sky color?"}]})
    print("practice", r.status_code, r.text.count("data:"))
    r = c.post("/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "balance"}}, headers={"Authorization": f"Bearer {k}"})
    print("mcp", r.json())
    print("keys", c.get("/api/keys").json()["data"][0])
    print("stats", c.get("/api/stats").json())
    print("ledger", len(c.get("/api/ledger").json()["events"]))
    me = c.get("/api/me").json()
    print("final balance", me["balanceUsd"], [ (l["kind"], l["usd"]) for l in me["ledger"]])
