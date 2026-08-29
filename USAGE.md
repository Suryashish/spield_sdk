# Using the Spield SDK

## Create a client

```ts
import { FreighterSigner, SpieldClient, testnet } from '@spield/sdk';

// Omit the signer for read-only use.
const client = new SpieldClient({
  network: testnet(),
  signer: new FreighterSigner(),
});

// Protocol namespaces live directly on the client: client.sr, client.yield, client.market, ...
```

`testnet()` contains the verified SR deployment from the 2026-08-27 redeploy, and is the default
when no `network` is given. The SDK ships Testnet only — use `customNetwork()` to point it at any
other deployment.

## Amounts

Strings and numbers are human token amounts. A `bigint` is already in base units.

```ts
import { fromBaseUnits, toBaseUnits } from '@spield/sdk';

toBaseUnits('10.25');       // 102500000n
fromBaseUnits(102500000n);  // "10.25"

const quote = await client.vault.quoteFixedRate({ amount: '100' });
console.log(quote.payout.formatted, quote.payout.raw);
```

All protocol tokens use seven decimals. Prices, APYs, and exchange-rate indexes use 12-decimal
fixed point and are returned as exact `bigint` values plus display-friendly fields where useful.

## PT trustline

Only PT requires a trustline. The yield engine itself is the YT token, so creating a YT trustline
is incorrect.

```ts
const status = await client.tokens.getPtTrustline({ owner: walletAddress });
if (!status.ready) await client.tokens.ensurePtTrustline();
```

Set this up before any flow that delivers PT: buying PT, minting PT+YT, or removing liquidity.

## SR: wrap and unwrap

SR represents shares in the Blend-backed strategy. Its USDC value is `shares × exchangeRate / 1e12`.

```ts
const preview = await client.sr.previewDeposit({ amount: '50' });
await client.sr.deposit({ amount: '50', minSharesOut: preview.raw * 99n / 100n });

const state = await client.sr.getState();
const balance = await client.sr.getBalance({ owner: walletAddress });
const value = client.sr.srToUnderlying(balance.raw, state.exchangeRate);

await client.sr.redeem({ shares: balance.raw, minUnderlyingOut: 0n });
```

During a Blend liquidity crunch, query `getState().maxRedeemable` and use `redeemPartial()` so the
available portion can exit while the rest remains held.

`getState()` also reports `depositCap`, `depositHeadroom`, and `depositCapReached`. A reached cap
blocks new deposits only; it does not block `redeem()` or `redeemPartial()`. The live Testnet cap is
currently 100 USDC and is below its existing TVL, so `depositCapReached` is expected to be `true`.

## PT and YT engine

```ts
await client.tokens.ensurePtTrustline();
await client.yield.mintPy({ srIn: '50' });

const interest = await client.yield.getClaimableInterest({ owner: walletAddress });
await client.yield.claimYield();

await client.yield.transferYt({ to: receiver, amount: '5' });
await client.yield.redeemPy({ amount: '10' });
```

Before expiry, `redeemPy()` burns both PT and YT. After expiry, it burns PT only and redeems
principal at face value.

## Buy and sell PT with USDC

The router wraps/unwraps SR inside supported routes and applies a 1% output floor by default.

```ts
await client.tokens.ensurePtTrustline();

const buyQuote = await client.router.quoteBuyPt({ usdcIn: '100' });
await client.router.buyPt({ usdcIn: '100', slippageBps: 100 });

const sellQuote = await client.router.quoteSellPt({ ptIn: '25' });
await client.router.sellPt({ ptIn: '25', slippageBps: 100 });
```

Pass an explicit `minPtOut` or `minUsdcOut` to replace the quote-derived floor. Zero is valid when
the caller intentionally disables the floor.

## Buy and sell YT with USDC

Use the high-level two-step methods. Against the deployed Blend pool, the combined router YT paths
exceed Soroban's transaction resource budget even though each leg succeeds separately.

```ts
await client.buyYtFromUsdc({
  ytOut: '100',
  onProgress: (step, index, total) => console.log(step, `${index}/${total}`),
});

await client.sellYtToUsdc({
  ytIn: '50',
  onProgress: (step, index, total) => console.log(step, `${index}/${total}`),
});
```

`buyYtFromUsdc()` checks the wallet's SR balance, wraps only the shortfall, pads `max_sr_in` by 3%
to keep authorization stable across index drift, and then buys exact YT output. Excess SR is
refunded by the market. `sellYtToUsdc()` sells YT, reads the actual SR received, and unwraps it.

For wallets that already hold SR, use direct market routes:

```ts
const quote = await client.market.quoteBuyYt({ ytOut: '100' });
await client.market.buyYt({ ytOut: '100' });
await client.market.sellYt({ ytIn: '25', minSrOut: 0n });
```

## Fixed-rate vault

```ts
const quote = await client.vault.quoteFixedRate({ amount: '100' });
const deposit = await client.vault.deposit({ amount: '100' });

const stats = await client.vault.getStats();
const receipts = await client.vault.getOwnerReceipts({ owner: walletAddress });
const remaining = receipts[0]
  ? await client.vault.getRedeemRemaining({ receiptId: receipts[0].receiptId })
  : null;

if (receipts[0]?.open && Date.now() >= receipts[0].maturityDate.getTime()) {
  await client.vault.redeemReceipt({ receiptId: receipts[0].receiptId });
}

await client.vault.harvest();
```

The vault quote and receipt payout are USDC-denominated. On the latest contract ABI, redemption is
resumable: a liquidity-constrained call banks progress in `receipt.collected`, while
`getRedeemRemaining()` reports what is still owed. The SDK derives the same value from old receipts
when connected to the currently deployed pre-upgrade Testnet vault.

## Market, portfolio, and health

```ts
const stats = await client.market.getStats();
const lp = await client.market.getLpPosition({ owner: walletAddress });

await client.market.addLiquidity({ ptIn: '10', srIn: '10', minShares: '9.9' });
await client.market.removeLiquidity({ shares: lp.shares.raw, minPtOut: 0n, minSrOut: 0n });

const portfolio = await client.portfolio.getPortfolio({ owner: walletAddress });
const health = await client.protocol.getHealth();
const solvency = await client.protocol.getSolvency();
```

Raw market routes use SR, not USDC. Quote methods return `available: false` when the on-chain quote
is zero; this means the pool cannot fill the requested size.

`minShares` is supported by the latest market ABI. The SDK detects the currently deployed older
market and uses its three-argument liquidity call when `minShares` is zero. A positive bound on an
old deployment fails before wallet signing with `SpieldConfigurationError`.

## Contract ABI compatibility

The SDK includes the latest source-contract additions: SR/YT/LP/receipt keep-alives, caller-bounded
LP minting, Blend liquidity state, resumable vault receipt fields, remaining redemption reads, and
vault surplus reads. As verified on 2026-08-27, the public Testnet SR/market/vault addresses still
carry the preceding ABI. Read mappings and default liquidity adds remain backward-compatible; new
write entry points become usable when those contracts are upgraded on chain.

## Custom deployments

Supply the full contract set:

```ts
const network = customNetwork({
  key: 'custom',
  networkName: 'TESTNET',
  networkPassphrase: 'Test SDF Network ; September 2015',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  explorerUrl: 'https://stellar.expert/explorer/testnet',
  decimals: 7,
  contracts: {
    sr: '...', strategy: '...', yieldEngine: '...', market: '...',
    vault: '...', router: '...', pt: '...', usdc: '...',
  },
  assets: { pt: { code: '...', issuer: '...' } },
});
```

## Errors

The SDK exports `SpieldValidationError`, `SpieldSignerError`, `SpieldContractError`,
`SpieldRpcError`, and `SpieldConfigurationError`. Write calls simulate before signing, submit only
after wallet approval, and return `{ hash, status: 'success', explorerUrl }` after confirmation.
The SDK polls Testnet RPC for up to two minutes by default because an accepted transaction can be
indexed after ledger close. Override `confirmationTimeoutMs` and `confirmationPollIntervalMs` in
`SpieldClient` options when your application needs different confirmation behavior.
