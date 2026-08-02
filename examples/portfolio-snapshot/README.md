# Portfolio Snapshot Example

Reads the complete state of a Stellar wallet using `@spield/sdk`:

- Raw token balances (USDC, PT, YT) via `client.tokens`
- PT/YT trustline status via `client.tokens.getTrustlines`
- All open PT/YT wrapper positions via `client.wrapper.getPositions`
- Solvency and maturity via `client.protocol`
- All open fixed-rate vault receipts via `client.vault.getOwnerReceipts`
- LP position via `client.market.getLpPosition`
- Aggregated portfolio totals via `client.portfolio.getPortfolio`

**No signer required** – fully read-only.

## Run

```bash
pnpm install

# Optional: set a testnet wallet address to inspect
WALLET_ADDRESS=GABC... pnpm --filter spield-portfolio-snapshot-example start

# Without WALLET_ADDRESS, uses the SDK simulation source (no real balances)
pnpm --filter spield-portfolio-snapshot-example start
```

## What you'll see

```
═══ Portfolio Snapshot ══════════════════════════════════════
  Network:  TESTNET
  Owner:    GABC…

─── Token Balances ──────────────────────────────────────────
  USDC: 125.5
  PT:   100
  YT:   100

─── Trustline Status ────────────────────────────────────────
  PT trustline: ✓ set
  YT trustline: ✓ set
  Ready to mint: ✓ YES

─── Protocol State ──────────────────────────────────────────
  Status:       ✓ Active
  Maturity:     2025-12-31T00:00:00.000Z (183 days)
  Solvent:      ✓ YES

─── Wrapper Positions (PT/YT) ───────────────────────────────
  Position #0:
    open:           true
    redeemable:     Not yet
    principal:      100 USDC
    claimableYield: 0.2 USDC
    ptAmount:       100 PT
    ytAmount:       100 YT

─── Aggregated Portfolio Totals ─────────────────────────────
  principal:      100 USDC
  claimableYield: 0.2 USDC
  fixedPayout:    0 USDC

✓ portfolio-snapshot example complete.
```
