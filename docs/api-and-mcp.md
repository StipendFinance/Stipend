# API and MCP

Base URL: `https://stipend.finance`

## Authentication

The web app uses wallet sign-in (SIWE) through `GET /api/auth/nonce?addr=0x...` and `POST /api/auth/verify`. A valid signature returns an HTTP-only session cookie.

API and MCP clients authenticate with bearer keys (`Authorization: Bearer sk-stp-...`) created from `/keys` or `POST /api/keys`.

## OpenAI and Anthropic endpoints

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/v1/chat/completions` | Bearer key | OpenAI-compatible streaming or JSON chat completions (`model: "auto"` or any OpenRouter model ID) |
| `POST` | `/api/v1/messages` | `x-api-key` or Bearer key | Native Anthropic Messages API for Claude Code (`ANTHROPIC_BASE_URL=https://stipend.finance/api`, `ANTHROPIC_API_KEY=sk-stp-...`) |
| `GET` | `/api/v1/models` | Public | Lists `"auto"` plus all available OpenRouter models |
| `GET` | `/api/v1/balance` | Bearer key | Returns `{ "addr", "balanceUsd", "tier", "markupBps" }` |

### Claude Code setup (native Anthropic API)

```sh
export ANTHROPIC_BASE_URL="https://stipend.finance/api"
export ANTHROPIC_API_KEY="sk-stp-..."
claude
```

### Example (curl)

```sh
curl https://stipend.finance/api/v1/chat/completions \
  -H "Authorization: Bearer sk-stp-..." \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Summarize ERC-4626 in three lines."}]
  }'
```

## Smart auto-routing

Setting `"model": "auto"` routes prompts automatically:

- Short conversational prompts route to `deepseek/deepseek-v4.1-flash`.
- Longer prompts (>500 chars), deep threads (>8 messages), or prompts containing code/audit/architecture markers route to `anthropic/claude-sonnet-5.5`.
- Every completion records actual cost and estimated savings versus calling the frontier model directly.

## Spend mandates

Keys created via `POST /api/keys` accept:

```json
{
  "name": "research-agent",
  "perCallCapUsd": 0.5,
  "dailyCapUsd": 5,
  "monthlyCapUsd": 50,
  "allowedModels": ["auto", "anthropic/claude-sonnet-5.5"],
  "successorAddr": "0x...",
  "expiresAt": "2026-12-31T00:00:00Z"
}
```

- Caps are checked atomically under a per-wallet Postgres advisory lock before forwarding to OpenRouter.
- Owners can toggle `paused` (kill switch) via `PATCH /api/keys/{id}` or anchor the mandate hash on Elysium via `MandateRegistry.setMandate`.

## MCP server

Endpoint: `POST https://stipend.finance/api/mcp` (JSON-RPC 2.0, streamable HTTP)

Tools exposed by `tools/list`:

- `ask(prompt, model?, max_tokens?)`: runs a completion paid from key credits with output-checked escrow.
- `balance()`: returns remaining USD credit balance.
- `models()`: returns featured models and per-million-token prices (including the 8% gateway markup).

## x402 payment quotes and challenges

Request a pre-flight hold quote without authentication:

```sh
curl -X POST https://stipend.finance/api/x402/quote \
  -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"gm"}]}'
```

When a wallet lacks credits for a request's max hold, the gateway responds with HTTP `402` and headers:

- `X-Payment-Required: x402`
- `X-Stipend-X402-Chain: 99901`
- `X-Stipend-X402-Vault: 0xb8065d3894C6c0511458628c814acfC66758C562`
- `X-Stipend-X402-CreditPool: 0x7D4A9623c014471863Fa1351b164b8D430b13C44`

The JSON body includes `required_usd_micro`, `balance_usd_micro`, and `shortfall_usd_micro` so autonomous agents can deposit, draw a sponsor credit line, or adjust `max_tokens`.

## Public read and verification endpoints

- `GET /api/config`: chain ID, RPC, explorer, contract addresses, holder tier schedule, and fee parameters.
- `GET /api/stats`: live `HYPE` price, vault `kHYPE` balance, harvest totals, floor reserve, credit pool totals, requests, router savings, and escrow refunds.
- `GET /api/floor` and `GET /api/floor/history`: `FloorTreasury` reserve, live backing per token, and hourly backing snapshots.
- `GET /api/burn/stats` and `GET /api/burn/quote?tokens=...`: `BurnCredit` totals and live 110% USD credit quote.
- `GET /api/stake`: `StipendStake` totals, weighted lock tiers, and live APR.
- `GET /api/credit` and `GET /api/credit/requests`: active `SponsorCreditPool` lines, borrower credit scores, and open compute credit requests.
- `GET /api/keepers`: harvestable vault depositors and overdue sponsor lines ready for permissionless settlement.
- `GET /api/verify/recent` and `GET /api/verify/{ledger_id}`: sorted-pair keccak256 Merkle inclusion proof for any ledger receipt against its on-chain Elysium anchor.
- `GET /api/ledger`: recent on-chain events, `RateOracle` posts, and hourly Merkle anchors.
