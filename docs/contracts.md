# Smart Contracts

All contracts are compiled with Solidity `0.8.24` and verified on Elysium (`https://elysium.kinetiq.xyz`, chain ID `99901`).

## Deployed addresses

| Contract | Address | Source |
| --- | --- | --- |
| `$STIPEND` | `0x3972Cc8817646f3E516e83ec904F554cD64CB69f` | ERC-20 token on Elysium |
| `StipendVault` | `0xb8065d3894C6c0511458628c814acfC66758C562` | `contracts/src/StipendVault.sol` |
| `RateOracle` | `0xD4369BcEf06350AaB5214C7cDFb0514286561e5a` | `contracts/src/RateOracle.sol` |
| `FloorTreasury` | `0x1e61e471a58a5C022118a4222C386EE9ad3958a9` | `contracts/src/FloorTreasury.sol` |
| `BurnCredit` | `0x51c6f34798F000BF9023f4DB9CA428E4B09Ece1B` | `contracts/src/BurnCredit.sol` |
| `StipendStake` | `0x50Ad4068550DBDE8F0c7cffC7011b496905D0a24` | `contracts/src/StipendStake.sol` |
| `SponsorCreditPool` | `0x7D4A9623c014471863Fa1351b164b8D430b13C44` | `contracts/src/SponsorCreditPool.sol` |
| `MandateRegistry` | `0x36f233e7c919231839f702638FB36023212Af14f` | `contracts/src/MandateRegistry.sol` |

## StipendVault

- `deposit(uint256 kIn)`: harvests existing surplus first, checks `userCap` (`1,000 kHYPE`) and `totalCap` (`10,000 kHYPE`), transfers `kHYPE` in, and records `principal += kIn * rate / 1e18`.
- `withdraw(uint256 kOut)`: settles open advance debt first (`type(uint256).max` withdraws full balance). Never blocked by `paused`, stale rate, or dropped rate.
- `advance(uint256 hypeAmount)`: records HYPE debt up to `maxAdvanceBps` (100 bps = 1% of principal, hard-capped in `setParams` at 500 bps).
- `harvest(address[] calldata users)`: permissionless; transfers only surplus `kHYPE` above principal to `treasury`. Any open advance debt on the account is repaid first.

## RateOracle

- `post(uint256 r)`: keeper-only. Reverts with `StepTooLarge` if `r` jumps above `rate * (1 + maxStep)` (`maxStep = 5e15`, 0.5%). If `r < rate`, stores the lower rate and sets `dropped = true`.
- `clearDrop()`: owner-only reset after reviewing a rate drop.
- `latest()`: returns `(rate, updatedAt, dropped)`.

## FloorTreasury

- `depositReserve()` / `receive()`: accepts native `HYPE` into the redemption reserve. No admin withdraw and no pause exist in the contract.
- `bindToken(address token_)`: owner-only, one-shot irreversible binding to the ERC-20 token.
- `redeem(uint256 tokenAmount, uint256 minHypeOut)`: transfers `tokenAmount` to `0x000000000000000000000000000000000000dEaD` and pays `(tokenAmount * balance * 9850) / (circulatingSupply * 10000)` in `HYPE`, capped at 10% (`EPOCH_CAP_BPS = 1000`) of the 1-hour epoch reserve snapshot.
- `backingPerToken()` and `quoteRedeem(uint256 tokenAmount)`: view helpers for live floor math.

## SponsorCreditPool

- `openLine(address borrower, uint16 feeBps, uint32 periodSec)`: payable; locks `msg.value` HYPE as first-loss collateral (`feeBps <= 1000`, `1 hour <= periodSec <= 90 days`).
- `draw(uint256 lineId, uint256 amountHype)`: borrower draws up to `limitHype`. The first draw starts the repayment clock (`dueAt`) and emits `CreditDrawn`.
- `repay(uint256 lineId)`: payable with exact `drawn + feeDue`. Sends `25%` of `feeDue` to the sponsor, `principal + 75%` of `feeDue` to `FloorTreasury`, and increments the borrower's repayment record.
- `settleDefault(uint256 lineId)`: callable by anyone after `block.timestamp > dueAt`. Slashes `drawn` from sponsor collateral, pays a `1%` keeper bounty (max `0.05 HYPE`), routes the remainder of slashed collateral to `FloorTreasury`, refunds unslashed collateral to the sponsor, and records a default.
- `creditScore(address borrower)`: returns `(repaidCount, repaidHype, defaultCount, scoreBps)` where defaults carry 3x weight against repayments (`5000` bps baseline for new borrowers).

## MandateRegistry

- `setMandate(keyHash, successor, perCallMicro, dailyMicro, monthlyMicro, expiresAt, modelSetHash)`: anchors a key's spend envelope on-chain. Enforces `perCall <= daily <= monthly`. After `expiresAt`, the named `successor` can assume control.
- `revokeMandate(keyHash)`: instant irreversible kill switch callable at any time by either `owner` or `successor`.
- `isActive(keyHash)`: returns true only when registered, unrevoked, and unexpired.

## BurnCredit

- `burnForCredits(address recipient, uint256 tokenAmount, bytes32 ref)`: pulls `tokenAmount` of `$STIPEND` from the caller, sends it permanently to `0x000000000000000000000000000000000000dEaD`, updates `totalBurned` and `burnedBy[recipient]`, and emits `CreditsBurned(payer, recipient, tokenAmount, ref, totalBurned)`.
- Immutable with no admin withdraw and no pause. The backend indexer credits `110%` of live `$STIPEND` spot USD value into the recipient's AI balance.

## StipendStake

- `stake(uint256 amount, uint8 lockTier)`: locks `$STIPEND` for 7 days (`tier 0`, 1.0x weight), 30 days (`tier 1`, 1.5x weight), or 90 days (`tier 2`, 2.5x weight). No token inflation is minted.
- `fundRewards()` / `receive()`: accepts native `HYPE` fee revenue and increases `accRewardPerWeight` across all active weighted stakers.
- `claim()`: sends pending `HYPE` rewards directly to the staker's wallet.
- `claimToCredits(address recipient)`: routes pending `HYPE` rewards to `treasury` and emits `RewardCredited`, which the backend indexes into instant AI compute credits.
- `unstake(uint256 posId)`: unlocks staked `$STIPEND` after `unlockAt` and flushes any pending rewards.
