# Portfolio Snapshot

Reads one wallet's holdings across every series with `getPortfolio()`: PT, YT, what `redeem()` would
pay now, claimable yield, LP position, fixed-rate receipts and an estimated value per position.
Matured series are included, so nothing redeemable is missed. Totals are per asset (USDC and USTRY
are never added together), and a series that fails to read is reported in `errors` without hiding
the rest.

Read-only. No signer, no transactions.

## Run

```bash
pnpm install
WALLET_ADDRESS=GABC... pnpm start        # a Testnet wallet to inspect
pnpm start                               # without it, a Testnet account used during development
```

From the SDK root, without installing the example:

```bash
npx tsx examples/portfolio-snapshot/src/main.ts
```
