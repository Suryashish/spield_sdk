# Fixed-Rate Vault

The simplest fixed rate on a Blend series: deposit USDC, receive a receipt with a guaranteed payout
at maturity, no PT and no trustline. This example quotes a deposit with `series.fixedRate.quote()`
and lists a wallet's receipts from `getPosition().fixedRateReceipts`.

Read-only. To open a receipt, pass a signer to `SpieldClient` and call `series.fixedRate.deposit()`.
After maturity, `series.fixedRate.redeem({ receiptId })` pays it out; a large receipt may need more
than one call, so check `remaining`.

## Run

```bash
pnpm install
pnpm start
SERIES_ID=testnet-blend-3 WALLET_ADDRESS=GABC... pnpm start
```

From the SDK root, without installing the example:

```bash
npx tsx examples/fixed-rate-vault/src/main.ts
```
