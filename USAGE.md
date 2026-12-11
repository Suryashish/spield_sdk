# Using the Spield SDK

Worked examples for `@spield/sdk` 0.6. The [README](./README.md) has the API tables; this guide
shows them in use. The examples run against Stellar Testnet; [Mainnet](#mainnet) shows the one
change that moves them to mainnet.

- [Setup and signers](#setup-and-signers)
- [Mainnet](#mainnet)
- [Choosing a series](#choosing-a-series)
- [Reading market info and positions](#reading-market-info-and-positions)
- [Lock a fixed rate](#lock-a-fixed-rate)
- [Exit early](#exit-early)
- [Go long yield](#go-long-yield)
- [Redeem and claim at maturity](#redeem-and-claim-at-maturity)
- [Preview before acting](#preview-before-acting)
- [Portfolio](#portfolio)
- [Bots: every series at once](#bots-every-series-at-once)
- [Errors](#errors)
- [Amounts](#amounts)
- [Custom deployments](#custom-deployments)
- [Advanced](#advanced)

## Setup and signers

Reads need no signer. Writes need one, either on the client or on the call.

```ts
import { SpieldClient } from '@spield/sdk';

const spield = new SpieldClient();                  // read-only, Testnet
const series = spield.series('testnet-blend-3');
console.log((await series.getInfo()).impliedApyPct);
```

**The user's own wallet, in a browser.** `@spield/sdk/wallets` connects Freighter, xBull, LOBSTR,
Albedo, Rabet and Hana. The result is a signer you pass straight to the client.

```ts
import { SpieldClient } from '@spield/sdk';
import { pickWallet, restoreWallet } from '@spield/sdk/wallets';

// On page load: last time's wallet, without a prompt (null if there is none).
let wallet = await restoreWallet();

// On a "Connect wallet" click: a small picker dialog; null if the user closes it.
wallet ??= await pickWallet();

if (wallet) {
  const spield = new SpieldClient({ signer: wallet });
  console.log(wallet.name, wallet.address);   // "Freighter", "G..."
}
```

`pickWallet()` lists every supported wallet, marks the ones the browser has, links to the install
page for the rest, and shows the wallet's own error (declined, wrong network) so the user can try
again. It renders in a shadow root, so your page's CSS does not affect it; pass
`{ theme: 'light' | 'dark' }` to override the system setting and `{ title }` for the heading.

To build your own picker instead, use the two calls it is made of:

```ts
import { connectWallet, listWallets } from '@spield/sdk/wallets';

const wallets = await listWallets();
// [{ id: 'freighter', name: 'Freighter', installed: true, installUrl, webBased: false }, ...]
const wallet = await connectWallet('xbull');
```

- **Network.** A wallet that reports its network (Freighter) must be on Testnet: `connectWallet`
  refuses otherwise with *"Freighter is set to PUBLIC. Switch it to TESTNET and try again."*, and
  each signature checks again in case the user switched after connecting. Pass
  `{ networkPassphrase }` for another network.
- **Every signature is verified before it is sent.** The SDK checks that the wallet signed this
  transaction with the connected account for the expected network. Several wallets sign with
  whichever account is active, and LOBSTR's API takes no network, so a mismatch is caught here with
  *"… returned a signature that is not valid for GABC…WXYZ on TESTNET"* instead of a failed submission.
- **Remembering.** The chosen wallet's id is kept in `localStorage`, so `restoreWallet()` works
  after a reload. `{ remember: false }` skips that; `wallet.disconnect()` forgets it. Albedo, LOBSTR
  and Rabet always ask again, so they never restore; xBull restores only on its older builds.
- **Account switches.** For Freighter, `wallet.address` follows the account selected in the wallet:
  it is refreshed on every `getAddress()`, which every SDK read and write calls, so a switch is
  picked up without reconnecting, and `wallet.onChange(({ address, network }) => ...)` fires once per
  change (account or network). An action that is already running stays on the account it started
  with: if the user switches mid-action, its next signature fails with `wrong_account` rather than
  running for the other account. Other wallets keep the account chosen at connect.
- **Errors** are `SpieldSignerError` with the wallet's own reason (not installed, declined, locked,
  wrong network), whatever shape the wallet reports it in.
- **Closing the picker always works**, even while a wallet's popup is open; a connection that
  completes after that is ignored.
- **Server-side rendering.** Importing `@spield/sdk/wallets` on a server is safe; nothing touches
  `window` until you call it. The wallet packages load only when that wallet is used, and the root
  `@spield/sdk` never loads them.

**Freighter without the wallets module.** Pass the `@stellar/freighter-api` module to
`FreighterSigner`. The no-argument form only works when the page has put Freighter's API on
`globalThis.freighterApi`, which a bundled app does not.

```ts
import * as freighterApi from '@stellar/freighter-api';
import { FreighterSigner, SpieldClient } from '@spield/sdk';

const spield = new SpieldClient({ signer: new FreighterSigner(freighterApi) });
```

**A secret key, in Node.** For scripts, bots and backends. Keep the secret in the environment. Never
ship a funded secret to a browser. To start from nothing (a new key, Friendbot XLM, test USTRY and a
first purchase), copy the Node quick start in the [README](./README.md#quick-start-node-from-nothing-to-a-fixed-rate);
it runs as written. `Keypair.random().secret()` from `@stellar/stellar-sdk` makes a new Testnet key.

```ts
import { KeypairSigner, SpieldClient } from '@spield/sdk';

const signer = new KeypairSigner(process.env.SPIELD_SECRET!);   // S...
const spield = new SpieldClient({ signer });
console.log(await signer.getAddress());
```

**Any other wallet.** `ManualSigner` takes the address and a function that signs an XDR string.
This is the shape of Stellar Wallets Kit, WalletConnect and passkey wallets.

```ts
import { ManualSigner, SpieldClient } from '@spield/sdk';

const signer = new ManualSigner(address, async (xdr, { networkPassphrase, address }) => {
  const { signedTxXdr } = await kit.signTransaction(xdr, { networkPassphrase, address });
  return { signedTxXdr };
});
const spield = new SpieldClient({ signer });
```

A signer is any object with `getAddress()` and `signTransaction(xdr, { networkPassphrase, address })`.
To use a different signer for one call, pass `signer` to it: `series.buyPt({ amount: '10', signer })`.

## Mainnet

The client takes a network. `testnet()` is the default; `mainnet()` is the public network.

```ts
import { KeypairSigner, SpieldClient, mainnet } from '@spield/sdk';

const network = mainnet({ rpcUrl: process.env.MAINNET_RPC_URL });   // undefined: the default RPC
const spield = new SpieldClient({ network, signer: new KeypairSigner(process.env.SPIELD_SECRET!) });
spield.listSeries();   // mainnet-blend-4, mainnet-ustry-2, mainnet-ustry-1, mainnet-blend-3 (live), mainnet-blend-2, mainnet-blend-1 (matured)
```

In a browser, give the wallet calls the same network, so a wallet left on Testnet is refused before
anything is signed:

```ts
import { pickWallet, restoreWallet } from '@spield/sdk/wallets';

const wallet = (await restoreWallet({ network })) ?? (await pickWallet({ network }));
const spield = new SpieldClient({ network, signer: wallet ?? undefined });
```

**What a mainnet client knows.** `MAINNET_SERIES` and anything added by the signed list at
`https://www.spield.live/sdk/mainnet-series.json`. That list has its own pinned keys, separate from
Testnet's, so a key used for Testnet can never add a mainnet series. A mainnet client refuses a
Testnet series (and the reverse) at startup, by id and by contract address.

| id | Asset | Term | Maturity (UTC) | State |
|---|---|---|---|---|
| `mainnet-blend-4` | USDC (Circle) | 60 days | 2027-01-29 18:20 | live, deposits capped at 50 USDC |
| `mainnet-ustry-2` | USTRY (Etherfuse) | 60 days | 2027-01-26 17:51 | live |
| `mainnet-ustry-1` | USTRY (Etherfuse) | 30 days | 2026-12-27 17:49 | live |
| `mainnet-blend-3` | USDC (Circle) | 30 days | 2026-12-27 17:41 | live, deposits capped at 50 USDC |
| `mainnet-blend-2` | USDC (Circle) | 15 days | 2026-10-26 23:12 | matured: exits only |
| `mainnet-blend-1` | USDC (Circle) | 30 days | 2026-09-30 23:09 | matured: exits only |

**Trading on the live series.** The same verbs as on Testnet. The launch pools are small, so read
the pool first and simulate before you send:

```ts
const s4 = spield.series('mainnet-blend-4');
const info = await s4.getInfo();         // impliedApyPct, liquidity, depositHeadroom, warnings
const quote = await s4.quoteBuyPt({ amount: '2' });
const p = await s4.preview('buyPt', { amount: '2' });
if (p.ok) await s4.buyPt({ amount: '2' });  // adds the SPLDPT4 trustline first if it is missing

const tsy = spield.ustrySeries('mainnet-ustry-2');
const nav = await tsy.getNav();          // RedStone SEP-40 price; only new deposits need it fresh
await tsy.buyPt({ amount: '10' });       // 10 USTRY -> PT; needs a USTRY trustline and USTRY
```

Mainnet USTRY (`USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC`) is bought on the
Stellar DEX with Circle USDC; it trades within a few basis points of NAV.

**Exits on the matured series.** A holder settles everything in one call, or action by action:

```ts
const result = await spield.redeemMatured();            // PT redeem, yield claim, vault receipts
for (const step of result.steps) console.log(step.seriesId, step.action, step.ok ? 'ok' : step.reason);

// or one series at a time, simulated first
const s2 = spield.series('mainnet-blend-2');
const p = await s2.preview('redeem');                  // { ok, steps, signatures, simulated }
if (p.ok) await s2.redeem();
await s2.claimYield();
```

Liquidity providers withdraw through the advanced market client (see
[Add and remove liquidity](#add-and-remove-liquidity-on-a-blend-market)):

```ts
import { blendDeployment, SorobanClient, SrMarketClient, DEFAULT_SIMULATION_SOURCE } from '@spield/sdk/advanced';
import { MAINNET_SERIES, mainnet } from '@spield/sdk';

const config = MAINNET_SERIES.find((s) => s.id === 'mainnet-blend-2')!;
if (config.source !== 'blend') throw new Error('not a Blend series');
const deployment = blendDeployment(mainnet(), config);
const soroban = new SorobanClient({ network: deployment, simulationSource: DEFAULT_SIMULATION_SOURCE, signer });
const market = new SrMarketClient(deployment, soroban, signer);
const { shares } = await market.getLpPosition({ owner: await signer.getAddress() });
await market.removeLiquidity({ shares: shares.raw });   // PT and SR back; then redeem PT, unwrap SR
```

**RPC.** `mainnet()` uses `https://mainnet.sorobanrpc.com` unless you pass `rpcUrl`. It is free, has
browser CORS, and rate-limits bursts with HTTP 429. Every client in the process shares a limit of
`rpcConcurrency` requests in flight per RPC URL (default 4), and a request refused with 429 or 503
is retried up to three times after a pause (honouring `Retry-After`). That keeps reads working on
the free endpoint, slowly; for production, use a provider you have an agreement with and raise
`rpcConcurrency` to what it allows.

**Fees.** A Soroban transaction pays a resource fee (set by simulation) plus an inclusion fee. The
SDK offers the 90th percentile of the network's recent inclusion fees, at least 100 stroops and at
most `maxInclusionFee` (default 1,000,000 stroops, 0.1 XLM), read at most every 30 seconds. On
2026-11-22 mainnet charged 200 at every percentile, so a fixed 100 would have waited in the queue
until it expired. Set `inclusionFee: 1000` (stroops) to fix the fee instead. Trustline transactions
follow Horizon's recent fees the same way. A transaction the network refuses as underpriced fails
with `reason: 'submit_failed'` and a message saying so; nothing happened, so retrying is safe.

**Accounts.** There is no Friendbot. A new account needs at least 1 XLM to exist, 0.5 XLM more per
trustline, and a little for fees. An unfunded account fails with `reason: 'unfunded_account'`.

**Testing your integration against mainnet without spending.** `preview()` simulates against the
real contracts and stops before signing. To check the full build up to the signature (fee,
footprint, network), sign with a `ManualSigner` that records the XDR and refuses:

```ts
const seen: string[] = [];
const dryRun = new ManualSigner(address, async (xdr) => { seen.push(xdr); throw new Error('User declined: dry run'); });
const r = await spield.redeemMatured({ signer: dryRun });   // r.stoppedBy.reason === 'wallet_rejected'
// seen[0] is the exact transaction a wallet would have been asked to sign
```

This is what the SDK's own mainnet suite does (`pnpm run test:e2e:mainnet`).

## Choosing a series

A series is one deployment with a fixed maturity. They last weeks, so the SDK ships a list of every
known series on each network (`TESTNET_SERIES`, `MAINNET_SERIES`) and you pick one by id.

```ts
const spield = new SpieldClient();

spield.listSeries();                                 // all of them, newest maturity first
spield.listSeries({ status: 'live' });
spield.listSeries({ source: 'ustry', status: 'live' });
// [{ id, name, source, asset, expiry, maturityDate, status, daysToMaturity }, ...]
```

`listSeries()` makes no network call. Each entry is static: `status` and `daysToMaturity` come from
the clock.

### New series arrive without an SDK upgrade

Spield hosts a signed list of every series per network: `https://www.spield.live/sdk/testnet-series.json`
and `https://www.spield.live/sdk/mainnet-series.json`. A Testnet or mainnet client starts downloading
its network's list the moment you create it and adds any series launched after
your SDK version. Await `loadSeries()` once at startup so a brand-new series is included before you
list or pick one:

```ts
const spield = new SpieldClient({ signer });
const registry = await spield.loadSeries();
// { state: 'loaded', added: ['testnet-blend-4'], skipped: [] }
spield.listSeries();                                 // now includes testnet-blend-4
```

`loadSeries()` never throws. If the list cannot be downloaded within five seconds, or its signature
does not match a key built into the SDK, you get `state: 'failed'` with an `error`, and the client
keeps using the series it ships with. Nothing else changes, so an offline app still works. Calling
`loadSeries()` again returns the same result without downloading again; a failure is retried once
30 seconds have passed.

- **It only adds series.** A series id is never changed once published: an entry whose id the client
  already knows, from the SDK or from an earlier load, is kept as it was and listed in `skipped` if
  the list disagrees. A list older than one already loaded is refused.
- **It is signed.** The SDK checks an ed25519 signature against keys pinned in the SDK, so neither
  the web host nor a cache in between can slip in a contract address.
- **Entries a newer SDK understands are skipped,** for example a new yield source, and listed in
  `skipped` with the reason.
- **`added`** lists every series the hosted list has added to this client so far.
- **Long-running processes** (a bot, a server) can pick up a series launched while they run with
  `await spield.loadSeries({ refresh: true })`. Note that `series()` with no id can then return the
  new series, which is one more reason to pass an id.
- **It makes a network request when the client is created.** In server-side rendering or tests where
  that is unwanted, pass `registry: false`. It is also off when you pass your own `series` list or a
  custom network. Point it elsewhere with `registry: { url, publicKey }`.

If you call `series(id)` for a new series before the list has finished loading, the error says so:
*"The hosted series list is still loading: await spield.loadSeries() first."* If the list could not
be loaded, the error says why.

**Pick an id explicitly in production code.**

```ts
const series = spield.series('testnet-blend-3');
```

`series()` with no id returns your `defaultSeries`, and without one it returns the newest live Blend
series (or, once every Blend series has matured, the newest live series of any source). That is
handy for a demo and wrong for a product: the answer changes when a new series launches, and it can
switch you from USDC to USTRY. If you want
a fallback that never moves under you, set it once:

```ts
const spield = new SpieldClient({ defaultSeries: 'testnet-blend-3' });
// With the hosted list on (the default), an unknown defaultSeries is reported by series(), after
// loadSeries(), since it may be a series the list adds; with registry: false the constructor throws.
spield.series();                                     // testnet-blend-3
```

**Matured series stay in the registry.** Holders still redeem and claim through them, so do not
filter them out of anything that shows balances.

```ts
const matured = spield.listSeries({ status: 'matured' });
```

For the current `status` and `daysToMaturity` of a handle you have held for a while, call
`series.summary()`.

**Narrowing to a source.** `series(id)` returns a `BlendSeries | UstrySeries`. Narrow on `source` to
reach `fixedRate` (Blend) or `getNav()` (USTRY), or use the typed shortcuts, which throw a
`SpieldConfigurationError` for the wrong source:

```ts
const s = spield.series('testnet-ustry-2');
if (s.source === 'ustry') console.log(await s.getNav());

const blend = spield.blendSeries('testnet-blend-3');   // BlendSeries
const ustry = spield.ustrySeries();                    // newest live USTRY series
```

## Reading market info and positions

`getInfo()` is the live read for a series.

```ts
const info = await series.getInfo();

info.impliedApyPct;      // fixed APY a PT buyer locks in now, e.g. 4.8. null with no liquidity or after maturity
info.ptPrice;            // price of 1 PT in the series asset. null without liquidity
info.liquidity.formatted;
info.tvl.formatted;
info.depositCap;         // TokenAmount, or null when uncapped. USTRY: the cap on minting PT/YT (the split cap)
info.depositHeadroom;    // room left under depositCap
info.fixedRateVaultPct;  // Blend only: the vault's rate for a new receipt. null on USTRY
info.paused;
```

**Drive your UI from `actions` and `warnings`.** `actions` says which verbs work right now, and
`warnings` says why one does not (series matured, pool empty, deposit cap reached, NAV stale, vault
out of capacity, a read that failed). Check `actions` before you show a button, and show `warnings`
as the explanation.

```ts
const info = await series.getInfo();

buyPtButton.disabled = !info.actions.buyPt;
buyYtButton.disabled = !info.actions.buyYt;
depositButton.hidden = !info.actions.fixedRateDeposit;     // always false on USTRY
notice.textContent = info.warnings.join(' ');
```

The flags are `buyPt`, `sellPt`, `buyYt`, `sellYt`, `redeem`, `claimYield` and `fixedRateDeposit`.
They reflect what the SDK would let through, so a closed flag means the call would be refused. They
are a snapshot: the market can move before the user clicks, and every write still checks again.

**Positions.** `getPosition()` values one wallet's holdings in one series, in the series asset.

```ts
const pos = await series.getPosition({ owner: 'G...' });   // owner defaults to the signer

pos.assetBalance.formatted;    // USDC or USTRY in the wallet
pos.pt.formatted;
pos.yt.formatted;
pos.claimableYield.formatted;  // what claimYield() would collect
pos.redeemable.formatted;      // what redeem() with no arguments would pay now
pos.estimatedValue.formatted;  // PT, YT, claimable yield, LP and open receipts. Excludes assetBalance
pos.lp;                        // { shares, value } or null
pos.fixedRateReceipts;         // Blend only, otherwise []
pos.needsTrustline;            // true if the wallet cannot yet receive PT or the asset
pos.isEmpty;                   // holds nothing in this series (ignores assetBalance)
```

Gate the buttons on the position the same way: `pos.redeemable.raw > 0n` for a redeem button,
`pos.claimableYield.raw > 0n` for a claim button.

On a USTRY series, PT and YT are USD face, not USTRY. `pos.pt` and every `pt` or `yt` argument is in
USD face; the asset you spend and receive is USTRY.

## Lock a fixed rate

There are two ways to a fixed rate, and they differ in what you hold afterwards.

### Through PT

Buy PT below face value and it is worth one unit at maturity. The market sets the price, so the rate
moves with trades.

```ts
const quote = await series.quoteBuyPt({ amount: '2' });      // 2 USDC

quote.amountIn.formatted;         // 100
quote.ptOut.formatted;            // PT you would receive
quote.payoutAtMaturity.formatted; // what the PT pays if held to maturity
quote.fixedApyPct;                // the rate this purchase locks in, after price impact

const result = await series.buyPt({ amount: '2', slippageBps: 50 });
console.log(result.hash, result.explorerUrl);
```

Slippage defaults to 100 bps (1%). To set the floor yourself, pass `minPtOut`, which replaces the
derived one.

```ts
await series.buyPt({ amount: '2', minPtOut: quote.ptOut.raw * 995n / 1000n });
```

If the wallet has no trustline for PT, `buyPt` adds it first. That is one more signature and one
more entry in `result.steps`. To keep that out of the buy flow, call `series.ensureTrustlines()`
during onboarding. It resolves to `null` when nothing was missing.

On a USTRY series the same calls work with USTRY as the amount. `payoutAtMaturity` is valued at
today's NAV, so the USTRY actually paid is a little lower if NAV rises before maturity.
`fixedApyPct` is in dollar terms either way, but only while NAV is not below its high-water mark at
maturity: PT pays a USTRY amount, so after a drawdown that USTRY is worth fewer dollars than the
quoted rate implies.

### Through the Blend vault

Deposit USDC and get a receipt with a guaranteed payout at maturity. There is no PT and no
trustline, and the rate is the vault's, not the market's.

```ts
const series = spield.blendSeries('testnet-blend-3');

if ((await series.getInfo()).actions.fixedRateDeposit) {
  const q = await series.fixedRate.quote({ amount: '2' });
  console.log(`${q.amountIn.formatted} USDC -> ${q.payout.formatted} USDC at ${q.ratePct}%`);

  await series.fixedRate.deposit({ amount: '2' });
}
```

The vault turns deposits away for reasons `getInfo()` explains: a recognized venue loss, a Blend
position below its high-water rate, no spare capacity, a reached cap. The receipt then shows up in
`getPosition().fixedRateReceipts` with `principal`, `payout`, `ratePct`, `remaining`, `open` and
`redeemable`.

After maturity, redeem it. The vault pays out whatever the venue can release at that moment, so a
large receipt can take more than one call. Repeat until it closes:

```ts
for (let attempt = 0; attempt < 5; attempt += 1) {
  const { fixedRateReceipts } = await series.getPosition();
  const receipt = fixedRateReceipts.find((r) => r.open && r.redeemable); // ids come from the position
  if (!receipt) break;                                // closed receipts drop out of the list
  console.log(`receipt ${receipt.receiptId}: still owed ${receipt.remaining.formatted} USDC`);
  await series.fixedRate.redeem({ receiptId: receipt.receiptId });
}
```

The SDK has no early exit for a receipt. If you may want to leave before maturity, use PT.

## Exit early

Sell PT back to the market any time before maturity. The price is the market's, so it may be above
or below what you paid.

```ts
const pos = await series.getPosition();

const quote = await series.quoteSellPt({ pt: pos.pt.raw });   // a bigint is already in base units
console.log(`${quote.amountIn.formatted} PT -> ${quote.amountOut.formatted} USDC`);

await series.sellPt({ pt: pos.pt.raw, slippageBps: 100 });
```

`minAmountOut` sets the floor yourself. Selling is closed after maturity; use `redeem()` then.

Before maturity, `redeem()` also works if you hold an equal amount of YT, because PT plus YT is the
underlying. Without YT it throws a `SpieldValidationError` that says so.

## Go long yield

YT receives all the variable yield until maturity. Buying it is a leveraged bet that rates go up.
Both calls take the YT amount; the quote tells you what it costs.

```ts
const quote = await series.quoteBuyYt({ yt: '5' });
console.log(`${quote.amountOut.formatted} YT costs ${quote.amountIn.formatted} USDC all in`);

await series.buyYt({
  yt: '5',
  maxAmountIn: quote.amountIn.raw * 102n / 100n,     // optional: refuse to pay more than 2% over the quote
  onProgress: (step, index, total) => console.log(`${step} ${index}/${total}`),
});
```

**Two signatures on Blend.** The Blend pool is too heavy to wrap USDC and buy YT in one Soroban
transaction, so `buyYt` signs a `wrap` and then a `buy` (the wrap is skipped when the wallet already
holds enough SR), and `sellYt` signs a `sell` and then an `unwrap`. `onProgress` fires before each
signature, which is the moment to show "step 1 of 2" in the UI. A USTRY series does each of them in one signature.

If the second signature fails, the first has already confirmed. See
[the partial error](#when-a-multi-step-action-stops-halfway).

To leave:

```ts
const quote = await series.quoteSellYt({ yt: '5' });
await series.sellYt({ yt: '5', minAmountOut: quote.amountOut.raw * 99n / 100n });
```

Yield accrues while you hold YT and is collected with `claimYield()`, below. On a USTRY series,
`buyYt` mints new PT and YT, so it pauses while the NAV feed is stale (`actions.buyYt` is false and
`warnings` says why). Selling does not.

## Redeem and claim at maturity

```ts
const pos = await series.getPosition();

if (pos.redeemable.raw > 0n) await series.redeem();           // every PT back to the asset
if (pos.claimableYield.raw > 0n) await series.claimYield();   // accrued YT yield, in the asset
```

After maturity PT alone redeems. `redeem({ pt: '25' })` redeems part of it. Before maturity,
`redeem` needs an equal amount of YT (see [Exit early](#exit-early)).

**USTRY has a finalize step.** A USTRY series freezes its PT and YT allocation once after maturity.
If nobody has done it yet, the first `redeem()` runs it as an extra transaction before the redeem, so
the user signs twice and `steps` has two entries. When the grace period is ending or over and the
series is behind its NAV feed in a way that moves the factor, a `sync` step comes first (three
signatures): finalizing after the grace period freezes the stored state without reading the feed, so
an unsynced finalize would drop yield published before maturity. Before that, finalize reads the
feed itself and no sync is needed.

```ts
const ustry = spield.ustrySeries('testnet-ustry-2');
await ustry.redeem({
  onProgress: (step, index, total) => console.log(`${step} ${index}/${total}`), // finalize 1/2, redeem 2/2 (`sync` comes before `finalize` when the series is behind its feed; a trustline step comes first if USTRY is not trusted yet)
});
```

Finalizing needs a NAV sample published after maturity, or the series' grace period to have passed.
Until then `actions.redeem` is false, `warnings` says when it will be possible, and `redeem()`
throws a `SpieldValidationError` with the same date. A wallet that holds only unsplit receipts
(sUSTRY) and no PT can still withdraw them then, because withdrawing never needs finalization. Redeeming and claiming never read the NAV feed,
so a stale feed does not block them.

On USTRY, `claimYield()` may first run a `sync` step that folds published NAV into the series, so
the claim includes it. Because of that, a USTRY position carries two numbers:
`position.claimableYield` is what the stored state would pay with no sync, and
`position.claimableYieldAfterSync` is what `claimYield()` pays (the two are equal when the series is up
to date). Show the second one next to a Claim button. `estimatedValue` and `redeemable` stay on the
stored basis, so `getPortfolio().totals` does not change with it. Blend positions do not have the
field.

## Preview before acting

`getInfo().actions` says what the series allows. `preview()` answers the question a button needs:
will this action work for this wallet, and how many signatures will it take? It runs every check the
action makes (inputs, balances, holdings, series state, quotes) and the network simulation of its
first transaction, then stops where a wallet would be asked to sign. Nothing is signed or sent.

```ts
const p = await series.preview('buyPt', { amount: '2' });
if (p.ok) {
  button.label = p.signatures > 1 ? `Buy PT (${p.signatures} signatures)` : 'Buy PT';
} else {
  button.disabled = true;
  button.title = p.message;            // the exact message the action would throw
  if (p.reason === 'insufficient_balance') showAddFunds();
}
```

The result is `{ ok, steps, signatures, simulated, reason?, message?, error? }`. `signatures` is the
most the action will ask for; a step can turn out to be unnecessary (a trustline added meanwhile,
nothing left to claim after a USTRY sync) and be skipped. `steps` lists the
signatures in order (`['trustline', 'buy']`, `['wrap', 'buy']`). `simulated` is true when the first
transaction is a contract call that passed simulation; it is false when the first step is a
trustline, because the contract call depends on it and cannot be simulated yet.

Every action can be previewed: `buyPt`, `sellPt`, `buyYt`, `sellYt`, `redeem`, `claimYield`, and on
Blend series `fixedRate.deposit` and `fixedRate.redeem`. The input is the action's own (without
`signer` or `onProgress`). Pass `{ owner: 'G...' }` as the third argument to preview for any
address, without a signer.

## Portfolio

`getPortfolio()` reads every series, live and matured, and returns only those where the wallet
holds something.

```ts
const portfolio = await spield.getPortfolio();                   // the signer's address
// or: await spield.getPortfolio({ owner: 'G...', series: ['testnet-blend-3'] });

for (const p of portfolio.positions) {
  console.log(p.seriesId, p.asset, p.pt.formatted, p.yt.formatted, p.estimatedValue.formatted);
}

portfolio.totals.USDC?.formatted;      // per asset: USDC and USTRY are never added together
portfolio.totals.USTRY?.formatted;
portfolio.errors;                      // [{ seriesId, message, reason }] for a series that could not be read
```

A series that fails to read goes into `errors` and does not hide the rest, so show both.

To clear out everything that has matured, use `redeemMatured()` (next section).

## Bots: every series at once

**All market data in one call.** `getAllInfo()` runs `getInfo()` for every series (or those matching
a filter) in parallel. A series that cannot be read goes into `errors`; the rest are still valid.

```ts
const { series, errors } = await spield.getAllInfo({ status: 'live' });
const best = series
  .filter((s) => s.actions.buyPt && s.impliedApyPct !== null)
  .sort((a, b) => b.impliedApyPct! - a.impliedApyPct!)[0];
```

USDC and USTRY rates are not directly comparable: USTRY PT is USD face, so its APY is in dollars.

**Settle everything matured in one call.** `redeemMatured()` goes through every matured series for
the signer's wallet: it redeems PT (on USTRY, syncing and finalizing first when needed, and withdrawing unsplit receipts),
claims accrued yield, and redeems matured fixed-rate vault receipts. It runs one transaction at a
time on the account it started with, and a failure in one item does not stop the others; each
attempt is reported with its `reason`. It does stop early when the wallet itself is the problem (the
user declined, a wallet error, the wrong network or account), so the user is not asked again for
every remaining item; `stoppedBy` then says why.

```ts
const { steps, stoppedBy } = await spield.redeemMatured({
  onProgress: ({ seriesId, action, step, index, total }) => console.log(seriesId, action, `${step} ${index}/${total}`),
});
for (const s of steps) {
  if (s.ok) console.log(s.seriesId, s.action, s.result!.explorerUrl);
  else console.warn(s.seriesId, s.action, s.reason, s.message);   // e.g. 'not_finalized': try again later
}
```

When nothing matured is held, `steps` is empty, so a bot can run it on a schedule. A USTRY series
that matured but is not finalized yet reports `not_finalized` and settles on a later run, once a NAV
sample after maturity is published or its grace period ends.

## Errors

Every error extends `SpieldSdkError` and carries a `reason` (for code to branch on), a `code` (its
class) and the original `cause`. Branch on `reason` for what to show the user, and on `retryable`
for whether to try again:

```ts
try {
  await series.buyPt({ amount: '2' });
} catch (error) {
  if (!(error instanceof SpieldSdkError)) throw error;
  if (error.reason === 'insufficient_balance') return showAddFunds();
  if (error.reason === 'no_liquidity') return showTryASmallerAmount(); // see getInfo().liquidity
  if (error.reason === 'wallet_rejected') return;                      // the user cancelled
  if (error.retryable) return retryShortly();                          // rpc_unavailable, rpc_timeout, timing_race
  showError(error.message);
}
```

The full list of reasons is in the [README](./README.md#errors). A `SpieldContractError` also has
`contractCode` (the contract's own error number) and `contract` (its id), and a
`SpieldPartialActionError` has `failedReason`, the reason of the step that failed.

The classes still work for coarse handling. Check the subclasses first.

```ts
import {
  SpieldConfigurationError, SpieldContractError, SpieldPartialActionError, SpieldRpcError,
  SpieldSdkError, SpieldSignerError, SpieldValidationError,
} from '@spield/sdk';

try {
  await series.buyPt({ amount: '2' });
} catch (error) {
  if (error instanceof SpieldPartialActionError) {
    // an earlier step confirmed and a later one failed. See below
  } else if (error instanceof SpieldValidationError) {
    // bad input, a matured series, a quote the pool cannot fill. Nothing was sent
  } else if (error instanceof SpieldSignerError) {
    // no signer configured, or the wallet refused
  } else if (error instanceof SpieldContractError) {
    // the contract would revert. error.message is plain English
  } else if (error instanceof SpieldRpcError) {
    // the RPC was unreachable, the account is unfunded, or submission/confirmation failed.
    // If confirmation timed out, check the explorer before resubmitting
  } else if (error instanceof SpieldSdkError) {
    console.error(error.code, error.message, error.cause);
  } else {
    throw error;
  }
}
```

| Class | `code` | When |
|---|---|---|
| `SpieldValidationError` | `validation_error` | Bad input, caught before any network call |
| `SpieldSignerError` | `signer_error` | No signer, or the wallet refused |
| `SpieldContractError` | `contract_error` | The contract would revert (simulation failed), or the transaction failed on chain (the message says why) |
| `SpieldRpcError` | `rpc_error` | RPC unreachable, account not funded, submission or confirmation failed |
| `SpieldConfigurationError` | `configuration_error` | Unknown series id, bad client options |
| `SpieldPartialActionError` | `partial_action` | A multi-step action stopped after an earlier step confirmed |

Contract reverts arrive translated, so `Error(Contract, #107)` reads *"The deposit would exceed the
SR deposit cap. Check the remaining headroom."* Codes 108 (a recognized venue loss closes new
fixed-rate deposits) and 109 (the Blend position is below SR's high-water rate, so new exposure is
refused) are in the table too.

Validation covers most of what a user can get wrong, in the user's terms: *"Blend USDC Series 1
matured on 2026-09-29, so you can no longer buy PT. Use redeem() to turn PT back into USDC..."* Show
`error.message` as it is.

### When a multi-step action stops halfway

A trustline plus a buy, or the two halves of a YT trade, are separate transactions. If a later step
fails after an earlier one confirmed, the SDK throws `SpieldPartialActionError`. It names the step
that failed (`failedStep`), lists the transactions that already confirmed (`completedSteps`, each with
`hash` and `explorerUrl`), and keeps the original error as `cause`.

```ts
try {
  await series.sellYt({ yt: '5' });
} catch (error) {
  if (error instanceof SpieldPartialActionError) {
    console.error(`"${error.failedStep}" failed after`, error.completedSteps.map((s) => s.explorerUrl));
    console.error(error.cause);
    const now = await series.getPosition(); // see where the wallet stands before doing anything else
  }
}
```

The earlier steps are not rolled back, and repeating the whole action would repeat them too. After a
failed `sellYt` the YT is already sold and the proceeds sit in the wallet as SR, so retrying `sellYt`
would sell more YT. Read `getPosition()` first, then finish the remaining step with the advanced
clients (for example `StandardizedReturnClient.redeem` for the SR) or start a fresh action sized from
the new position.

A wallet that throws while signing (the user declined, the extension is locked) reaches you as a
`SpieldSignerError` with the wallet's own error as `cause`, whichever signer you use.

## Amounts

Strings and numbers are human amounts. A `bigint` is already in base units. Every Spield token has 7
decimals.

```ts
import { fromBaseUnits, toBaseUnits } from '@spield/sdk';

toBaseUnits('10.25');       // 102500000n
fromBaseUnits(102500000n);  // "10.25"

await series.buyPt({ amount: '10.25' });        // human amount
await series.buyPt({ amount: 102500000n });     // the same amount in base units
```

Results are `TokenAmount`: `{ raw: 102500000n, formatted: '10.25', decimals: 7, symbol: 'USDC' }`.
Show `formatted`, compute with `raw`. Numbers are accepted, but floating point can produce more than 7 decimals (`0.1 + 0.2` is
`0.30000000000000004`), and JavaScript prints very small or large numbers in exponent form (`1e-7`),
which is rejected. Pass strings for anything you compute or read from user input. In a series call,
more than 7 decimals, a zero or negative amount, or a non-number is a `SpieldValidationError`
(`toBaseUnits` itself converts negatives, for display math). **A `bigint` is always base units**:
`amount: 100n` is 0.00001, not 100.

Rates, prices and APYs come back as plain numbers (`impliedApyPct: 4.8` means 4.8%).

## Custom deployments

A series is plain data. Describe your own with `defineSeries` and the client serves it.

```ts
import { SpieldClient, TESTNET_SERIES, defineSeries } from '@spield/sdk';

const mySeries = defineSeries({
  id: 'my-blend-4',
  name: 'Blend USDC Series 4',
  source: 'blend',
  expiry: 1800000000,                       // unix seconds
  contracts: {
    sr: 'C...', strategy: 'C...', yieldEngine: 'C...', market: 'C...',
    vault: 'C...', router: 'C...', pt: 'C...', usdc: 'C...',
  },
  ptAsset: { code: 'SPLDPT10', issuer: 'G...' },
});

const spield = new SpieldClient({ series: [mySeries, ...TESTNET_SERIES] });
```

`series` replaces the network's built-in list, so spread `TESTNET_SERIES` (or `MAINNET_SERIES`) back
in if you want both. A series that belongs to the other public network is refused. Series
ids must be unique. A USTRY series is `source: 'ustry'` with `contracts: { series, market?, oracle,
receipt, pt, yt, asset }` and an `assetTrustline: { code, issuer }`.

**From a deploy state file.** In a clone of the repository, `scripts/create-e2e-manifest.mjs` turns
the output of the Blend deploy scripts into a ready-made series:

```bash
node scripts/create-e2e-manifest.mjs <deploy.state> <out.json> <id> <name>
```

It writes `{ network, series }`, where `series` is exactly what `defineSeries` takes and `network`
comes from the `SPIELD_E2E_*` environment variables (default: a local quickstart).
`SPIELD_E2E_NETWORK=testnet` or `=mainnet` fills in that network's public endpoints.

```ts
import { readFile } from 'node:fs/promises';
import { SpieldClient, customNetwork, type BlendSeriesConfig, type SpieldNetwork } from '@spield/sdk';

const manifest = JSON.parse(await readFile('out.json', 'utf8')) as { network: SpieldNetwork; series: BlendSeriesConfig };
const spield = new SpieldClient({ network: customNetwork(manifest.network), series: [manifest.series] });
```

**Another RPC or network.** For a private RPC on a public network, pass it to the preset:
`mainnet({ rpcUrl, horizonUrl })` or `testnet({ rpcUrl })`; the client keeps that network's series
and hosted list. `customNetwork` describes any other network, such as a local quickstart, and starts
with no series.

```ts
import { customNetwork } from '@spield/sdk';

const network = customNetwork({
  networkName: 'LOCAL',
  networkPassphrase: 'Standalone Network ; February 2017',
  rpcUrl: 'http://localhost:8000/soroban/rpc',
  horizonUrl: 'http://localhost:8000',
  explorerUrl: 'http://localhost:8000',
});
```

Other client options: `simulationSource` (the account reads simulate as), `confirmationTimeoutMs`
(default 120000), `confirmationPollIntervalMs` (default 1000) and `rpcTimeoutMs` (default 30000, the
deadline for each RPC call, so an RPC that never answers fails with `SpieldRpcError` instead of
hanging). Reads retry twice on a transport failure; a contract error is never retried.
`inclusionFee` (`'auto'` or stroops), `maxInclusionFee` and `rpcConcurrency` are described under
[Mainnet](#mainnet); they apply on every network.

## Advanced

The series API covers what an app normally needs. For anything else, import the per-contract clients
from `@spield/sdk/advanced`. They mirror the contracts one to one and do less for you:

- Amounts are in contract units. On a Blend series the market and engine take SR shares, not USDC.
- There are no automatic trustlines and no multi-step orchestration.
- You build them yourself from a series config.

### Build the clients

```ts
import { KeypairSigner, SpieldClient, TESTNET_SERIES, testnet, type BlendSeriesConfig } from '@spield/sdk';
import {
  BlendStrategyClient, DEFAULT_SIMULATION_SOURCE, SorobanClient, SrMarketClient,
  SrVaultClient, StandardizedReturnClient, YieldEngineClient, blendDeployment,
} from '@spield/sdk/advanced';

const signer = new KeypairSigner(process.env.SPIELD_SECRET!);
const config = TESTNET_SERIES.find((s): s is BlendSeriesConfig => s.id === 'testnet-blend-3')!;

const deployment = blendDeployment(testnet(), config);     // the network plus this series' contracts
const soroban = new SorobanClient({ network: deployment, signer, simulationSource: DEFAULT_SIMULATION_SOURCE });

const sr = new StandardizedReturnClient(deployment, soroban, signer);
const engine = new YieldEngineClient(deployment, soroban, signer);
const market = new SrMarketClient(deployment, soroban, signer);
const vault = new SrVaultClient(deployment, soroban, signer);
const strategy = new BlendStrategyClient(deployment, soroban);   // read-only
```

Every write method takes an optional `signer` too, so the client-level one can be left out.
`SrRouterClient` (the one-transaction USDC routes) is built the same way. `SrTokensClient` also
takes a `HorizonClient`, for trustline checks:
`new SrTokensClient(deployment, soroban, new HorizonClient(deployment), signer)`.

### Mint PT and YT directly

The series API buys PT and YT through the market. To mint them from a deposit instead, wrap USDC
into SR and hand the SR shares to the yield engine. `mintPy` takes SR shares, not USDC.

```ts
const spield = new SpieldClient({ signer });
await spield.series('testnet-blend-3').ensureTrustlines();     // PT is a classic asset; YT is not

const shares = await sr.previewDeposit({ amount: '5' });        // SR you would get for 5 USDC
await sr.deposit({ amount: '5', minSharesOut: shares.raw * 99n / 100n });

await engine.mintPy({ srIn: shares.raw });                      // PT and YT to the signer
```

The reverse is `engine.redeemPy({ amount })`, which before maturity burns equal PT and YT and after
maturity burns PT alone. `engine.claimYield()` pays accrued YT yield out as SR, and
`engine.getClaimableInterest({ owner })` reads it. `sr.redeem({ shares, minUnderlyingOut })` turns SR
back into USDC.

### Add and remove liquidity on a Blend market

The market is a PT and SR pool. Providing liquidity needs both tokens, in SR shares for the SR leg.

```ts
import { toBaseUnits } from '@spield/sdk';
import { MINIMUM_LIQUIDITY } from '@spield/sdk/advanced';

const stats = await market.getStats();                         // ptReserve, srReserve, totalShares, ...

// Later adds are taken at the pool's current ratio, so size the SR leg from the reserves.
const ptIn = toBaseUnits('10');
const srIn = ptIn * stats.srReserve.raw / stats.ptReserve.raw;
await market.addLiquidity({ ptIn, srIn });

const lp = await market.getLpPosition({ owner: await signer.getAddress() });   // shares, ptClaim, srClaim
await market.removeLiquidity({ shares: lp.shares.raw, minPtOut: 0n, minSrOut: 0n });
```

Two things to know:

- **`MINIMUM_LIQUIDITY` (1000 base units of shares) is locked forever.** The first provider to an
  empty pool sets the reserve ratio and receives `sqrt(pt * sr) - MINIMUM_LIQUIDITY` shares, so the
  opening amounts have to be worth more than that.
- **Adds are proportional.** After the first, the contract takes only the PT and SR in the pool's
  ratio that the shares you ask for need, and leaves any excess with you. An over-sized leg is not
  donated, but it does mean the amounts that move can be less than `ptIn` and `srIn`. Pass
  `minShares` to bound the shares you get; a positive bound needs the latest market contract and the
  SDK refuses it on an older deployment with a `SpieldConfigurationError`.

Removing liquidity pays out PT and SR. Unwrap the SR with `sr.redeem` to get USDC.

### USTRY clients

USTRY series have two clients, `UstrySeriesClient` (deposits, splits, redemptions, yield, NAV status)
and `UstryMarketClient` (the PT/USTRY pool). PT and YT amounts are USD face, deposits and payouts are
USTRY. Pass `ustryErrorResolver(config)` so a revert reads in plain English.

```ts
import { TESTNET_SERIES, testnet, type UstrySeriesConfig } from '@spield/sdk';
import {
  DEFAULT_SIMULATION_SOURCE, SorobanClient, UstryMarketClient, UstrySeriesClient, ustryErrorResolver,
} from '@spield/sdk/advanced';

const config = TESTNET_SERIES.find((s): s is UstrySeriesConfig => s.id === 'testnet-ustry-2')!;
const soroban = new SorobanClient({
  network: testnet(),
  resolveError: ustryErrorResolver(config),
  signer,
  simulationSource: DEFAULT_SIMULATION_SOURCE,
});
const ustrySeries = new UstrySeriesClient(config, soroban, signer);
const ustryMarket = new UstryMarketClient(config, soroban, signer);   // throws if the series has no market

const status = await ustrySeries.getStatus();   // { state, fresh, entryOpen, finalizable, synced, ... }
if (status.entryOpen) await ustrySeries.depositSplit({ amount: '10' });   // USTRY in, PT + YT out

if (!status.synced) await ustrySeries.sync();   // before finalize: the grace-period path never reads the feed
await ustrySeries.finalize();                   // after maturity, when status.finalizable
await ustrySeries.redeem({ face: '10' });
await ustrySeries.claimYield();
```

`getClaimableYield(owner)` is the stored-state basis (what a raw `claimYield()` pays);
`getClaimableYieldAfterSync(owner)` is the basis after a sync, which the high-level `claimYield()` pays.

`transferClaim({ kind, to, amount })` moves receipts, PT or YT through the token contract. It refuses
a recipient that is one of the series' own contracts (series, market, oracle, receipt, PT, YT, USTRY
asset), since tokens sent there cannot be recovered, and for `kind: 'yt'` it runs `sync()` first when
the series is behind its feed, so the sender does not hand over published but unfolded yield.

`depositSplit` and `split` need a fresh NAV, which is what `entryOpen` reports. `redeem`,
`claimYield` and `withdrawReceipts` never read the feed. There is no automatic trustline: USTRY is a
classic asset, so call `ensureTrustlines()` on the series handle first. Admin, governance and oracle
methods are deliberately absent from these clients.

### Protocol health

Solvency and health for a Blend series, in one call:

```ts
import { SrProtocolClient } from '@spield/sdk/advanced';

const protocol = new SrProtocolClient(sr, strategy, engine, market, vault);
const health = await protocol.getHealth();

health.sr.exchangeRateNumber;       // SR exchange rate (the high-water mark)
health.sr.paused;
health.yieldEngine.solvent;         // held SR covers what is owed
health.yieldEngine.held.formatted;
health.yieldEngine.needed.formatted;
health.market.impliedApyPct;
health.vault.couponCapacity.formatted;
health.vault.openReceipts;

await protocol.getSolvency();       // just the engine's held, needed, surplus and solvent
```

The exchange rate is a high-water mark. To compare it with what the Blend position would actually
redeem, read `sr.getRateSnapshot()`, which returns `{ highWater, realizable, lossRecognized }`, or
`null` on a contract that predates it. `lossRecognized` is the condition behind contract error 109
(SR refuses new exposure). `vault.getLossFactor()` below `1e12` is the one behind 108 (the vault
refuses new deposits).

Keep-alives (`sr.bumpHolder`, `engine.bumpHolder`, `market.bumpLp`) extend the storage TTL of
holder entries and move no funds.
