# @spield/sdk

TypeScript SDK for the Spield Protocol on Stellar Testnet. The SDK targets the SR-based contracts
recorded in `deploy_sr_testnet.state` (2026-08-27 redeploy).

```ts
import { FreighterSigner, SpieldClient, testnet } from '@spield/sdk';

const client = new SpieldClient({
  network: testnet(),
  signer: new FreighterSigner(),
});

const health = await client.protocol.getHealth();
const srQuote = await client.sr.previewDeposit({ amount: '100' });
const ptQuote = await client.router.quoteBuyPt({ usdcIn: '100' });

await client.tokens.ensurePtTrustline();
await client.router.buyPt({ usdcIn: '100' });
```

## The protocol model

USDC wraps into **SR**, a yield-bearing share token over a Blend strategy. SR splits into **PT**
(principal) and **YT** (yield). PT trades against SR on the market, and the fixed-rate vault sells a
guaranteed coupon out of its PT inventory.

```
USDC ──sr.deposit──▶ SR ──yield.mintPy──▶ PT + YT
                     ▲                     │
                     └──yield.redeemPy─────┘
```

SR is a share token, so **one SR is not one USDC** — use `sr.previewDeposit` / `sr.previewRedeem`, or
`sr.srToUnderlying` / `sr.underlyingToSr` with the current `exchangeRate`.

## Namespaces

| Namespace | What it does |
|---|---|
| `client.sr` | Wrap USDC into SR shares; unwrap fully or partially |
| `client.strategy` | Blend rate guard, position value, withdrawable liquidity |
| `client.yield` | Mint/redeem PT + YT, read and claim interest, transfer YT |
| `client.market` | PT/SR quotes, PT and YT trades, liquidity |
| `client.vault` | Fixed-rate quotes, receipts, deposit, redeem, harvest |
| `client.router` | One-transaction USDC routes for PT, redemption, and yield claims |
| `client.tokens` | USDC/SR/PT/YT balances and the single required PT trustline |
| `client.portfolio` | Wallet-wide balances, interest, LP position, vault receipts |
| `client.protocol` | Cross-contract health and yield-engine solvency |

**Trustlines:** PT is the only classic asset, so it is the only trustline a wallet needs. The yield
engine contract *is* the YT token — YT is a contract token with no trustline. Call
`client.tokens.ensurePtTrustline()` once before receiving PT.

**YT trades take two signatures.** The deployed Blend-backed stack cannot fit a YT wrap+trade or
trade+unwrap into a single Soroban transaction. `client.buyYtFromUsdc()` and
`client.sellYtToUsdc()` deliberately use up to two wallet signatures and report progress.

See [USAGE.md](./USAGE.md) for complete examples.

## Scope

Testnet only. There is no mainnet configuration in this SDK. Point it at another deployment with
`customNetwork()` if you need one.

## Development and verification

```bash
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
pnpm run test:package
pnpm run test:e2e:testnet
```

The Testnet read suite validates SR, Blend liquidity, yield-engine solvency, PT/SR reserves and
prices, vault backing, and router quotes against the checked-in live deployment, and cross-checks
that the engine, market and vault all agree on one series expiry. The write smoke test is skipped
unless a disposable funded `SPIELD_E2E_SECRET` is provided; it only creates/verifies the PT
trustline.

## Manual SDK test app

A browser console that exercises every SDK method against Testnet:

```bash
pnpm --dir examples/sdk-test-app install
pnpm demo
```

Reads work without a wallet. Writing uses the same multi-wallet connector as the Protocol frontend
and requires a disposable funded Testnet account.
See [the demo README](./examples/sdk-test-app/README.md) for details.
