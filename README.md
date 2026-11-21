# @spield/sdk

TypeScript SDK for **Spield** on Stellar: lock a fixed rate, trade yield, and redeem at maturity,
on Blend USDC series and tokenized-Treasury (USTRY) series, through one small API.

`v0.5.0` · Stellar **Testnet** · Node 22+ and modern browsers · ESM + CJS + type declarations

## Install

```bash
npm install @spield/sdk     # or: pnpm add @spield/sdk / yarn add @spield/sdk
```

`@stellar/stellar-sdk` ships as a dependency, as do the small official packages for Freighter,
LOBSTR and Albedo (loaded only by `@spield/sdk/wallets`, and only when that wallet is used). You do
not install them separately.

## Quick start

```ts
import { SpieldClient } from '@spield/sdk';
import { pickWallet } from '@spield/sdk/wallets';

const wallet = await pickWallet();   // the user picks Freighter, xBull, LOBSTR, Albedo, Rabet or Hana
const spield = new SpieldClient({ signer: wallet ?? undefined }); // Testnet; reads need no signer

// 1. Pick a series
await spield.loadSeries();       // adds series launched after this SDK version (optional, never throws)
spield.listSeries({ status: 'live' });
// [{ id: 'testnet-blend-3', name: 'Blend USDC Series 3', asset: 'USDC', daysToMaturity: 28, ... }, ...]
const series = spield.series('testnet-blend-3');

// 2. See what it offers right now
const info = await series.getInfo();
info.impliedApyPct;   // fixed APY a PT buyer locks in today, e.g. 4.8
info.actions.buyPt;   // false if the pool is empty or the series matured
info.warnings;        // plain-English reasons when something is unavailable

// 3. Lock a fixed rate
const quote = await series.quoteBuyPt({ amount: '100' });  // 100 USDC
quote.fixedApyPct;                                         // after price impact
await series.buyPt({ amount: '100' });                     // adds the PT trustline first if needed

// 4. At maturity
await series.redeem();                                     // all PT back to USDC
```

Every write simulates first, asks the wallet to sign, submits, and resolves once the network
confirms it:

```ts
{ hash, explorerUrl, status: 'success', steps: [/* one entry per signed transaction */] }
```

## How Spield works, in one paragraph

A deposit is split into two tokens that expire on the series' maturity date. **PT** (principal
token) is worth one unit of the asset at maturity, and trades below that before it, so buying PT
today locks in a fixed rate. **YT** (yield token) receives all the variable yield until maturity, so
buying YT is a leveraged bet that rates go up. Each series has a market where PT and YT trade.

| Source | Series asset | Where the yield comes from |
|---|---|---|
| `blend` | USDC | Supplying USDC on Blend |
| `ustry` | USTRY | Etherfuse tokenized US Treasuries, priced by a NAV feed |

## The API

### Client

| Call | What it does |
|---|---|
| `new SpieldClient({ signer?, series?, defaultSeries?, registry? })` | Testnet by default. `series` replaces the built-in registry; `registry: false` turns off the hosted list |
| `listSeries({ source?, status? })` | Every known series, newest maturity first. No network call |
| `series(id?)` | A handle for one series. Without an id: your `defaultSeries`, else the newest live Blend series |
| `blendSeries(id?)` / `ustrySeries(id?)` | The same, typed to one source (no narrowing needed); without an id, the newest live series of that source |
| `getPortfolio({ owner? })` | Every non-empty position across all series, live and matured |
| `loadSeries({ refresh? })` | Adds series launched after this SDK version, from Spield's signed hosted list. Starts on its own; await it at startup |

### Every series (Blend and USTRY)

Amounts you spend or receive are in the series asset: USDC for Blend, USTRY for USTRY. PT and YT
amounts are token units (on USTRY, one PT or YT is $1 of USD face).

| Goal | Quote | Do it |
|---|---|---|
| Market data and what is possible now | | `getInfo()` |
| A wallet's holdings, valued | | `getPosition({ owner? })` |
| Lock a fixed rate | `quoteBuyPt({ amount })` | `buyPt({ amount })` |
| Exit a fixed rate early | `quoteSellPt({ pt })` | `sellPt({ pt })` |
| Go long yield | `quoteBuyYt({ yt })` | `buyYt({ yt })` |
| Exit a yield position | `quoteSellYt({ yt })` | `sellYt({ yt })` |
| Get the asset back | `getPosition().redeemable` | `redeem({ pt? })` (with no `pt`: everything, including loose SR or USTRY receipts) |
| Collect accrued yield | `getPosition().claimableYield` | `claimYield()` |
| Set up trustlines ahead of time | | `ensureTrustlines()` |
| Static facts (id, asset, maturity, status), no network call | | `summary()` |

Trades accept `slippageBps` (default `100`, 1%) and explicit bounds (`minPtOut`, `minAmountOut`,
`maxAmountIn`). Writes accept `signer` to override the client's, and `onProgress` for multi-step
actions.

### Blend series only: the fixed-rate vault

The simplest fixed rate: deposit USDC, get a receipt with a guaranteed payout at maturity. No PT, no
trustline.

```ts
if (series.source === 'blend') {
  await series.fixedRate.quote({ amount: '100' });          // { payout, ratePct }
  await series.fixedRate.deposit({ amount: '100' });
  // the receipt shows up in getPosition().fixedRateReceipts right away;
  // once `redeemable` is true (after maturity):
  await series.fixedRate.redeem({ receiptId: 3 });
}
```

### USTRY series only: the NAV feed

```ts
const ustry = spield.series('testnet-ustry-2');
if (ustry.source === 'ustry') await ustry.getNav();  // { priceUsd, updatedAt, fresh, maxAgeSeconds }
```

New USTRY entering a series is priced by the NAV feed, so actions that mint new PT and YT pause while
the feed is stale. Exits (selling, redeeming, claiming) never wait on the feed. `getInfo().actions`
and `getInfo().warnings` tell you which state the series is in.

## Things worth knowing

**Choose a series explicitly in production code.** Series last weeks, not months. `series()` with no
id follows the newest live Blend series (or any live series once none is left), which is handy for demos but changes under you when a new
series launches. Pass an id, or set `defaultSeries`.

**New series arrive without an SDK upgrade.** The client downloads Spield's signed series list
when it is created and adds any series launched after your SDK version. Await it once at startup:
`await spield.loadSeries()`. If the list is unreachable or its signature does not match the key
pinned in the SDK, the built-in series stay in use and nothing breaks. The list can add series but
never change one the SDK already ships. See [USAGE.md](./USAGE.md#new-series-arrive-without-an-sdk-upgrade).

**Matured series stay in the registry.** Holders still redeem and claim through them. `getPortfolio`
scans all of them so nothing redeemable is missed.

**Amounts.** Strings and numbers are human amounts (`'10.5'`). A `bigint` is already in base units.
Every Spield token has 7 decimals. Results come back as `TokenAmount`:
`{ raw: 105000000n, formatted: '10.5', decimals: 7, symbol: 'USDC' }`.

```ts
import { fromBaseUnits, toBaseUnits } from '@spield/sdk';
toBaseUnits('10.25');      // 102500000n
fromBaseUnits(102500000n); // "10.25"
```

**Trustlines are automatic.** Blend PT and USTRY are classic Stellar assets. When an action would
deliver one the wallet does not trust yet, the SDK adds the trustline as a first step (one extra
signature, reported through `onProgress` and listed in `steps`). Call `ensureTrustlines()` up front
if you prefer to do it during onboarding.

**Some actions take two signatures.** A Blend YT buy or sell does not fit in one Soroban
transaction against the live Blend pool, so `buyYt` signs a `wrap` then a `buy`, and `sellYt` a
`sell` then an `unwrap`. If the second step fails, you get a `SpieldPartialActionError` listing the
step that already confirmed; read `getPosition()` before retrying, because retrying repeats it.

```ts
await series.buyYt({
  yt: '50',
  onProgress: (step, i, total) => console.log(`${step} ${i}/${total}`), // wrap 1/2, buy 2/2
});
```

**Progress step names.** `onProgress(step, index, total)` reports, in order, whichever of these an
action needs: `trustline`, `wrap`, `buy`, `sell`, `unwrap`, `finalize`, `redeem`, `withdraw`, `sync`,
`claim`, `deposit`.

**Check `actions` before showing a button.** `getInfo().actions` says what works right now (series
matured, pool empty, deposit cap reached, NAV stale, vault out of capacity) and `warnings` says why.

## Wallets and signers

In a browser, let users connect the wallet they already have, from `@spield/sdk/wallets`:

| Call | What it does |
|---|---|
| `pickWallet({ title?, theme? })` | A ready-made picker dialog. Resolves to a connected wallet, or `null` if closed |
| `connectWallet(id)` | Connect one wallet: `'freighter'`, `'xbull'`, `'lobstr'`, `'albedo'`, `'rabet'`, `'hana'` |
| `restoreWallet()` | Last time's wallet, without a prompt, or `null`. Call it on page load |
| `listWallets()` | Every supported wallet and whether this browser has it, to build your own picker |

The connected wallet is a signer (`new SpieldClient({ signer: wallet })`) with `id`, `name`,
`address`, `onChange(fn)` for account switches and `disconnect()`. Connecting refuses a wallet set to
the wrong network, and every signature is checked against the connected account and network before
it is submitted, each with a message saying what to fix. See
[USAGE.md](./USAGE.md#setup-and-signers).

Other signers, from the root import:

| Signer | Use it for |
|---|---|
| `new FreighterSigner(freighterApi)` | Freighter without the wallets module (pass the `@stellar/freighter-api` module) |
| `new KeypairSigner(secret)` | Scripts, bots and backends. Never ship a funded secret to a browser |
| `new ManualSigner(address, signFn)` | Any other wallet (Stellar Wallets Kit, xBull, LOBSTR, a passkey) |

Anything with `getAddress()` and `signTransaction(xdr, { networkPassphrase, address })` works.

## Errors

Contract reverts are translated to plain English per contract, so `Error(Contract, #107)` arrives as
*"The deposit would exceed the SR deposit cap. Check the remaining headroom."*

| Class | When |
|---|---|
| `SpieldValidationError` | Bad input, caught before any network call |
| `SpieldSignerError` | No signer, or the wallet refused |
| `SpieldContractError` | The contract would revert (simulation failed), or the transaction failed on chain (the message says why) |
| `SpieldRpcError` | RPC unreachable, account not funded, submission or confirmation failed |
| `SpieldConfigurationError` | Unknown series id, bad client options |
| `SpieldPartialActionError` | A multi-step action stopped after an earlier step confirmed |

All extend `SpieldSdkError` and carry a `code` and the original `cause`. Confirmation waits up to two
minutes by default (`confirmationTimeoutMs`).

## Testnet series

These ship inside the SDK (`TESTNET_SERIES` in [`src/config.ts`](./src/config.ts)). Series launched
later come from the hosted list through `loadSeries()`.

| id | Asset | Maturity (UTC) |
|---|---|---|
| `testnet-blend-3` | USDC | 2026-12-17 |
| `testnet-ustry-2` | USTRY | 2026-11-28 |
| `testnet-blend-2` | USDC | 2026-11-22 |
| `testnet-blend-1` | USDC | 2026-09-29 (matured) |

Getting test funds: Blend series use Blend's Testnet USDC
(`USDC:GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56`). USTRY series use Testnet USTRY
(`USTRY:GC3CW7EDYRTWQ635VDIGY6S4ZUF5L6TQ7AA4MWS7LEQDBLUSZXV7UPS4`), which trades against Circle's
Testnet USDC on the Stellar DEX.

### Your own deployment

```ts
import { SpieldClient, TESTNET_SERIES, defineSeries } from '@spield/sdk';

const mySeries = defineSeries({
  id: 'my-blend-4', name: 'Blend USDC Series 4', source: 'blend', expiry: 1800000000,
  contracts: { sr, strategy, yieldEngine, market, vault, router, pt, usdc },
  ptAsset: { code: 'SPLDPT10', issuer: 'G...' },
});
const spield = new SpieldClient({ series: [mySeries, ...TESTNET_SERIES] });
```

`customNetwork({ networkName, networkPassphrase, rpcUrl, horizonUrl, explorerUrl })` points the
client at another RPC, such as a local quickstart.

## Advanced: per-contract clients

The series API covers what an app normally needs. For anything else (minting PT and YT directly,
providing liquidity, keep-alives, protocol health, rate guards), import the per-contract clients:

```ts
import { blendDeployment, SorobanClient, SrMarketClient } from '@spield/sdk/advanced';
```

They mirror the contracts one to one and do less for you: amounts are in contract units (SR shares,
not USDC) and there is no automatic trustline. See [USAGE.md](./USAGE.md#advanced).

## Development

```bash
pnpm install
pnpm run typecheck
pnpm test                    # unit + integration, no network
pnpm run build
pnpm run test:package        # imports the built ESM and CJS bundles, both entry points
pnpm run test:e2e:testnet    # live reads against every Testnet series
```

The Testnet write suite runs only when `SPIELD_E2E_SECRET` holds a disposable funded account
(copy `.env.e2e.example`).

---

[USAGE.md](./USAGE.md) · [CHANGELOG.md](./CHANGELOG.md) ·
[github.com/Suryashish/spield_sdk](https://github.com/Suryashish/spield_sdk)
