# Spield SDK Test Console

A deliberately plain browser app for manually exercising the `@spield/sdk` 0.5 series API against
Stellar Testnet. It covers the series API in the package root (series, quotes, trades, positions,
the vault, the portfolio) with its own wallet connector. For the `@spield/sdk/wallets` picker and a
guided tour of every call, see the separate `sdk-testing` playground.

## Run

From the `sdk` folder:

```bash
pnpm --dir examples/sdk-test-app install
pnpm --dir examples/sdk-test-app dev
```

The app depends on the published `@spield/sdk` (`^0.5.0`), the same way an integrator would.

Open the URL shown by Vite and choose a wallet from the same connector used by the Spield Protocol
frontend: Freighter, xBull, Rabet, Hana, LOBSTR, or Albedo. Reads do not require a wallet. Every
action logs its supplied parameters, result, and error in the on-page console.

## What is on the page

- **Series picker.** Built from `listSeries()`, so a series added to the registry shows up without
  a code change. Every control below runs against the selected series.
- **Market status.** `getInfo()` runs when you pick a series and after every write. Its `actions`
  become the chips (open or struck through) and its `warnings` are listed under them. A control whose
  action is closed is dimmed and says so, but it stays runnable so you can see the SDK's own
  refusal. This is the pattern to copy when you drive buttons from `actions`.
- **Series.** `listSeries()`, `summary()`, `getInfo()`, `getPosition()`, `ensureTrustlines()`.
- **Fixed rate (PT).** `quoteBuyPt` and `buyPt`, `quoteSellPt` and `sellPt`.
- **Fixed-rate vault.** `fixedRate.quote`, `fixedRate.deposit`, `fixedRate.redeem`. Blend series
  only; the cards are hidden on a USTRY series.
- **Yield (YT).** `quoteBuyYt` and `buyYt`, `quoteSellYt` and `sellYt`. On a Blend series each trade
  signs twice, and the log shows each step through `onProgress` before its signature.
- **Redeem and claim.** `redeem` and `claimYield`. A matured USTRY series is finalized first, as an
  extra step.
- **NAV feed.** `getNav()`. USTRY series only.
- **Portfolio.** `getPortfolio()` across every series, or a comma separated list of ids.
- **Utilities.** `toBaseUnits` and `fromBaseUnits`.

Optional bounds (`minPtOut`, `minAmountOut`, `maxAmountIn`) are left blank by default, so the SDK
derives them from the quote and the slippage setting.

## Safety

`WRITE` controls submit a real Testnet transaction after wallet approval. Use a disposable funded
account and test-sized values. For testing funds, see the Testnet series section of the SDK README.

## Type-check and build

```bash
pnpm --dir examples/sdk-test-app run build     # tsc --noEmit && vite build
```

Both steps resolve `@spield/sdk` from `node_modules`, so they need the 0.5.0 package installed:
publish it first, or install the local build (`npm pack` in the SDK root, then install the tarball).
