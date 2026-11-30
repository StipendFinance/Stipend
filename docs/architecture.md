# Architecture

Stipend connects staked `HYPE` yield on Elysium to an off-chain metered AI gateway backed by a public hourly Merkle ledger.

## Components

```text
  HyperEVM (Kinetiq StakingAccountant)
                 |
                 |  kHYPEToHYPE(1e18)
                 v
  Elysium (chain 99901)
  +------------------+      +--------------------+      +--------------------+
  |   RateOracle     | ---> |    StipendVault    |      | SponsorCreditPool  |
  | 0.5% step guard  |      | kHYPE principal &  |      | first-loss HYPE    |
  | drop halt        |      | hourly harvest     |      | compute lines      |
  +------------------+      +---------+----------+      +---------+----------+
                                      |                           |
                            10% yield |                           | 75% interest
                                      v                           v
                            +------------------------------------------+
                            |              FloorTreasury               |
                            |  native HYPE · no drain · 98.5% burn     |
                            +------------------------------------------+
                                      |
                                      | indexed events (worker.py)
                                      v
  Backend (FastAPI + Postgres)
  +------------------+      +--------------------+      +--------------------+
  |  Ledger & Index  | ---> |  AI Gateway / MCP  | ---> |    OpenRouter      |
  | hourly Merkle    |      | auto-router, caps, |      | Claude, GPT, etc.  |
  | root on Elysium  |      | output escrow, x402|      |                    |
  +------------------+      +--------------------+      +--------------------+
```

## 1. Principal and yield accounting

When a user deposits `kIn` of `kHYPE` into `StipendVault`, the contract reads the fresh rate from `RateOracle` and adds `kIn * rate / 1e18` to `accounts[user].principal`.

At any later rate `r`:

- `kHYPE` required to cover principal: `need = ceilDiv(principal * 1e18, r)`.
- Harvestable surplus: `surplus = kBal > need ? kBal - need : 0`.

When `harvest(users)` runs, only `surplus` leaves the vault. `principal` is unchanged, so the depositor retains the exact `HYPE` value recorded at deposit time.

## 2. Advances

A depositor can draw future yield early through `StipendVault.advance(hypeAmount)` up to `maxAdvanceBps` of principal (100 bps = 1%, about six months of staking yield at 2% APR).

- Subsequent harvests repay `debt` before crediting new yield.
- Calling `withdraw` settles any remaining `debt` in `kHYPE` (`ceilDiv(debt * 1e18, rate)`) before transferring the rest back to the user.

## 3. Credit ledger and hourly Merkle anchors

The keeper worker (`backend/app/worker.py`) runs in a continuous loop:

1. Indexes `Deposited`, `Withdrawn`, `Harvested`, and `Advanced` from `StipendVault`, plus `LineOpened`, `LineClosed`, `CreditDrawn`, `CreditRepaid`, `DefaultSettled`, `ReserveDeposited`, and `Redeemed` from `SponsorCreditPool` and `FloorTreasury`.
2. Credits `90%` (`USER_SHARE_BPS = 9000`) of each net harvested `HYPE` amount, advance, or sponsor credit draw to the user's micro-USD ledger balance using the live Hyperliquid `HYPE` mid-price.
3. Relays Kinetiq's `kHYPEToHYPE(1e18)` rate from HyperEVM to `RateOracle` every 45 minutes (or when changed).
4. Triggers `harvest` hourly for depositors with positive surplus.
5. Once per UTC hour, builds a sorted-pair keccak256 Merkle tree over all ledger rows in the previous hour (`"{id}|{addr}|{kind}|{usd_micro}|{ref}"`) and submits the root to Elysium as calldata prefixed with `stipend:ledger:` plus the 8-byte unix timestamp.

## 4. Gateway execution and output-checked escrow

Requests hit `/api/chat`, `/api/v1/chat/completions`, or `/api/mcp`:

1. `resolve_model` handles `"model": "auto"` by checking prompt length, conversation depth, and technical markers (`solidity`, `audit`, `refactor`, code fences). Simple prompts go to `deepseek/deepseek-v4.1-flash`; complex prompts go to `anthropic/claude-sonnet-5.5`.
2. `open_hold` acquires a Postgres transaction advisory lock for the wallet, verifies balance and key mandate caps (per-call, daily, 30-day, model allowlist, expiry, pause flag), and inserts a hold row.
3. If balance is below the estimated hold, the API returns HTTP `402` with `X-Payment-Required: x402` headers and Elysium contract addresses.
4. After upstream completes, `settle` replaces the hold with actual token cost (OpenRouter price + 8% markup) and records router savings against the frontier reference model. If upstream errors or returns empty text, the hold settles to `0` (`escrow_status = 'refunded'`).
