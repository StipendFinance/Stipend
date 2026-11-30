# Stipend Contracts

Solidity contracts deployed on Elysium (chain ID `99901`).

## Contracts

- `src/StipendVault.sol`: holds `kHYPE`, tracks each depositor's `HYPE` principal, harvests staking yield, and accounts for day-one advances.
- `src/RateOracle.sol`: stores Kinetiq's `kHYPE -> HYPE` rate relayed from HyperEVM with max-step and drop guards.
- `src/FloorTreasury.sol`: native `HYPE` redemption reserve with no admin withdraw, no pause, one-shot token binding, 98.5% burn payout, and 10% hourly epoch capacity.
- `src/SponsorCreditPool.sol`: first-loss `HYPE` collateral lines for compute borrowers, 25%/75% interest split, permissionless default settlement, and on-chain credit scoring.
- `src/MandateRegistry.sol`: on-chain spend envelopes, model allowlist hashes, expiry timestamps, and owner or successor revocation.

## Build and test

```sh
forge install foundry-rs/forge-std --no-git
forge build
forge test -vv
```

## Deployments

Verified addresses on Elysium are recorded in [`deployments/elysium.json`](deployments/elysium.json).
