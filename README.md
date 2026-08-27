# @spield/sdk

TypeScript SDK for Spield Protocol on Stellar. The recommended `client.current` (alias `client.v2`)
API targets the live SR-based Testnet contracts deployed on 2026-08-25.

```ts
import { FreighterSigner, SpieldClient, testnet } from '@spield/sdk';

const client = new SpieldClient({
  network: testnet(),
  signer: new FreighterSigner(),
});

const health = await client.current.protocol.getHealth();
const fixedQuote = await client.current.vault.quoteFixedRate({ amount: '100' });
const ptQuote = await client.current.router.quoteBuyPt({ usdcIn: '100' });

await client.current.tokens.ensurePtTrustline();
await client.current.router.buyPt({ usdcIn: '100' });
```

## Current protocol model

- `current.sr`: wrap USDC into yield-bearing SR shares; unwrap fully or partially
- `current.strategy`: Blend rate guard, position value, and currently withdrawable liquidity
- `current.yield`: mint/redeem PT+YT, read/claim interest, transfer YT
- `current.market`: PT/SR quotes, PT and YT trades, liquidity
- `current.vault`: fixed-rate quotes, resumable receipt progress, surplus, deposit, redeem, harvest
- `current.router`: supported one-transaction USDC routes for PT, redemption, and yield claims
- `current.tokens`: USDC/SR/PT/YT balances and the one required PT trustline
- `current.portfolio`: wallet-wide v2 balances, interest, LP position, and vault receipts
- `current.protocol`: cross-contract health and yield-engine solvency

SR is a share token, so one SR is not one USDC. The yield engine is also the custom SEP-41 YT
token. There is no YT Stellar asset and no YT trustline; only PT requires a classic-asset trustline.

The deployed Blend-backed stack cannot fit a YT wrap+trade or trade+unwrap into one Soroban
transaction. Use `current.buyYtFromUsdc()` and `current.sellYtToUsdc()`; they deliberately use up to
two wallet signatures and report progress.

The original v1 clients remain at the top level (`client.wrapper`, `client.market`, `client.vault`,
and related namespaces) for backward compatibility. New applications should use `client.current`.

See [USAGE.md](./USAGE.md) for complete examples.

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
prices, vault backing, and router quotes against the checked-in live deployment. The write smoke test is skipped unless a
disposable funded `SPIELD_E2E_SECRET` is provided; it only creates/verifies the v2 PT trustline.

## Manual SDK test app

Run the deliberately simple browser test console to exercise every current SDK method against
Testnet:

```bash
pnpm --dir examples/sdk-test-app install
pnpm demo
```

Reads work without a wallet. Writing uses the same multi-wallet connector as the Protocol frontend
and requires a disposable funded Testnet account.
See [the demo README](./examples/sdk-test-app/README.md) for details.
