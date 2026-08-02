# Using the Spield SDK

`@spield/sdk` is a TypeScript SDK for reading Spield Protocol data and submitting Stellar/Soroban transactions. It is Testnet-first, works in browser or server-side TypeScript applications, and does not depend on a particular frontend framework.

## Install

```bash
pnpm add @spield/sdk
```

Use `npm install @spield/sdk` or `yarn add @spield/sdk` if your project uses npm or Yarn.

## Create a client

For read-only calls, create a client without a wallet. The SDK uses Testnet by default, but passing `testnet()` makes the network selection explicit.

```ts
import { SpieldClient, testnet } from '@spield/sdk';

const client = new SpieldClient({
  network: testnet(),
});
```

For transactions, provide a signer when the client is created or per individual write call.

```ts
import { FreighterSigner, SpieldClient, testnet } from '@spield/sdk';

const client = new SpieldClient({
  network: testnet(),
  signer: new FreighterSigner(),
});
```

`FreighterSigner` reads the injected `globalThis.freighterApi` wallet API. Instantiate it only in code that runs in the browser after the wallet extension is available.

## Networks

The SDK exposes the deployed Testnet configuration and a Mainnet preview configuration.

```ts
import { SpieldClient, mainnetPreview, testnet } from '@spield/sdk';

const testnetClient = new SpieldClient({ network: testnet() });
const mainnetClient = new SpieldClient({ network: mainnetPreview() });
```

For another deployment, pass a complete network configuration to `customNetwork()`.

```ts
import { customNetwork, SpieldClient } from '@spield/sdk';

const client = new SpieldClient({
  network: customNetwork({
    key: 'custom',
    networkName: 'TESTNET',
    networkPassphrase: 'Test SDF Network ; September 2015',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    explorerUrl: 'https://stellar.expert/explorer/testnet',
    decimals: 7,
    contracts: {
      wrapper: '...', strategy: '...', vault: '...', market: '...',
      pt: '...', yt: '...', usdc: '...',
    },
    assets: {
      pt: { code: 'SPLDPT', issuer: '...' },
      yt: { code: 'SPLDYT', issuer: '...' },
    },
  }),
});
```

## Amounts

All public methods accept human-readable token values as strings or numbers. Prefer strings for values entered by a user or stored in application state.

```ts
const quote = await client.vault.quoteFixedRate({ amount: '125.50' });

console.log(quote.inputAmount.formatted); // "125.5"
console.log(quote.inputAmount.raw);       // 1255000000n on a 7-decimal network
```

Returned `TokenAmount` values have:

- `raw`: the exact base-unit `bigint`
- `formatted`: a display-ready decimal string
- `decimals`: the network token precision
- `symbol`: such as `USDC`, `PT`, or `YT`

For your own conversions, use `toBaseUnits()` and `fromBaseUnits()`.

```ts
import { fromBaseUnits, toBaseUnits } from '@spield/sdk';

const raw = toBaseUnits('10.25', 7); // 102500000n
const display = fromBaseUnits(raw, 7); // "10.25"
```

## Wallet and signing

Every write operation builds and simulates a Stellar transaction, asks the signer to sign it, submits it, and waits for confirmation. On success it returns:

```ts
{
  hash: 'transaction hash',
  status: 'success',
  explorerUrl: 'https://stellar.expert/...',
}
```

You can use a non-Freighter wallet by implementing `SpieldSigner` or using `ManualSigner`.

```ts
import { ManualSigner, SpieldClient, testnet } from '@spield/sdk';

const signer = new ManualSigner(walletAddress, async (xdr, options) => {
  const signedTxXdr = await myWallet.signTransaction(xdr, options);
  return { signedTxXdr };
});

const client = new SpieldClient({ network: testnet(), signer });
```

The signer needs two capabilities: return the connected public key and sign an XDR transaction for the supplied network passphrase and address. Never place a secret key in browser code.

## Prepare PT and YT trustlines

An account must trust the PT and YT Stellar assets before it can receive minted tokens. Check or create both trustlines before calling `wrapper.mint()`.

```ts
const status = await client.tokens.getTrustlines({ owner: walletAddress });

if (!status.ready) {
  const tx = await client.tokens.ensurePtYtTrustlines({ owner: walletAddress });
  console.log(tx?.explorerUrl);
}
```

`ensurePtYtTrustlines()` returns `null` when the account is already ready. The account must exist on Stellar and hold enough XLM for reserve requirements and transaction fees.

## Fixed-rate vault

The vault lets a user deposit USDC for a fixed payout at maturity. Quote before submitting a deposit, then store the returned transaction hash and refresh the user receipts.

```ts
const amount = '100';
const quote = await client.vault.quoteFixedRate({ amount });

console.log({
  input: quote.inputAmount.formatted,
  payout: quote.payout.formatted,
  coupon: quote.coupon.formatted,
  ratePct: quote.ratePct,
  maturity: quote.maturityDate,
});

const tx = await client.vault.deposit({ amount });
console.log(tx.explorerUrl);
```

Read vault state and receipts with:

```ts
const stats = await client.vault.getStats();
const receipt = await client.vault.getReceipt({ receiptId: 0 });
const receipts = await client.vault.getOwnerReceipts({ owner: walletAddress });

if (receipt && client.vault.canRedeemReceipt(receipt)) {
  await client.vault.redeemReceipt({ receiptId: receipt.receiptId });
}
```

`getOwnerReceipts()` scans receipt IDs because the current contract interface does not expose an owner-indexed list. Use `maxScan` when your application needs a larger scan range.

```ts
const receipts = await client.vault.getOwnerReceipts({
  owner: walletAddress,
  maxScan: 256,
});
```

## PT and YT positions

Mint a principal token (PT) and yield token (YT) position from USDC after preparing trustlines.

```ts
await client.tokens.ensurePtYtTrustlines();
const mintTx = await client.wrapper.mint({ amount: '100' });
```

Fetch positions, claim yield, or redeem after maturity:

```ts
const positions = await client.wrapper.getPositions({ owner: walletAddress });
const position = positions[0];

if (position) {
  await client.wrapper.claimYield({ positionId: position.positionId });

  if (position.redeemable) {
    await client.wrapper.redeemPt({
      positionId: position.positionId,
      amount: position.ptAmount.formatted,
    });
  }
}
```

Use `combineAndRedeem()` when the appropriate PT/YT combination is held for a position.

```ts
await client.wrapper.combineAndRedeem({
  positionId: 0,
  amount: '25',
});
```

Useful protocol reads are available through `client.protocol`:

```ts
const [solvency, paused, maturity, rate] = await Promise.all([
  client.protocol.getSolvency(),
  client.protocol.isPaused(),
  client.protocol.getMaturity(),
  client.protocol.getCurrentRate(),
]);
```

## PT market

Read market state and get a quote before setting a minimum output for a swap.

```ts
const stats = await client.market.getStats();
const quote = await client.market.quoteBuyPt({ usdcIn: '50' });

// Choose minPtOut in your application after applying its slippage policy.
const tx = await client.market.buyPt({
  usdcIn: '50',
  minPtOut: quote.output.formatted,
});
```

Sell PT with the corresponding quote method:

```ts
const quote = await client.market.quoteSellPt({ ptIn: '10' });
const tx = await client.market.sellPt({
  ptIn: '10',
  minUsdcOut: quote.output.formatted,
});
```

Market helpers also include:

```ts
const lp = await client.market.getLpPosition({ owner: walletAddress });
const ytPreview = await client.market.previewBuyYt({ usdcIn: '50' });
```

Using the exact quote as a minimum output gives no slippage tolerance and can cause a transaction to fail if the market changes before confirmation. In production, calculate an acceptable minimum output below the quote.

## Balances and portfolio

Fetch individual token balances or the aggregate portfolio view.

```ts
const balances = await client.tokens.getBalances({ owner: walletAddress });
const portfolio = await client.portfolio.getPortfolio({
  owner: walletAddress,
  maxPositionScan: 128,
  maxReceiptScan: 64,
});

console.log(portfolio.totals.principal.formatted);
console.log(portfolio.totals.claimableYield.formatted);
console.log(portfolio.totals.fixedPayout.formatted);
```

The portfolio call performs multiple network reads. On frequently updating screens, refresh it deliberately rather than on every render.

## Error handling

The SDK exports typed errors for expected categories:

```ts
import {
  SpieldContractError,
  SpieldRpcError,
  SpieldSdkError,
  SpieldSignerError,
  SpieldValidationError,
} from '@spield/sdk';

try {
  await client.vault.deposit({ amount: '100' });
} catch (error) {
  if (error instanceof SpieldValidationError) {
    // Invalid amount or missing required write input.
  } else if (error instanceof SpieldSignerError) {
    // Wallet unavailable, rejected signing, or no signer configured.
  } else if (error instanceof SpieldContractError) {
    // Simulation rejected the transaction, such as insufficient balance.
  } else if (error instanceof SpieldRpcError) {
    // Submission or confirmation failed.
  } else if (error instanceof SpieldSdkError) {
    console.error(error.code, error.message);
  }
}
```

## End-to-end browser flow

This is a typical user flow for minting a PT/YT position.

```ts
import { FreighterSigner, SpieldClient, testnet } from '@spield/sdk';

const signer = new FreighterSigner();
const client = new SpieldClient({ network: testnet(), signer });
const owner = await signer.getAddress();

const trustlines = await client.tokens.getTrustlines({ owner });
if (!trustlines.ready) {
  await client.tokens.ensurePtYtTrustlines({ owner });
}

const positionTx = await client.wrapper.mint({ amount: '100' });
const positions = await client.wrapper.getPositions({ owner });

console.log(positionTx.explorerUrl, positions);
```

Before displaying a write action, use the related quote or state read to ensure it still makes sense: check whether the protocol is paused, whether the account has the required balance, and whether a receipt or position has reached maturity.
