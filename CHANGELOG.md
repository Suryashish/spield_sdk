# Changelog

## 0.6.3

Blend USDC Series 4 ships inside the SDK, the examples ship in the package, and the README shows
trading with SR. No API change.

### Added

- **`MAINNET_SERIES`** gains `mainnet-blend-4` (Blend USDC, 60 days, launched 2026-11-30, matures
  2027-01-29, PT `SPLDPT4`, deposits capped at 50 USDC). It was already reaching 0.6.1 and 0.6.2
  clients through the signed hosted list at `https://www.spield.live/sdk/mainnet-series.json`; a
  0.6.3 client has it without the network fetch.
- **`registry/mainnet-series.json`** carries Series 4, matching the signed hosted list. A unit test
  now checks that `MAINNET_SERIES` and this file agree entry for entry.
- **`examples/`** is included in the npm package (six small TypeScript examples). The
  `sdk-test-app` browser playground stays on GitHub only.

### Docs

- README and USAGE list Series 4, and the live mainnet examples use it (Series 3 matures on
  2026-12-27).
- README: a "Trade with SR" section shows buying and selling PT and YT with SR through
  `@spield/sdk/advanced`.

## 0.6.2

The three live mainnet series launched on 2026-11-27 now ship inside the SDK. No API change.

### Added

- **`MAINNET_SERIES`** gains `mainnet-ustry-2` (USTRY, 60 days, matures 2027-01-26),
  `mainnet-ustry-1` (USTRY, 30 days, 2026-12-27) and `mainnet-blend-3` (Blend USDC, 30 days,
  2026-12-27, PT `SPLDPT3`). They were already reaching 0.6.1 clients through the signed hosted list
  at `https://www.spield.live/sdk/mainnet-series.json`; a 0.6.2 client has them without the network
  fetch.
- **Mainnet e2e suite** checks the live series as live (trading open, a quoted rate, a seeded pool,
  a fresh RedStone NAV for USTRY) and the matured ones as matured, choosing by expiry, so it keeps
  passing as each series matures. It also wires every USTRY series to its market and claim tokens.

### Docs

- README and USAGE list every mainnet series with its term, show trading on a live series, and name
  mainnet USTRY (`USTRY:GCRYUGD5…`) and the `SPLDPT3` code.

## 0.6.1

USTRY fixes from the 2026-11-22 review. No API removed; one optional field and one advanced read added.

### Fixed

- **`series.redeem()` on a USTRY series syncs before a grace-path finalize** when the series is behind
  its NAV feed and folding would move the factor (`syncMovesFactor`, new in `/advanced`). A series that
  is behind only by its last observation needs no extra signature; the same rule now decides the sync
  before `claimYield()` and before a YT `transferClaim`. Finalizing after the grace period freezes the stored
  state without reading the feed, so an unsynced finalize dropped yield published before maturity (PT
  was overpaid, YT underpaid). From an hour before `expiry + grace` the step list is `sync`,
  `finalize`, `redeem` (three signatures) in that case; `preview('redeem')`, `onProgress` and
  `redeemMatured` report it. Earlier, finalize folds the feed itself, so no extra signature is asked.
- **`UstrySeriesClient.transferClaim` refuses a contract recipient.** A recipient equal to the series,
  market, oracle, receipt, PT, YT or USTRY asset contract throws `SpieldValidationError`
  (`reason: 'invalid_input'`): claims sent there cannot be recovered. For `kind: 'yt'` it now runs
  `sync()` first when the series is behind, so the sender no longer hands the receiver published but
  unfolded yield. No high-level verb transfers claims, so nothing else needed the change.
- **Error text.** The series errors for "cannot finalize yet" and "not finalized" no longer say the
  series finalizes by itself: anyone can finalize it once the grace period ends, and `series.redeem()`
  does it for you. The same fix in the `redeem()` refusal and the `getInfo()` warning.
- **README quick start** bounds the XLM to USTRY swap: `destMin` is the strict-send path quote minus 1%
  instead of `0.0000001`.

### Added

- **`SeriesPosition.claimableYieldAfterSync`** (USTRY only, optional): the yield `claimYield()` pays,
  because it syncs first. `claimableYield` keeps its meaning (the stored state, with no sync).
  `estimatedValue`, `redeemable` and `getPortfolio().totals` stay on the stored basis. Blend positions
  do not have the field.
- **`UstrySeriesClient.getClaimableYieldAfterSync(owner)`** in `/advanced`.
- **USTRY series with two caps** (contract `spield-ustry-series-0.4.0`). `config().cap` now limits
  plain `deposit` by receipts alone, and the new `split_cap` view limits `split`, `deposit_split` and
  every YT buy by backing (both refuse with error #15). `UstrySeriesChainConfig.splitCap` is the new
  field: a `TokenAmount`, or `null` for an older series with no `split_cap` view, which keeps one cap
  over `receipts + backing`. `getConfig()` reads it alongside `config` and treats only a
  missing-function failure as `null`; any other error still throws. `getInfo()` reports the cap that
  gates buying YT (the split cap, or the single cap on an older series) as `depositCap` and
  `depositHeadroom`, so a full receipt cap no longer shows YT buys as closed. The cap warning says
  "split cap" when there is one, and error #15 now names both caps. `cap`'s doc comment is corrected.

### Docs

- `fixedApyPct` and `payoutAtMaturity` (types, USAGE, README) say the dollar rate holds only while NAV
  is not below its high-water mark at maturity, since PT pays a USTRY amount.

## 0.6.0

Stellar mainnet. The same API, on the public network. Nothing breaks for Testnet users.

### Added

- **`mainnet()`**, a network preset for the public network (passphrase, Horizon, explorer, and the
  free community RPC `https://mainnet.sorobanrpc.com` by default). `mainnet({ rpcUrl, horizonUrl })`
  and `testnet({ rpcUrl, horizonUrl })` swap in your own endpoints and keep the network's series.
- **`MAINNET_SERIES`**: `mainnet-blend-2` (matured 2026-10-26) and `mainnet-blend-1` (matured
  2026-09-30), both Blend USDC on Circle USDC. They serve exits: redeem, claim, vault receipts,
  `redeemMatured` and `getPortfolio`; LP withdrawal through `SrMarketClient` in `/advanced`.
  Checked against chain: every contract's wiring, the PT and USDC asset names, and the expiry on all
  four contracts match the config, and both configs match the deploy state files byte for byte.
- **A mainnet hosted series list** at `https://www.spield.live/sdk/mainnet-series.json`, signed by
  its own two pinned keys (`MAINNET_REGISTRY_KEYS`, separate from Testnet's), loaded by default on a
  mainnet client. A new mainnet series reaches apps without an SDK release.
  `scripts/series-registry.mjs` takes `--network mainnet` for `init`, `add`, `sign` and `verify`.
- **Automatic inclusion fee.** Writes offer the 90th percentile of the network's recent Soroban
  inclusion fees (at least 100 stroops, at most `maxInclusionFee`, default 0.1 XLM) instead of a
  fixed 100, which mainnet's 200-stroop floor would have left waiting until expiry. Client options
  `inclusionFee: 'auto' | number` and `maxInclusionFee`. Trustline transactions follow Horizon's
  recent fees. A transaction refused as underpriced now says so.
- **RPC rate-limit handling.** At most `rpcConcurrency` requests (default 4) in flight per RPC URL,
  shared by every client in the process, and a request refused with HTTP 429 or 503 is retried up to
  three times after a pause, honouring `Retry-After`. The free mainnet RPC refused most of a
  portfolio read without this.
- **Wallets take the client's network**: `pickWallet({ network })`, `connectWallet(id, { network })`,
  `restoreWallet({ network })`. Mainnet is recognised under each wallet's name for it (`PUBLIC`,
  `MAINNET`, `public`).
- `pnpm run test:e2e:mainnet`: a read-only mainnet suite (wiring, state, real holders' redeem, claim
  and LP withdrawal simulated, and the full build of a mainnet transaction up to a signer that
  refuses). Nothing is signed or sent. `SPIELD_MAINNET_RPC_URL` points it at your own RPC.
- `/advanced`: `MAINNET_REGISTRY_URL`, `MAINNET_REGISTRY_KEYS`, `defaultRegistryFor`,
  `builtInSeries`, `MIN_INCLUSION_FEE`, `DEFAULT_MAX_INCLUSION_FEE`, `DEFAULT_RPC_CONCURRENCY`.
- `create-e2e-manifest.mjs` takes `SPIELD_E2E_NETWORK=testnet|mainnet`.

### Changed

- **A client refuses another network's series.** A mainnet client given a Testnet series (by id or
  by contract address) throws `SpieldConfigurationError` with `reason: 'wrong_network'`, and the
  reverse; a hosted-list entry from the other network is skipped. A `testnet`/`mainnet` network
  whose passphrase was edited to the other network's throws.
- **A custom network starts with no series.** It used to get the Testnet list, whose contracts do not
  exist on any other network. Pass `series` for your own deployment.
- Unfunded-account messages mention Friendbot only on Testnet.


## 0.5.0

A curated API. Pick a series, then use the same verbs on every one. This is a breaking release for
anyone using the 0.4 client namespaces.

### Breaking changes

- **A series registry replaces the single Testnet config.** The 0.4 client was hard-wired to one
  deployment, and that deployment expired on 2026-09-29. `TESTNET_SERIES` now lists every known
  Testnet series, `client.listSeries()` returns them (newest maturity first, no network call), and
  `client.series(id)` returns a handle. `series()` with no id follows `defaultSeries`, else the
  newest live Blend series. Matured series stay in the registry so holders can still redeem.
- **The per-contract namespaces moved to `@spield/sdk/advanced`.** `client.sr`, `client.strategy`,
  `client.yield`, `client.market`, `client.vault`, `client.router`, `client.tokens`,
  `client.portfolio` and `client.protocol` are gone, along with the contract client classes and their
  types at the package root. Build them yourself with `blendDeployment(network, seriesConfig)` and a
  `SorobanClient`; see the Advanced section of USAGE.md. `tokenAmount`, `assertNonNegativeAmount`,
  `STELLAR_NETWORK_PASSPHRASES` and `PtTrustlineStatus` moved there too, as did `SCALAR_12`,
  `fromScalar12`, `YT_MAX_IN_PAD_BPS` and `DEFAULT_ROUTER_SLIPPAGE_BPS`. The types `CallOptions` and
  `TokenSymbol` are no longer exported.
- **`testnet()` is network-only.** It returns RPC, Horizon, passphrase and explorer details and no
  contract addresses. `customNetwork()` takes the same fields, without `contracts`, `assets` or
  `decimals`. A deployment is now a `SeriesConfig`, registered with `defineSeries()`.
- **`SpieldNetworkConfig` is advanced-only, as `BlendDeployment`.** It is the network plus one Blend
  series' contracts, which is what the low-level Blend clients take. `SpieldNetwork` is the new
  network type at the root.
- **`client.portfolio` and `sr-portfolio` are removed.** `client.getPortfolio({ owner?, series? })`
  reads every series, live and matured, and returns the non-empty positions with totals per asset
  (USDC and USTRY are never added together). A series that fails to read is reported in `errors`
  instead of failing the call.
- **`tokens.ensurePtTrustline` is replaced by automatic trustlines.** Writes that deliver PT or USTRY
  add the trustline as a first step when it is missing (one extra signature, reported through
  `onProgress` and listed in `steps`). Call `series.ensureTrustlines()` to do it up front.
- **`buyYtFromUsdc`, `sellYtToUsdc` and `quoteBuyYtFromUsdc` are now `series.buyYt`, `series.sellYt`
  and `series.quoteBuyYt`**, with the same two-signature behavior on Blend. `TwoStepTransactionResult`
  is replaced by `ActionResult`.

### Added

- **A machine-readable `reason` on every error** (`insufficient_balance`, `no_liquidity`, `slippage`,
  `series_matured`, `nav_stale`, `wallet_rejected`, `wrong_network`, `timing_race` and more; the full
  list is in the README), so an app can choose what to show without reading the message. Contract
  reverts are classified by the contract that raised them, and `SpieldContractError` carries
  `contractCode` and `contract`. `retryable` says when running the same action again may succeed
  (never for `unconfirmed`, a submission whose outcome is unknown, or `submit_failed`, which the
  network refused), and `SpieldPartialActionError.failedReason` gives the failed step's reason. A
  user declining in the wallet (`wallet_rejected`) is told apart from a wallet failure (`wallet_error`).
- **Actions stay on the account they started with.** Every check an action makes is for one account,
  so all its signatures are pinned to it: a mid-action switch inside the wallet fails with
  `wrong_account` instead of a later step running for the other account.
- **`series.preview(action, input)`**: a dry run of any action (every check plus the simulation of
  its first transaction, stopping before a signature) that returns `{ ok, steps, signatures,
  simulated, reason?, message? }`. Pass `{ owner }` to preview for any address without a signer.
- **`client.getAllInfo(filter?)`**: every series' info in one parallel call, with failures in `errors`.
- **`client.redeemMatured()`**: settles everything matured for a wallet (redeem PT, claim yield,
  redeem vault receipts), one transaction at a time, reporting each attempt with its reason. It stops
  early (`stoppedBy`) when the wallet itself is the problem, instead of asking again for every item.
- **A USTRY lifecycle test** (`test/e2e/testnet/ustry-lifecycle.test.ts`) that drives a short-lived
  Testnet fixture series through every trade, receipts, yield, a pause, a full cap, a missing market,
  maturity, finalization and settlement.
- **Connected wallets follow account switches** (Freighter): `wallet.address` and `getAddress()`
  return the account selected in the wallet now, and `onChange` fires once per change. An action
  already running stays pinned to the account it started with, so a mid-action switch fails with
  `wrong_account` instead of running a later step for the other account.
- **`@spield/sdk/wallets`: let users pick their own wallet.** `pickWallet()` shows a small picker
  dialog; `connectWallet(id)`, `restoreWallet()` and `listWallets()` are the headless parts. Supports
  Freighter, xBull, LOBSTR, Albedo, Rabet and Hana (ported from the Spield dApp's wallet layer). The
  result is a signer for `new SpieldClient({ signer })`. A wallet on the wrong network is refused at
  connect and at each signature, with a message saying which network to switch to. The wallet
  packages (`@stellar/freighter-api`, `@lobstrco/signer-extension-api`, `@albedo-link/intent`) are
  dependencies loaded lazily by this entry only; the root import never loads them.
- **New series without an SDK upgrade.** The client loads Spield's signed, hosted series list
  (`https://www.spield.live/sdk/testnet-series.json`) when it is created, and
  `await client.loadSeries()` reports what it added. The list is verified against ed25519 keys
  pinned in the SDK (a current key and a backup), can only add series (an id is never changed once
  a client has it, and an older list than one already loaded is refused), and falls back to the
  built-in list on any failure or after a 5 s timeout. A failed load is retried after 30 s. New
  option `registry` (`false` to turn it off, or `{ url, publicKey, timeoutMs, fetch }`); off by
  default for a custom `series` list or network. Creating a Testnet client now makes this one
  network request. `getPortfolio()` waits for the list so new series are scanned. The checks are exported
  from `@spield/sdk/advanced` (`verifySeriesRegistry`, `validateSeriesConfig`), and
  `scripts/series-registry.mjs` adds a series and signs the hosted file.
- `SpieldPartialActionError` (`code: 'partial_action'`): a multi-step action that fails after an
  earlier step confirmed throws it, with `failedStep`, `completedSteps` and the original `cause`.

- **USTRY series.** Tokenized Treasuries (Etherfuse USTRY) priced by a SEP-40 NAV feed, behind the
  same verbs as Blend. `ustrySeries.getNav()` reports the feed's price, age and freshness. Actions
  that mint new PT and YT pause while the feed is stale; exits (selling, redeeming, claiming) never
  read it. A matured series is finalized by the first `redeem()` as an extra step. The low-level
  `UstrySeriesClient` and `UstryMarketClient` are in `@spield/sdk/advanced`.
- **One set of verbs per series:** `getInfo`, `getPosition`, `quoteBuyPt` / `buyPt`,
  `quoteSellPt` / `sellPt`, `quoteBuyYt` / `buyYt`, `quoteSellYt` / `sellYt`, `redeem`, `claimYield`
  and `ensureTrustlines`, plus `fixedRate.quote`, `fixedRate.deposit` and `fixedRate.redeem` on Blend
  series.
- **`getInfo()` reports `actions` and `warnings`.** `actions` says which verbs work right now (series
  matured, pool empty, deposit cap reached, NAV stale, vault out of capacity, venue loss) and
  `warnings` gives the plain-English reason, so a UI can gate its buttons without guessing.
- **`getPortfolio()` across series.**
- **`KeypairSigner`** for scripts, bots and backends, beside `FreighterSigner` and `ManualSigner`.
- **`defineSeries()` and `customNetwork()`** to serve your own deployment or another RPC.
  `scripts/create-e2e-manifest.mjs <deploy.state> <out.json> <id> <name>` writes a ready-made series
  config from a deploy state file.
- **`ActionResult`.** Every write resolves to `{ hash, explorerUrl, status: 'success', steps }`,
  where `steps` lists each confirmed transaction of a multi-step action and `hash` is the last one.
- **`onProgress(step, index, total)`** on every write, called before each signature of a multi-step
  action. If a later step fails, the error names the hashes of the steps that already confirmed.
- **Read retry.** A read that fails in transit is retried twice (250 ms, then 750 ms). A contract
  error is a real answer and is never retried.
- **Contract errors 108 and 109** are translated: 108 is a recognized venue loss in the fixed-rate
  vault (new deposits closed, receipts redeem under a haircut), 109 is the Blend position being below
  SR's high-water rate (new exposure refused, exits still work). Errors from contracts without a
  known enum fall back to the contract's own message.
- Advanced: `StandardizedReturnClient.getRateSnapshot()` and `depositChecked()`,
  `YieldEngineClient.getPyIndexCurrent()`, `SrVaultClient.getLossFactor()`, `SrState.totalPrincipal`,
  `SrVaultStats.totalResidue`, `SrVaultReceipt.paid`, and the `MINIMUM_LIQUIDITY` constant.

### Fixed

- **Wallet errors showed as "[object Object]".** Wallets reject in different shapes (Rabet
  `{ error }`, Albedo `{ error: { message } }`, xBull `{ error: { code, message } }`); every wallet
  error, and `signWith`, now reads the actual reason.
- **Rabet** reports errors as `{ error: 'user-rejected' | 'invalid-xdr' | ... }`; these now read as
  plain sentences, and Rabet builds that report their network are checked like Freighter.
- **xBull was sent the network name instead of its passphrase.** It now uses xBull's current API
  (`getAddress`, `signTransaction`, `getNetwork`), with the legacy calls as a fallback.
- **A trade right after another could fail on chain** ("outside of the footprint"): simulated in
  the same ledger as the account's previous transaction, the YT contract's per-holder write was
  declared read-only. Writes now wait for the next ledger after the account's own last transaction
  (usually under 5 s, capped at 15 s).
- **Robustness at the edges** (from a live edge-case run):
  - An invalid owner address (`getPosition({ owner: 'garbage' })`) is a `SpieldValidationError` raised
    before any request; it used to leave rejected promises behind that could crash a Node process. A
    secret key passed as an address is never echoed back.
  - Every RPC call has a deadline (`rpcTimeoutMs`, default 30 s), so an RPC that never answers fails
    with `SpieldRpcError` instead of hanging. A junk response is an RPC error, not a `TypeError`.
  - `getInfo()` throws `SpieldRpcError` when the RPC is down, instead of an empty series that looks
    healthy.
  - A signer whose `getAddress()` throws, returns nothing, or that returns something other than a
    signed transaction gives a `SpieldSignerError`, not a raw `TypeError`.
  - RPC errors that are plain objects read as their message, not "[object Object]".
  - `minPtOut: 0` and 100% slippage (no floor) are accepted on Blend `buyPt`; explicit floors above the
    quote are refused with the quote on Blend `sellPt` and USTRY `buyPt`, like the other trades.
  - Amount errors say why and what is accepted. `connectWallet` in Node says a browser is needed.
    `customNetwork` rejects a malformed URL where it is defined.
- **Selling more PT or YT than the wallet holds** now fails up front with "The wallet holds 0 YT, less
  than the 1 YT to sell." instead of a misleading error after the first step of a Blend YT sale.
- **Setup mistakes fail where they are made.** `new KeypairSigner(undefined)` (an unset environment
  variable) throws at once instead of a `TypeError` later, and `defineSeries` validates the entry,
  so a placeholder or mistyped address fails immediately instead of at the first call.
- **`JSON.stringify` works on results.** `TokenAmount` serializes `raw` as a string instead of
  throwing on the bigint.
- **USTRY `depositCap` is `null` when uncapped**, as documented and as on Blend series.
- **On-chain failures said only "Transaction failed on-chain: \<hash\>".** They now explain the cause
  from the transaction's diagnostic events, as a `SpieldContractError`.
- **Contract-failure decoding did nothing in browsers** (it used Node's `Buffer`), and the generic
  parser named the host's "escalating error to VM trap" boilerplate instead of the root cause.
- **More checks before the first signature.** Blend `buyPt` checks the quote, `minPtOut` and the
  series' state, and `buyYt` the series' state, before the trustline or wrap step; USTRY sells check
  the quote even with an explicit `minAmountOut`; a USTRY claim that finds nothing after syncing
  ends cleanly instead of reverting; a USTRY balance read that fails is no longer shown as zero.
- **The wallet picker** can be closed while a wallet popup is open, opens once even if called twice,
  keeps focus inside the dialog, and gives extensions that inject late half a second to appear.

- **Token errors arrived as a bare "contract error #13".** RPC puts only `HostError: Error(Contract,
  #13)` in a simulation's `error`; the contract that failed and its own words are in the separate
  `events` array, which the SDK ignored. The events are now read, so a token failure says what it is
  (for example "The wallet needs a USDC trustline (and a USDC balance) for this transaction") instead
  of a code that collides with Spield's own error numbers.
- **A Blend buy with no USDC added the PT trustline first, then failed.** `buyPt`, `buyYt` and
  `fixedRate.deposit` now check the wallet's balance of the series' USDC before any signature and say
  which issuer's USDC the series takes (USDC from another issuer, such as Circle's Testnet USDC, does
  not count). USTRY series already did this.

- Error classes are shared by `@spield/sdk` and `@spield/sdk/advanced` (one bundled chunk, and
  `/advanced` re-exports them), so `instanceof` works on errors from either entry point.
- A Blend `buyYt` leaves its unused slippage pad in the wallet as SR. `getPosition` now counts loose
  SR in `estimatedValue`, `redeemable` and `isEmpty`, and `redeem()` with no amount unwraps it to
  USDC as an extra `unwrap` step.
- A transaction the RPC answers with `TRY_AGAIN_LATER` fails at once with a `SpieldRpcError` (it was
  polled for two minutes and then reported as "may still settle"). The time bound is 5 minutes, so a
  slow wallet approval no longer expires the transaction.
- Trustline checks no longer read a Horizon outage as "every trustline is missing", and an unfunded
  wallet gets a `SpieldRpcError` that says so instead of a raw Horizon "Not Found".
- `FreighterSigner` reports Freighter's own rejection reason (`{ error }`) instead of a generic message.
- USTRY: "the pool cannot fill this size" and "YT entry is closed" are `SpieldValidationError`, as on
  Blend, since nothing was sent. Unsplit receipts withdraw after maturity even before the series can be
  finalized.
- `package.json` declares `engines.node >= 22`, which `@stellar/stellar-sdk` 16 already required.

- Errors are classified by what went wrong. A dropped or rate-limited read is a `SpieldRpcError`
  (it was reported as an "SDK/protocol version mismatch" `SpieldContractError`); only an XDR parse
  failure keeps that message. An unfunded account, an unreachable RPC during simulation or
  submission, and a wallet that refuses to sign now raise `SpieldRpcError` / `SpieldSignerError`
  instead of raw errors. Contract reverts in reads are translated like writes.
- Series handles report `status` and `daysToMaturity` live; the Blend handle froze them at creation.
- `getPosition` scans past id 64 for vault receipts (it now stops only after five consecutive missing
  ids), and `client.series()` with no id
  falls back to the newest live series of any source once every Blend series has matured.

- **Vault receipt `remaining` under the October contract.** The newer vault pays each redemption leg
  to the owner immediately, so `payout - collected` no longer meant "still owed" and a partly
  redeemed receipt still showed its full payout as owed. `remaining` is now read from `redeem_remaining`, `paid` is derived
  from it, and `collected` covers only the legacy all-or-nothing path. Older contracts fall back to
  the receipt fields.
- **`getReceipt` no longer swallows RPC errors.** It returned `null` for any failure, so a network
  error looked like a missing receipt and `getOwnerReceipts` silently dropped receipts. It now
  returns `null` only when the contract says the receipt does not exist (#60) and throws everything
  else. `getOwnerReceipts` reads in batches of 16 instead of one at a time.
- **Negative deposit headroom is clamped to zero.** An older SR binary measures the cap against
  mark-to-market assets, so once yield pushed assets past the cap the headroom came back negative and
  the SDK reported a negative number. It now reports 0, and `depositCapReached` is true.
- **The default Testnet series had expired on 2026-09-29.** The 0.4.x defaults pointed at a matured
  series, so default quotes and trades were closed. The registry now carries the live series, and
  expired ones are marked `matured`.
- `SrMarketClient.getStats()` no longer fails on the oldest deployments that lack the treasury fee
  views.
- `SrRouterClient.buyPt` throws a `SpieldValidationError`, not a plain `Error`, when no PT quote is
  available for the size.

### Docs

- README, USAGE.md and the six examples are rewritten for the series API, and the browser test
  console has a series picker. The examples are read-only and typecheck with the root project.
- `examples/protocol-health` is now `examples/series-overview`.

## 0.4.0

Breaking. The SDK now targets only the SR-based (v2) contracts on Testnet.

- Remove the legacy v1 protocol: the `wrapper`, `vault`, `market`, `tokens`, `portfolio` and
  `protocol` clients, their config addresses, and the PT+YT dual-trustline path. YT is a contract
  token issued by the yield engine and never needed a trustline.
- Promote the protocol namespaces to the client itself: `client.sr`, `client.yield`, `client.market`
  and friends replace `client.current.*` / `client.v2.*`, which are gone along with `SpieldV2Client`.
- Flatten the network config: the former `v2.contracts` / `v2.assets` are now `contracts` / `assets`,
  so `SpieldV2NetworkConfig` and the `requireV2` guard are no longer needed.
- Remove `mainnetPreview()`. The SDK ships Testnet only; use `customNetwork()` for anything else.
- Map contract errors from `contracts/shared/src/errors.rs` instead of guessing from message text.
  A failed `sr.deposit` previously reported "The wallet needs PT and YT trustlines before receiving
  minted tokens", which was both v1-shaped and wrong for a USDC wrap; `Error(Contract, #N)` codes
  such as the deposit cap (#107), slippage floors (#105) and dust (#106) were not surfaced at all.
- Move `fromScalar12` to `./sr` alongside `SCALAR_12`; it is still exported from the package root.
- Cover the USDC → SR → PT + YT path in the integration suite, asserting the exact contract,
  method and argument layout of `sr.deposit` and `yield.mint_py`.
- Update the six examples and the browser test app to the flat client.

## Unreleased

- Point the v2 Testnet config at the 2026-08-27 SR redeploy. The SDK was still pinned to the
  superseded stack recorded in `deploy_sr_testnet.state.pre-redeploy-20260827`, whose deposit cap is
  full (zero headroom), so wraps and deposits could not succeed. SR, strategy, yield engine, market,
  vault, router and the PT SAC all move, and the PT trustline asset becomes `SPLDPT6`.
- Assert the SR deposit-cap invariant in the Testnet read smoke instead of pinning a live headroom
  value that changes with every deposit.
- Fix a packaging defect that made the tarball uninstallable under npm: `@spield/sdk` declared
  itself as a `link:` dependency on a machine-local path, so `npm install` failed with
  `EUNSUPPORTEDPROTOCOL`.
- Drop the unused `dotenv` runtime dependency, so consumers only pull in `@stellar/stellar-sdk`.
- Fill in the unset `allowBuilds` placeholder in `pnpm-workspace.yaml`; `pnpm install` exited 1 with
  `ERR_PNPM_IGNORED_BUILDS` on a fresh clone.
- Stop type-checking `examples/sdk-test-app` from the root `tsconfig.json`; its browser wallet
  dependencies are not part of the root install, so `pnpm run typecheck` exited 2. The demo is still
  type-checked by its own `pnpm --dir examples/sdk-test-app run build`.
- Drop the unfulfilled `MIT` license declaration and its `files` entry; the package ships no
  license for now.

## 0.3.1

- Track the Testnet SR deposit-cap rollout with `SrState.depositCapReached`, while preserving the
  existing typed cap and headroom amounts.
- Verify the live 100 USDC cap and zero headroom without treating the cap as a withdrawal pause.

## 0.3.0

- Integrate the 2026-08-27 contract-source changes: Blend strategy reads, holder/LP/receipt
  keep-alives, caller-controlled LP `minShares`, resumable vault redemption state, and vault surplus.
- Detect the deployed old market ABI for zero-bound liquidity adds and normalize old vault
  receipts/stats so the latest SDK continues to work before the Testnet contracts are upgraded.
- Track the latest router deployment from `deploy_sr_testnet.state`.

## 0.2.0

- Add the current SR-based protocol under `client.current` / `client.v2`.
- Ship the live 2026-08-25 Testnet SR, yield-engine, PT/SR market, vault, router, PT, and USDC addresses.
- Add live-safe YT buy/sell orchestration, SR partial exits, v2 health/portfolio reads, and PT-only trustline setup.
- Keep the original v1 top-level clients for backward compatibility.

## 0.1.0

- Initial SDK scaffold for Spield Testnet fixed-rate vault, wrapper, market, tokens, portfolio, and protocol APIs.
