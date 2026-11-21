# Market Quotes

Quotes every trade on one series at three sizes: `quoteBuyPt`, `quoteSellPt`, `quoteBuyYt` and
`quoteSellYt`. A quote the pool cannot fill throws a `SpieldValidationError`, so the program prints
the reason and carries on.

Read-only. No signer, no transactions.

## Run

```bash
pnpm install
pnpm start                                  # newest live Blend series
SERIES_ID=testnet-ustry-2 pnpm start        # any id from listSeries()
```

From the SDK root, without installing the example:

```bash
npx tsx examples/market-quotes/src/main.ts
```

On a USTRY series the PT and YT amounts are USD face, and the quotes are in USTRY.
