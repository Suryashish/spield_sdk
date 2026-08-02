# @spield/sdk

TypeScript SDK for Spield Protocol fixed-rate yield on Stellar.

```ts
import { SpieldClient, FreighterSigner, testnet } from '@spield/sdk';

const client = new SpieldClient({
  network: testnet(),
  signer: new FreighterSigner(),
});

const quote = await client.vault.quoteFixedRate({ amount: '100' });
const tx = await client.vault.deposit({ amount: '100' });
const portfolio = await client.portfolio.getPortfolio({ owner });
const solvency = await client.protocol.getSolvency();
```

The initial SDK is Testnet-first, TypeScript-first, browser-compatible, and wallet-agnostic. The core package never reads Vite env vars or app wallet singleton state.

See [USAGE.md](./USAGE.md) for installation, wallet setup, fixed-rate vault, PT/YT, market, portfolio, and error-handling examples.

## Public API

- `client.vault`: fixed-rate quotes, stats, receipts, deposits, redemption, harvest
- `client.wrapper`: raw PT/YT positions, mint, claim yield, redeem PT, combine and redeem
- `client.market`: PT/USDC stats, quotes, swaps, LP position, YT route preview
- `client.tokens`: balances and PT/YT trustline setup
- `client.portfolio`: balances, wrapper positions, fixed receipts, LP position
- `client.protocol`: solvency, pause state, maturity, current Blend rate

## Development

```bash
pnpm install
pnpm test
pnpm build
```

## Testing

```bash
pnpm run test:unit          # deterministic helpers
pnpm run test:integration   # mocked Soroban/Horizon client behavior
pnpm run test:package       # ESM and CommonJS package imports
pnpm run test:e2e:testnet   # deployed Testnet read smoke; write smoke needs SPIELD_E2E_SECRET
pnpm run test:e2e:local     # requires SPIELD_E2E_DEPLOYMENT_MANIFEST
```

Copy `.env.e2e.example` to `.env.e2e` and provide only disposable test credentials. The local E2E manifest is a complete `SpieldNetworkConfig` JSON document produced by a local protocol deployment.

The current deployed v2 Testnet configuration is recorded in `test/e2e/testnet/deployment-manifest.json`; it contains public addresses only, never a wallet secret.

Start from `test/e2e/local/deployment-manifest.example.json`, or generate the ignored local manifest from the protocol deployment state file:

```bash
SPIELD_E2E_USDC_SAC=C... \
node scripts/create-e2e-manifest.mjs \
  /path/to/deploy.state \
  test/e2e/local/deployment-manifest.json \
  G...PT_YT_ISSUER
```

Before first write flows, call:

```ts
await client.tokens.ensurePtYtTrustlines();
```
