# Series Overview

Lists every series in the SDK's registry (`listSeries()`) and reads live market data for each one
with `getInfo()`: implied fixed APY, PT price, liquidity, TVL, deposit headroom, which actions are
open right now (`info.actions`) and the plain-English reasons for any that are not (`info.warnings`).

Read-only. No signer, no transactions.

## Run

```bash
pnpm install
pnpm start
```

From the SDK root, without installing the example:

```bash
npx tsx examples/series-overview/src/main.ts
```
