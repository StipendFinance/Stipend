<p align="center">
  <img src="media/banner.jpg" alt="Stipend: Your staked HYPE pays your AI bill" width="100%" />
</p>

# Stipend

Your staked HYPE pays your AI bill.

Deposit `kHYPE` on Elysium. Stipend tracks your principal in `HYPE`, harvests only the staking growth above that principal every hour, and credits 90% of its USD value to your account for Claude, GPT, Gemini, Grok, DeepSeek, Kimi, Qwen, and any other model listed on OpenRouter. Your deposit stays yours and can be withdrawn at any time.

Live app: [stipend.finance](https://stipend.finance) · X: [@StipendBills](https://x.com/StipendBills) · Explorer: [elysium.kinetiq.xyz](https://elysium.kinetiq.xyz)

<p align="center">
  <img src="media/how-it-works.jpg" alt="Deposit kHYPE, harvest yield into credits, spend on any model" width="100%" />
</p>

## Repository layout

| Path | Contents |
| --- | --- |
| `contracts/` | Solidity contracts (`StipendVault`, `RateOracle`, `FloorTreasury`, `SponsorCreditPool`, `MandateRegistry`), deploy scripts, and Foundry tests |
| `backend/` | FastAPI credits gateway (OpenAI-compatible `/api/v1`, MCP `/api/mcp`, x402 quotes), SIWE auth, Postgres ledger, and keeper worker |
| `frontend/` | Vite + React + TypeScript web app (`/`, `/app`, `/chat`, `/keys`, `/ledger`, `/docs`) |
| `docs/` | Technical notes on [architecture](docs/architecture.md), [contracts](docs/contracts.md), and [API & MCP](docs/api-and-mcp.md) |
| `media/` | Product visuals and UI captures |

## Verified contracts on Elysium

| Contract | Address | Role |
| --- | --- | --- |
| `StipendVault` | [`0xb8065d3894C6c0511458628c814acfC66758C562`](https://elysium.kinetiq.xyz/address/0xb8065d3894C6c0511458628c814acfC66758C562) | Holds `kHYPE`, tracks `HYPE` principal, harvests yield, issues advances |
| `RateOracle` | [`0xD4369BcEf06350AaB5214C7cDFb0514286561e5a`](https://elysium.kinetiq.xyz/address/0xD4369BcEf06350AaB5214C7cDFb0514286561e5a) | Relays Kinetiq's `kHYPE -> HYPE` rate from HyperEVM with step and drop guards |
| `FloorTreasury` | [`0x1e61e471a58a5C022118a4222C386EE9ad3958a9`](https://elysium.kinetiq.xyz/address/0x1e61e471a58a5C022118a4222C386EE9ad3958a9) | Native `HYPE` reserve with no admin withdraw, no pause, and 98.5% burn redemption |
| `SponsorCreditPool` | [`0x7D4A9623c014471863Fa1351b164b8D430b13C44`](https://elysium.kinetiq.xyz/address/0x7D4A9623c014471863Fa1351b164b8D430b13C44) | First-loss `HYPE` collateral lines for compute borrowers and on-chain repayment scores |
| `MandateRegistry` | [`0x36f233e7c919231839f702638FB36023212Af14f`](https://elysium.kinetiq.xyz/address/0x36f233e7c919231839f702638FB36023212Af14f) | On-chain spend envelopes, model allowlist hashes, and successor kill switches |
| `kHYPE` | [`0x248888d396a546a69a188f3deb476964e581e9d0`](https://elysium.kinetiq.xyz/address/0x248888d396a546a69a188f3deb476964e581e9d0) | Kinetiq staked HYPE token on Elysium |

Rate source on HyperEVM: Kinetiq `StakingAccountant` (`0x9209648Ec9D448EF57116B73A2f081835643dc7A`, `kHYPEToHYPE(1e18)`).

## Money flow

<p align="center">
  <img src="media/three-sides.jpg" alt="Depositors, sponsors, and token holders" width="100%" />
</p>

1. **Deposit `kHYPE`.** `StipendVault.deposit` records the deposit's value in `HYPE` at the current `RateOracle` rate (`principal = kIn * rate / 1e18`). When withdrawing, the vault rounds `kHYPE` needed for your principal upward (`ceilDiv`) so rounding favors the depositor. Withdrawals work even if deposits are paused or the rate oracle is stale.
2. **Hourly harvest.** As staking rewards raise Kinetiq's `kHYPE -> HYPE` exchange rate, any `kHYPE` above `ceilDiv(principal * 1e18, rate)` is yield. `harvest(users)` moves only that surplus to the treasury. The keeper indexes every `Harvested` event and credits 90% of its USD value at the current `HYPE` spot price to the depositor's ledger balance; 10% backs the protocol floor.
3. **Day-one advance.** `advance(hypeAmount)` lets a depositor draw up to `maxAdvanceBps` (100 bps, or 1% of principal, roughly six months of staking yield at ~2% APR) as credits immediately. Future harvests repay debt first; withdrawing early settles any remaining debt from the withdrawal.
4. **Spend via chat, API, or MCP.** Credits pay for inference through OpenRouter at upstream cost plus 8%. Passing `"model": "auto"` routes short prompts to a fast model and long or code prompts to a frontier model while logging exact savings on every receipt. Failed or empty upstream responses refund the reserved credit hold to zero.
5. **Spend mandates and x402.** Every `sk-stp-...` key carries per-call, daily, and 30-day USD caps, an optional model allowlist, an expiry date, a successor wallet, and a kill switch, with optional on-chain commitment in `MandateRegistry`. Calls that exceed balance return HTTP `402` with `X-Payment-Required: x402` headers and Elysium contract pointers.
6. **Sponsor credit lines.** Sponsors lock native `HYPE` in `SponsorCreditPool` as first-loss collateral so wallets or agents can draw compute credits immediately. Repayments return 25% of interest to the sponsor, send principal plus 75% of interest to `FloorTreasury`, and update the borrower's public credit score. Overdue lines can be settled permissionlessly with a 1% keeper bounty (capped at `0.05 HYPE`).
7. **Redemption floor.** `FloorTreasury` holds native `HYPE` reserves with no admin drain and no pause. Once the platform token is bound (one-shot, irreversible via `bindToken`), holders can burn tokens to `0x...dEaD` for 98.5% of backing `HYPE` per token inside a 10% per-hour epoch capacity. Because 100% of redeemed tokens leave circulation while 98.5% of backing exits, every burn raises backing per remaining token.
8. **Hourly Merkle ledger.** Every credit and spend entry is stored in Postgres and sealed hourly into a sorted-pair keccak256 Merkle tree whose root is posted on Elysium as transaction calldata (`"stipend:ledger:" || uint64(hour) || root`).

<p align="center">
  <img src="media/the-floor.jpg" alt="FloorTreasury mechanics" width="49%" />
  <img src="media/mandates.jpg" alt="Spend mandates and x402" width="49%" />
</p>

## API and MCP

<p align="center">
  <img src="media/agents.jpg" alt="OpenAI SDK and MCP integration" width="100%" />
</p>

Any OpenAI SDK client works by pointing `base_url` at `https://stipend.finance/api/v1`:

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://stipend.finance/api/v1",
    api_key="sk-stp-...",
)

reply = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "Explain kHYPE staking in two sentences."}],
)
print(reply.choices[0].message.content)
```

Connect Claude Code or any MCP client to the streamable HTTP server:

```sh
claude mcp add --transport http stipend https://stipend.finance/api/mcp \
  --header "Authorization: Bearer sk-stp-..."
```

Request a machine-readable x402 quote before calling:

```sh
curl -X POST https://stipend.finance/api/x402/quote \
  -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"gm"}]}'
```

## App preview

<p align="center">
  <img src="media/vault-app.jpg" alt="Stipend Vault app interface" width="100%" />
</p>

## Run locally

### Contracts (Foundry)

```sh
cd contracts
forge install foundry-rs/forge-std --no-git
forge test -vv
```

### Full stack (Docker Compose)

```sh
cp .env.example .env
cp backend/.env.example backend/.env
# Fill in POSTGRES_PASSWORD, VITE_PRIVY_APP_ID, and OPENROUTER_API_KEY
docker compose up --build
```

The web container serves the Vite app via Caddy on port `80` and proxies `/api/*` to the FastAPI backend.

## Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | `.env` | Password for the Postgres ledger container |
| `VITE_PRIVY_APP_ID` | `.env` | Privy app ID for wallet connection |
| `OPENROUTER_API_KEY` | `backend/.env` | Upstream model routing key |
| `KEEPER_PRIVATE_KEY` | `backend/.env` | Keeper key for rate posts, harvests, and hourly Merkle anchors |
| `SESSION_SECRET` | `backend/.env` | Cookie session secret |
| `ELYSIUM_RPC` | `backend/.env` | Elysium RPC URL (defaults to `https://rpc.elysium.kinetiq.xyz`) |
| `HYPEREVM_RPC` | `backend/.env` | HyperEVM RPC URL for reading Kinetiq `StakingAccountant` |
| `PUBLIC_ORIGIN` | `backend/.env` | Public hostname embedded in SIWE sign-in messages |

## Guards and invariants

- **Withdrawals cannot be paused.** `StipendVault.withdraw` runs even when `paused` is true or when the oracle is stale or flagged as dropped.
- **Rate sanity bounds.** `RateOracle` rejects single-post increases larger than `maxStep` (default 0.5%). Any rate below the previous post sets `dropped = true`. Harvests and advances stop until the owner reviews the feed and calls `clearDrop()`.
- **Deposit caps.** `StipendVault` enforces per-wallet (`1,000 kHYPE`) and total (`10,000 kHYPE`) caps, configurable by the owner within contract bounds.
- **Output-checked escrow.** Gateway calls reserve estimated max cost under a per-wallet Postgres advisory lock before calling upstream, settle exact token usage after completion, and refund the hold to zero if upstream errors or returns empty content.
- **No admin floor drain.** `FloorTreasury` has no withdraw or pause function. Only `redeem` can release HYPE, and only by burning bound tokens to `0x000000000000000000000000000000000000dEaD`.

## Further reading

- [docs/architecture.md](docs/architecture.md)
- [docs/contracts.md](docs/contracts.md)
- [docs/api-and-mcp.md](docs/api-and-mcp.md)

## License

[MIT](LICENSE)
