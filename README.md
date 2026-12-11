# @spield/sdk

TypeScript SDK for **Spield** on Stellar: lock a fixed rate, trade yield, and redeem at maturity,
on Blend USDC series and tokenized-Treasury (USTRY) series, through one small API.

`v0.6.2` · Stellar **mainnet** and **Testnet** · Node 22+ and modern browsers · ESM + CJS + type declarations

## Install

```bash
npm install @spield/sdk     # or: pnpm add @spield/sdk / yarn add @spield/sdk
```

`@stellar/stellar-sdk` ships as a dependency, as do the small official packages for Freighter,
LOBSTR and Albedo (loaded only by `@spield/sdk/wallets`, and only when that wallet is used). You do
not install them separately.

## Quick start: Node, from nothing to a fixed rate

This runs as written on Testnet: a new account, free XLM, some USTRY, and a fixed-rate purchase.
It needs `@stellar/stellar-sdk` for the account and the DEX swap (`npm install @spield/sdk @stellar/stellar-sdk`).

```ts
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { KeypairSigner, SpieldClient } from '@spield/sdk';

// 1. A new Testnet account with free XLM from Friendbot.
const keypair = Keypair.random();
await fetch(`https://friendbot.stellar.org/?addr=${keypair.publicKey()}`);

// 2. A client that signs with it, and the newest live USTRY series.
const spield = new SpieldClient({ signer: new KeypairSigner(keypair) });
await spield.loadSeries();             // picks up series launched after this SDK version
const series = spield.ustrySeries();

// 3. Add the USTRY trustline, then swap 100 XLM for USTRY on the Stellar DEX. The swap is bounded:
//    destMin is the best path's quoted USTRY minus 1%, so a price move before it lands cancels it.
await series.ensureTrustlines();
const horizon = new Horizon.Server('https://horizon-testnet.stellar.org');
const USTRY = new Asset('USTRY', 'GC3CW7EDYRTWQ635VDIGY6S4ZUF5L6TQ7AA4MWS7LEQDBLUSZXV7UPS4');
const [route] = (await horizon.strictSendPaths(Asset.native(), '100', [USTRY]).call()).records;
if (!route) throw new Error('No XLM to USTRY path on the DEX right now');
const destMin = (Number(route.destination_amount) * 0.99).toFixed(7); // quote minus 1% tolerance
const swap = new TransactionBuilder(await horizon.loadAccount(keypair.publicKey()), {
  fee: '1000',
  networkPassphrase: Networks.TESTNET,
})
  .addOperation(Operation.pathPaymentStrictSend({
    sendAsset: Asset.native(), sendAmount: '100', destination: keypair.publicKey(), destAsset: USTRY,
    destMin,
    path: route.path.map((a) => (a.asset_type === 'native' ? Asset.native() : new Asset(a.asset_code!, a.asset_issuer!))),
  }))
  .setTimeout(60)
  .build();
swap.sign(keypair);
await horizon.submitTransaction(swap);

// 4. Check the market, then lock a fixed rate with 1 USTRY.
const info = await series.getInfo();   // impliedApyPct, liquidity, actions, warnings
const quote = await series.quoteBuyPt({ amount: '1' });
console.log(`1 USTRY buys ${quote.ptOut.formatted} PT at ${quote.fixedApyPct.toFixed(2)}% fixed`);
const result = await series.buyPt({ amount: '1' });
console.log(result.explorerUrl);

// 5. What you hold, and when to redeem it.
const position = await series.getPosition();
console.log(`${position.pt.formatted} PT; call series.redeem() after ${series.maturityDate.toISOString().slice(0, 10)}`);
```

Testnet pools are small (a few hundred USTRY, about a dozen USDC on Blend), so keep amounts to a
few units and check `info.liquidity` first: a size the pool cannot fill is refused with a clear
message, and a large one moves the price (`quote.fixedApyPct` falls below `info.impliedApyPct`).

## Quick start: in a browser

```ts
import { SpieldClient } from '@spield/sdk';
import { pickWallet, restoreWallet } from '@spield/sdk/wallets';

// On page load, last time's wallet (no prompt); on a button click, a picker dialog.
const wallet = (await restoreWallet()) ?? (await pickWallet());   // null if the user closes it
const spield = new SpieldClient({ signer: wallet ?? undefined });  // Testnet; reads work without a wallet
await spield.loadSeries();

spield.listSeries({ status: 'live' });   // [{ id, name, asset, maturityDate, daysToMaturity, ... }]
const series = spield.series('testnet-blend-3');

const info = await series.getInfo();
info.impliedApyPct;   // fixed APY a PT buyer locks in today
info.actions.buyPt;   // false if the pool is empty, the series matured, or the cap is reached
info.warnings;        // plain-English reasons when something is unavailable

const quote = await series.quoteBuyPt({ amount: '1' });   // 1 USDC
await series.buyPt({ amount: '1' });                      // adds the PT trustline first if needed
// ...after maturity:
await series.redeem();                                    // all PT back to USDC
```

Every write simulates first, asks the wallet to sign, submits, and resolves once the network
confirms it:

```ts
{ hash, explorerUrl, status: 'success', steps: [/* one entry per signed transaction */] }
```

## Mainnet

Pass `mainnet()` as the network. Everything else is the same API: the client serves the mainnet
series, loads the mainnet hosted list, and builds every transaction for the public network.

```ts
import { SpieldClient, mainnet } from '@spield/sdk';
import { pickWallet, restoreWallet } from '@spield/sdk/wallets';

const network = mainnet({ rpcUrl: 'https://your-rpc-provider.example' }); // your own RPC in production
const wallet = (await restoreWallet({ network })) ?? (await pickWallet({ network }));
const spield = new SpieldClient({ network, signer: wallet ?? undefined });
await spield.loadSeries();

const blend = spield.series('mainnet-blend-4');            // live Blend USDC series
const quote = await blend.quoteBuyPt({ amount: '10' });    // 10 USDC -> PT at today's fixed rate
const p = await blend.preview('buyPt', { amount: '10' });  // simulate first: real funds
if (p.ok) await blend.buyPt({ amount: '10' });

const portfolio = await spield.getPortfolio();             // every mainnet position
await spield.redeemMatured();                              // matured series: redeem PT, claim yield, vault receipts
```

| id | Asset | Term | Maturity (UTC) | State |
|---|---|---|---|---|
| `mainnet-blend-4` | USDC (Circle) | 60 days | 2027-01-29 18:20 | live |
| `mainnet-ustry-2` | USTRY (Etherfuse) | 60 days | 2027-01-26 17:51 | live |
| `mainnet-ustry-1` | USTRY (Etherfuse) | 30 days | 2026-12-27 17:49 | live |
| `mainnet-blend-3` | USDC (Circle) | 30 days | 2026-12-27 17:41 | live |
| `mainnet-blend-2` | USDC (Circle) | 15 days | 2026-10-26 23:12 | matured: exits only |
| `mainnet-blend-1` | USDC (Circle) | 30 days | 2026-09-30 23:09 | matured: exits only |

The four live series (Blend Series 4 launched 2026-11-30, the other three 2026-11-27) take the
whole API: quote, buy and sell PT and YT, `fixedRate.deposit` on the Blend series, `getNav` on the USTRY series, `getPosition`, `claimYield` and
`redeem`. Pools are small at launch, so quote before you size a trade: `getInfo()` reports
`liquidity`, `depositHeadroom` and a `warnings` line when an action is unavailable. Blend Series 3
and 4 each cap deposits at 50 USDC across the whole series while they are guarded launches.

The matured Blend Series 1 and 2 serve exits: `redeem`, `claimYield`, `fixedRate.redeem`,
`redeemMatured` and `getPortfolio`; LP withdrawal is `SrMarketClient.removeLiquidity` in
`@spield/sdk/advanced`. A mainnet series launched later appears through the signed hosted list
without an SDK release.

What differs from Testnet:

- **Real funds.** Every write spends real XLM in fees and moves real USDC. `preview()` an action
  first; it simulates against mainnet and signs nothing.
- **Bring your own RPC for production.** SDF runs no public mainnet RPC. `mainnet()` defaults to the
  free community endpoint `https://mainnet.sorobanrpc.com`, which rate-limits bursts. The SDK keeps
  at most 4 requests in flight per RPC (`rpcConcurrency`) and retries a request refused with HTTP 429
  after a pause, so reads still succeed, but a portfolio read can take tens of seconds there. Pass a
  provider you have an agreement with: `mainnet({ rpcUrl, horizonUrl })`.
- **Fees follow the network.** Mainnet's Soroban inclusion fee often sits above the 100-stroop
  minimum (200 at every percentile on 2026-11-22), and a transaction offering less waits until it
  expires. Writes offer the 90th percentile of recent fees, capped at 0.1 XLM
  (`inclusionFee: 'auto'`, `maxInclusionFee`). Pass `inclusionFee: 2000` to fix it.
- **Wallets must be on mainnet.** Pass the same `network` to `pickWallet`, `connectWallet` and
  `restoreWallet`: a wallet left on Testnet is refused at connect, and every signature is checked
  against the public network before it is submitted.
- **No faucets.** An account needs XLM for the base reserve and fees, plus 0.5 XLM per trustline.
- **Series ids name their network.** A mainnet client refuses a Testnet series and the reverse, so a
  copied config fails at startup instead of calling contracts that do not exist.
- **Blend PT codes repeat.** Series 1 and 2 both use `SPLDPT` under different issuers; Series 3
  and 4 use `SPLDPT3` and `SPLDPT4`. Compare `code:issuer`, never the code alone. `ensureTrustlines()` adds the right
  one.
- **Mainnet USTRY is Etherfuse's** `USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC`,
  priced by RedStone's SEP-40 feed. It trades on the Stellar DEX against Circle USDC near NAV. Only
  new deposits need a fresh NAV; exits, PT trades and maturity never wait on it.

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
| `new SpieldClient({ network?, signer?, series?, defaultSeries?, registry?, inclusionFee?, rpcConcurrency? })` | `network`: `testnet()` (default), `mainnet()` or `customNetwork()`. `series` replaces the network's built-in list; `registry: false` turns off the hosted list, `registry: { url, publicKey, timeoutMs, fetch }` configures it. `inclusionFee` (`'auto'` or stroops) and `rpcConcurrency` (default 4) tune writes and RPC load |
| `listSeries({ source?, status? })` | Every known series, newest maturity first. No network call |
| `series(id?)` | A handle for one series. Without an id: your `defaultSeries`, else the newest live Blend series |
| `blendSeries(id?)` / `ustrySeries(id?)` | The same, typed to one source (no narrowing needed); without an id, the newest live series of that source |
| `getPortfolio({ owner?, series? })` | Every non-empty position across all series (or the ids you pass), live and matured |
| `loadSeries({ refresh? })` | Adds series launched after this SDK version, from Spield's signed hosted list. Starts on its own; await it at startup |
| `getAllInfo({ source?, status? })` | `getInfo()` for every series in one call, read in parallel: `{ series, errors }` |
| `redeemMatured({ signer?, onProgress? })` | Settle everything matured for a wallet in one call: redeem PT, claim yield, redeem vault receipts. Reports each attempt; one failing item does not stop the rest, but a wallet problem stops the run (`stoppedBy`) |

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
| Collect accrued yield | `getPosition().claimableYield` (USTRY: `claimableYieldAfterSync`, see below) | `claimYield()` |
| Set up trustlines ahead of time | | `ensureTrustlines()` |
| Will it work, and how many signatures? | | `preview(action, input)` (nothing is signed or sent) |
| Static facts (id, asset, maturity, status), no network call | | `summary()` |

Trades accept `slippageBps` (default `100`, 1%) and explicit bounds (`minPtOut`, `minAmountOut`,
`maxAmountIn`). Writes accept `signer` to override the client's, and `onProgress` for multi-step
actions.

### Blend series only: the fixed-rate vault

The simplest fixed rate: deposit USDC, get a receipt with a guaranteed payout at maturity. No PT, no
trustline.

```ts
if (series.source === 'blend') {
  await series.fixedRate.quote({ amount: '1' });            // { amountIn, payout, ratePct }
  await series.fixedRate.deposit({ amount: '1' });
  // the receipt shows up in getPosition().fixedRateReceipts right away;
  // after maturity, redeem each one whose `redeemable` is true:
  for (const r of (await series.getPosition()).fixedRateReceipts) {
    if (r.redeemable) await series.fixedRate.redeem({ receiptId: r.receiptId });
  }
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

**USTRY PT pays USTRY, not a fixed dollar amount.** A PT redeems for `face / NAV` USTRY at the
series' high-water NAV, so `fixedApyPct` and `payoutAtMaturity` are dollar figures only if NAV is not
below its high-water mark at maturity. After a drawdown the same USTRY is worth fewer dollars. Nothing
here guarantees dollars.

**Two claimable-yield numbers.** A series can be behind its NAV feed: published prices are folded in
by the next trade, `sync` or claim. `getPosition().claimableYield` is what the stored state would pay
with no sync. `getPosition().claimableYieldAfterSync` (USTRY only) is what `claimYield()` actually
pays, because it syncs first. They are equal when the series is up to date.

## Things worth knowing

**Choose a series explicitly in production code.** Series last weeks, not months. `series()` with no
id follows the newest live Blend series (or any live series once none is left), which is handy for demos but changes under you when a new
series launches. Pass an id, or set `defaultSeries`.

**New series arrive without an SDK upgrade.** The client downloads Spield's signed series list for
its network (Testnet and mainnet each have their own list and signing keys) when it is created and adds any series launched after your SDK version. Await it once at startup:
`await spield.loadSeries()`. If the list is unreachable or its signature does not match the key
pinned in the SDK, the built-in series stay in use and nothing breaks. The list can add series but
never change one the SDK already ships. See [USAGE.md](./USAGE.md#new-series-arrive-without-an-sdk-upgrade).

**Matured series stay in the registry.** Holders still redeem and claim through them. `getPortfolio`
scans all of them so nothing redeemable is missed.

**Amounts.** Strings and numbers are human amounts (`'10.5'`). **A `bigint` is already in base
units**, so `amount: 100n` means 0.00001, not 100. Every Spield token has 7 decimals. Results come back as `TokenAmount`:
`{ raw: 105000000n, formatted: '10.5', decimals: 7, symbol: 'USDC' }`. `JSON.stringify` writes `raw`
as a string, so results can be logged or sent as JSON directly.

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
  yt: '5',
  onProgress: (step, i, total) => console.log(`${step} ${i}/${total}`), // wrap 1/2, buy 2/2
});
```

**Progress step names.** `onProgress(step, index, total)` reports, in order, whichever of these an
action needs: `trustline`, `wrap`, `buy`, `sell`, `unwrap`, `finalize`, `redeem`, `withdraw`, `sync`,
`claim`, `deposit`.

**Check `actions` before showing a button.** `getInfo().actions` says what works right now (series
matured, pool empty, deposit cap reached, NAV stale, vault out of capacity) and `warnings` says why.

**Preview an action for this wallet.** `actions` is about the series; `preview()` also checks the
wallet (balance, holdings, trustlines) and simulates the transaction, stopping where a wallet would
be asked to sign. Nothing is signed or sent:

```ts
const p = await series.preview('buyPt', { amount: '1' });
// { ok: true, steps: ['trustline', 'buy'], signatures: 2, simulated: false }
// { ok: false, reason: 'insufficient_balance', message: 'Cannot buy PT: it needs 1 USDC and ...' }
```

Every action can be previewed (`buyPt`, `sellPt`, `buyYt`, `sellYt`, `redeem`, `claimYield`, and on
Blend `fixedRate.deposit` and `fixedRate.redeem`). Pass `{ owner }` to preview for any address
without a signer.

## Wallets and signers

In a browser, let users connect the wallet they already have, from `@spield/sdk/wallets`:

| Call | What it does |
|---|---|
| `pickWallet({ network?, title?, theme?, remember? })` | A ready-made picker dialog. Resolves to a connected wallet, or `null` if closed |
| `connectWallet(id, { network? })` | Connect one wallet: `'freighter'`, `'xbull'`, `'lobstr'`, `'albedo'`, `'rabet'`, `'hana'` |
| `restoreWallet({ network? })` | Last time's wallet, without a prompt, or `null`. Call it on page load |

`network` is the network the wallet must be on: pass the client's (`mainnet()` or `testnet()`). It
defaults to Testnet. `networkPassphrase` is accepted too.
| `listWallets()` | Every supported wallet and whether this browser has it, to build your own picker |

The connected wallet is a signer (`new SpieldClient({ signer: wallet })`) with `id`, `name`,
`address` (for Freighter it follows account switches made inside the wallet),
`onChange(fn)` for account switches and `disconnect()`. Connecting refuses a wallet set to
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

Every error has a plain-English `message` for people and a `reason` for code, so an app can show
"Add funds" or "Try a smaller amount" without reading the message:

```ts
try {
  await series.buyPt({ amount });
} catch (e) {
  if (!(e instanceof SpieldSdkError)) throw e;
  switch (e.reason) {
    case 'insufficient_balance': return showAddFunds();
    case 'no_liquidity': return showTryASmallerAmount();
    case 'wallet_rejected': return;                    // the user cancelled: stay quiet
    default: if (e.retryable) return retryLater(); showError(e.message);
  }
}
```

| `reason` | Meaning |
|---|---|
| `invalid_input` | A malformed amount, address, slippage or argument |
| `insufficient_balance` | The wallet lacks the asset, PT or YT the action spends |
| `nothing_to_redeem` / `nothing_to_claim` | No PT (or pair, or receipt) to redeem; no yield accrued |
| `no_liquidity` | The pool cannot fill that size |
| `slippage` | A minimum above the current price, or the price moved past the limit |
| `series_matured` | Trading is closed: redeem and claim instead |
| `cap_reached` / `paused` | A deposit cap is full (USTRY: the split cap on new PT/YT); a contract is paused or not accepting this now |
| `nav_stale` / `not_finalized` | USTRY: the NAV is too old to mint; matured but not yet finalized |
| `vault_unavailable` | The fixed-rate vault is not taking deposits (loss, rate guard, capacity) |
| `no_signer` / `wallet_rejected` / `wallet_error` | No signer configured; the user declined in the wallet; the wallet failed (locked, unavailable, unusable response) |
| `wallet_not_installed` / `wrong_network` / `wrong_account` | The chosen wallet is missing, on another network, or signed as another account |
| `trustline_missing` / `unfunded_account` | A needed trustline is missing; the account does not exist on chain yet |
| `browser_required` | A browser-only call ran without a page |
| `rpc_unavailable` / `rpc_timeout` | The RPC failed or did not answer (retryable) |
| `unconfirmed` | Submitted, but the outcome is unknown: check the explorer before resubmitting (not retryable) |
| `submit_failed` | The network rejected the transaction (sequence, fee, reserve or auth) |
| `timing_race` | The ledger changed between simulation and submission: run it again (retryable) |
| `contract_reverted` | Any other contract failure (see `contractCode`) |
| `unknown_series` / `bad_config` | No series with that id; invalid client, network or series setup |
| `partial_action` | A multi-step action stopped after an earlier step confirmed (`failedReason` says why) |

`e.retryable` is true when running the same action again may succeed. A `SpieldContractError` also
carries the contract's own number (`contractCode`, 107 for `Error(Contract, #107)`) and `contract`.
Contract reverts are translated to plain English per contract, so `Error(Contract, #107)` arrives as
*"The deposit would exceed the SR deposit cap. Check the remaining headroom."*

| Class | When |
|---|---|
| `SpieldValidationError` | Bad input, caught before any network call |
| `SpieldSignerError` | No signer, or the wallet refused |
| `SpieldContractError` | The contract would revert (simulation failed), or the transaction failed on chain (the message says why) |
| `SpieldRpcError` | RPC unreachable or silent (each call has a 30 s deadline, `rpcTimeoutMs`), account not funded, submission or confirmation failed |
| `SpieldConfigurationError` | Unknown series id, bad client options |
| `SpieldPartialActionError` | A multi-step action stopped after an earlier step confirmed |

All extend `SpieldSdkError` and carry a `reason`, a `code` (the class) and the original `cause`. Confirmation waits up to two
minutes by default (`confirmationTimeoutMs`). Addresses are checked before any request: an invalid
owner is a `SpieldValidationError`, and a wallet that fails to give its address or returns something
that is not a signed transaction is a `SpieldSignerError`.

## Testnet series

These ship inside the SDK (exported as `TESTNET_SERIES`; the mainnet ones are `MAINNET_SERIES`, see
[Mainnet](#mainnet)). Series launched later come from the
hosted list through `loadSeries()`. `status` and `daysToMaturity` come from the clock, so a series
turns `matured` by itself at its maturity time.

| id | Asset | Maturity (UTC) |
|---|---|---|
| `testnet-blend-3` | USDC | 2026-12-17 |
| `testnet-ustry-2` | USTRY | 2026-11-28 |
| `testnet-blend-2` | USDC | 2026-11-22 21:49 (deposit cap reached: exits only) |
| `testnet-blend-1` | USDC | 2026-09-29 (matured) |

### Getting test funds

| You need | How |
|---|---|
| XLM (fees, reserves) | Friendbot: `https://friendbot.stellar.org/?addr=G...` gives 10,000 test XLM |
| USTRY, for USTRY series | `series.ensureTrustlines()`, then swap XLM for `USTRY:GC3CW7EDYRTWQ635VDIGY6S4ZUF5L6TQ7AA4MWS7LEQDBLUSZXV7UPS4` on the Stellar DEX, as in the Node quick start (100 XLM buys about 60 USTRY) |
| USDC, for Blend series | Blend's own Testnet USDC, `USDC:GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56`. Add its trustline, then use the faucet in Blend's testnet app (testnet.blend.capital). Circle's Testnet USDC is a different asset and does not work for Blend series |

The SDK checks balances before any signature, so a wallet without the right asset gets a message
naming the asset and issuer it needs.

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

To change only the RPC or Horizon of a public network, pass them to the preset:
`testnet({ rpcUrl })`, `mainnet({ rpcUrl, horizonUrl })`. For any other network (a local
quickstart), `customNetwork({ networkName, networkPassphrase, rpcUrl, horizonUrl, explorerUrl })`;
a custom network starts with no series.

## Advanced: per-contract clients

The series API covers what an app normally needs. For anything else (minting PT and YT directly,
providing liquidity, keep-alives, protocol health, rate guards), import the per-contract clients:

```ts
import { blendDeployment, SorobanClient, SrMarketClient } from '@spield/sdk/advanced';
```

They mirror the contracts one to one and do less for you: amounts are in contract units (SR shares,
not USDC) and there is no automatic trustline. See [USAGE.md](./USAGE.md#advanced).

### Trade with SR

SR is the series' yield-bearing wrapper around USDC. The market trades PT and YT against SR, so the
SR routes are the market's own methods, in `@spield/sdk/advanced`. Amounts are SR shares, and
quotes are reads that need no signer.

```ts
import { KeypairSigner, MAINNET_SERIES, mainnet, type BlendSeriesConfig } from '@spield/sdk';
import {
  DEFAULT_SIMULATION_SOURCE, SorobanClient, SrMarketClient, StandardizedReturnClient, blendDeployment,
} from '@spield/sdk/advanced';

const config = MAINNET_SERIES.find((s): s is BlendSeriesConfig => s.id === 'mainnet-blend-4')!;
const deployment = blendDeployment(mainnet(), config);
const signer = new KeypairSigner(process.env.SPIELD_SECRET!);   // leave out for read-only quotes
const soroban = new SorobanClient({ network: deployment, signer, simulationSource: DEFAULT_SIMULATION_SOURCE });
const sr = new StandardizedReturnClient(deployment, soroban, signer);
const market = new SrMarketClient(deployment, soroban, signer);

await sr.deposit({ amount: '5' });                              // USDC in, SR shares out

// Buy PT with SR
const buyPt = await market.quoteBuyPt({ srIn: '2' });           // { input, output, available }
if (buyPt.available) await market.buyPt({ srIn: '2', minPtOut: buyPt.output.raw * 99n / 100n });

// Buy YT with SR: name the YT you want; maxSrIn caps the SR spent (default: quote + 3%)
const buyYt = await market.quoteBuyYt({ ytOut: '1' });          // buyYt.output is the SR cost
if (buyYt.available) await market.buyYt({ ytOut: '1', maxSrIn: buyYt.output.raw * 103n / 100n });

// Sell PT for SR
const sellPt = await market.quoteSellPt({ ptIn: '1' });
await market.sellPt({ ptIn: '1', minSrOut: sellPt.output.raw * 99n / 100n });

// Sell YT for SR
const sellYt = await market.quoteSellYt({ ytIn: '1' });
await market.sellYt({ ytIn: '1', minSrOut: sellYt.output.raw * 99n / 100n });

await sr.redeem({ shares: '1' });                               // SR back to USDC
```

Every trade also takes `deadlineLedger` and `signer`. PT is a classic asset, so the wallet needs its
trustline first (`spield.series(id).ensureTrustlines()`).

**The USDC routes** are the series calls in the tables above: `quoteBuyPt` / `buyPt`, `quoteSellPt` /
`sellPt`, `quoteBuyYt` / `buyYt` and `quoteSellYt` / `sellYt` on a series handle take and pay USDC (with `slippageBps`; the YT trades take two signatures on Blend). At contract level the same routes are `SrRouterClient` in
`@spield/sdk/advanced`.

## Examples

Six small runnable examples ship in the package, under `node_modules/@spield/sdk/examples/`, and in
the repository's [`examples/`](./examples) folder. Each has its own README and runs with
`pnpm install && pnpm start` (they read Testnet).

| Example | What it shows |
|---|---|
| [`series-overview`](./examples/series-overview) | Every series in the registry, with live market data |
| [`market-quotes`](./examples/market-quotes) | Quotes for buying and selling PT and YT at three sizes |
| [`fixed-rate-vault`](./examples/fixed-rate-vault) | The simplest fixed rate: deposit USDC, get a receipt with a set payout |
| [`portfolio-snapshot`](./examples/portfolio-snapshot) | One wallet's holdings across every series |
| [`error-handling`](./examples/error-handling) | Every error the SDK throws, and how to tell them apart |
| [`amount-utils`](./examples/amount-utils) | The amount helpers, checked offline |

The repository also has [`sdk-test-app`](./examples/sdk-test-app), a plain browser console for trying
the API by hand; it is not in the npm package.

## Development

```bash
pnpm install
pnpm run typecheck
pnpm test                    # unit + integration, no network
pnpm run build
pnpm run test:package        # imports the built ESM and CJS bundles, both entry points
pnpm run test:e2e:testnet    # live reads against every Testnet series
pnpm run test:e2e:mainnet    # mainnet, read-only: wiring, state, holder exits simulated, nothing signed
```

The mainnet suite takes `SPIELD_MAINNET_RPC_URL` to use your own RPC.

These run from a clone of the repository. The Testnet write suite runs only when
`SPIELD_E2E_SECRET` holds a disposable funded account (copy `.env.e2e.example`).

---

[USAGE.md](./USAGE.md) · [CHANGELOG.md](./CHANGELOG.md) ·
[github.com/Suryashish/spield_sdk](https://github.com/Suryashish/spield_sdk)
