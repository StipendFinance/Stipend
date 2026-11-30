# Stipend CLI & x402 SDK

- `../cli/stipend.mjs`: zero-dependency Node 20+ CLI (`balance`, `tier`, `floor`, `burn-quote`, `ask`, `verify`, `setup claude-code`).
- `x402_auto_burn.py`: Python agent helper that catches HTTP `402` x402 challenges, burns `$STIPEND` on Elysium via `BurnCredit`, and retries with `X-Payment-Proof: <txHash>` for single-block settlement with the 10% burn bonus.
