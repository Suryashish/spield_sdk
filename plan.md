# Builder SDK Plan: `@spield/sdk`

## Goal

Build and release an initial public TypeScript SDK for Spield so external developers can embed Spield's fixed-rate yield flows into their own apps.

The first release targets Stellar Testnet and packages the existing protocol client logic from the frontend into a reusable npm package. The SDK should let a builder quote fixed-rate yield, deposit into the fixed-rate vault, fetch positions and receipts, check solvency, query market state, and redeem positions with a small runnable example.

Target package name:

```txt
@spield/sdk
```

Initial scope:

```txt
Testnet-first, TypeScript-first, browser-compatible, wallet-agnostic signing.
```

The SDK should not be a copy of the dashboard. It should be a clean protocol SDK extracted from the dashboard's existing typed client libraries.

Important repository decision:

```txt
The SDK will be built in a separate repository, not inside this product repository.
```

This repository is the source/reference for protocol behavior, deployed contract addresses, and existing typed clients. The new SDK repository should be clean, package-focused, and publishable without carrying the frontend, server, contracts, or marketing assets.

## Current Project Context

Existing reusable protocol logic already exists in:

```txt
frontend/src/lib/config.ts
frontend/src/lib/soroban.ts
frontend/src/lib/spield.ts
frontend/src/lib/vault.ts
frontend/src/lib/market.ts
frontend/src/lib/horizon.ts
frontend/src/lib/stellar.ts
frontend/src/lib/wallets/*
```

Current responsibilities:

```txt
config.ts   -> testnet/mainnet contract addresses, network passphrase, RPC, Horizon, assets
soroban.ts  -> low-level read/write contract helper, amount conversion, ScVal helpers
spield.ts   -> wrapper reads/writes: positions, solvency, balances, mint, claim, redeem
vault.ts    -> fixed-rate vault quote, stats, receipts, deposit, redeem, harvest
market.ts   -> PT/USDC AMM stats, quotes, LP position, buy/sell PT, YT route preview
horizon.ts  -> PT/YT trustline checks and setup
stellar.ts  -> app-level active wallet singleton and signing router
wallets/*   -> browser wallet adapters
```

Important extraction note:

The frontend implementation is currently coupled to `import.meta.env` and an app-level active wallet singleton. The SDK should remove those couplings. SDK consumers should configure the network explicitly and pass a signer when they want to execute transactions.

## Final Desired Result

By the end, there should be two separate repositories:

```txt
spield-sdk/
  package.json
  tsconfig.json
  tsup.config.ts or equivalent build config
  src/
    index.ts
    client.ts
    config.ts
    errors.ts
    signer.ts
    soroban.ts
    horizon.ts
    amount.ts
    vault.ts
    wrapper.ts
    market.ts
    portfolio.ts
    types.ts
  test/
    amount.test.ts
    config.test.ts
    validation.test.ts
    mock-client.test.ts
  examples/
    fixed-rate-vault/
      package.json
      README.md
      src/
        main.ts or App.tsx
  README.md
  CHANGELOG.md
  RELEASE.md
  LICENSE
```

Optional separate example repository after the SDK is stable:

```txt
spield-sdk-example/
  package.json
  README.md
  src/
    App.tsx
    main.tsx
  .env.example
```

The first public SDK should expose:

```ts
import { SpieldClient, testnet, FreighterSigner } from '@spield/sdk';

const client = new SpieldClient({
  network: testnet(),
  signer: new FreighterSigner(),
});

const quote = await client.vault.quoteFixedRate({ amount: '100' });
const tx = await client.vault.deposit({ amount: '100' });
const portfolio = await client.portfolio.getPortfolio({ owner });
const solvency = await client.protocol.getSolvency();
```

## How To Execute This In a Different Repository

Use this product repo only as the upstream reference. The SDK work happens in `spield-sdk`.

### Step A: Create the SDK Repo

```bash
mkdir spield-sdk
cd spield-sdk
git init
pnpm init
```

Install SDK dependencies:

```bash
pnpm add @stellar/stellar-sdk
pnpm add -D typescript tsup vitest @types/node
```

Create the SDK folder structure:

```bash
mkdir -p src test examples/fixed-rate-vault
touch src/index.ts src/client.ts src/config.ts src/signer.ts src/errors.ts
touch src/soroban.ts src/amount.ts src/vault.ts src/wrapper.ts src/market.ts src/tokens.ts src/portfolio.ts src/types.ts
touch README.md CHANGELOG.md RELEASE.md
```

### Step B: Copy Only Protocol Logic From This Repo

Copy from this product repo:

```txt
frontend/src/lib/config.ts
frontend/src/lib/soroban.ts
frontend/src/lib/spield.ts
frontend/src/lib/vault.ts
frontend/src/lib/market.ts
frontend/src/lib/horizon.ts
```

Do not copy:

```txt
React components
Dashboard pages
Vite env logic
App wallet singleton state
Marketing/learn pages
Contract source code
Server code
```

### Step C: Refactor For SDK Use

The copied code must be converted from app-specific helpers into package APIs:

```txt
`import.meta.env` -> explicit `testnet()` config
`signWithWallet()` singleton -> injected `SpieldSigner`
UI-friendly `null` fallbacks -> typed SDK errors
Raw tuple returns -> consistent response models
Frontend file names -> SDK modules
```

### Step D: Build Public Client

Create `SpieldClient` as the only object most developers need:

```ts
const client = new SpieldClient({
  network: testnet(),
  signer,
});
```

It should expose:

```txt
client.vault
client.wrapper
client.market
client.tokens
client.portfolio
client.protocol
```

### Step E: Test Against Testnet

First test read-only flows:

```txt
quote fixed rate
get vault stats
get market stats
get solvency
get wallet balances
fetch empty portfolio
```

Then test write flows with a funded testnet wallet:

```txt
setup PT/YT trustlines
deposit small USDC amount
fetch receipt
redeem only if matured
claim/redeem wrapper position where valid
```

### Step F: Publish From SDK Repo

When everything is tested:

```bash
pnpm test
pnpm build
npm pack --dry-run
npm publish --access public
```

The product repo does not need to contain the SDK package. It only needs to keep contract addresses and protocol behavior updated so the SDK repo can stay in sync.

## Phase 1: SDK Architecture

### 1.1 Create a Separate SDK Repository

Create a new repository:

```txt
spield-sdk
```

Recommended repo description:

```txt
TypeScript SDK for Spield Protocol fixed-rate yield on Stellar.
```

Recommended visibility:

```txt
Public when ready for developer preview. Private during extraction if preferred.
```

This product repository remains unchanged except for documentation/planning. The SDK repo copies and adapts selected protocol client code from this repository.

Recommended clone/setup flow:

```bash
mkdir spield-sdk
cd spield-sdk
git init
pnpm init
```

Add this product repository as a local reference during development:

```txt
../spield_protocol
```

Code should be copied intentionally from:

```txt
../spield_protocol/frontend/src/lib/config.ts
../spield_protocol/frontend/src/lib/soroban.ts
../spield_protocol/frontend/src/lib/spield.ts
../spield_protocol/frontend/src/lib/vault.ts
../spield_protocol/frontend/src/lib/market.ts
../spield_protocol/frontend/src/lib/horizon.ts
```

Do not import files directly from this repository at runtime. The published SDK must be self-contained.

### 1.1.1 Separate Repository Workflow

The SDK repository should be built like this:

```txt
1. Create `spield-sdk` as a new clean repository.
2. Copy only the reusable protocol client logic from this product repository.
3. Remove frontend-specific assumptions.
4. Add SDK-specific tests, docs, examples, and npm release files.
5. Publish `@spield/sdk` from the SDK repository.
6. Keep this product repository as the source of truth for contract addresses and protocol behavior.
```

Recommended local folder layout during development:

```txt
my-projects/
  spield_protocol/   -> current app/contracts/frontend repository
  spield-sdk/        -> new SDK package repository
  spield-sdk-example/ optional separate example app repository
```

Copy map:

```txt
spield_protocol/frontend/src/lib/config.ts   -> spield-sdk/src/config.ts
spield_protocol/frontend/src/lib/soroban.ts  -> spield-sdk/src/soroban.ts + amount.ts
spield_protocol/frontend/src/lib/spield.ts   -> spield-sdk/src/wrapper.ts + protocol.ts
spield_protocol/frontend/src/lib/vault.ts    -> spield-sdk/src/vault.ts
spield_protocol/frontend/src/lib/market.ts   -> spield-sdk/src/market.ts
spield_protocol/frontend/src/lib/horizon.ts  -> spield-sdk/src/tokens.ts
```

What to rewrite during copying:

```txt
Replace `import.meta.env` with explicit SDK config.
Replace frontend `signWithWallet` singleton with `SpieldSigner`.
Replace UI null-fallback behavior with typed SDK errors where appropriate.
Replace dashboard display-only helpers with SDK response models.
Remove React, hooks, components, localStorage rate history, and Vite-only code.
```

Sync policy between repositories:

```txt
The product repo owns contracts and live deployment addresses.
The SDK repo owns npm package code and public developer API.
When contracts or addresses change, update SDK config and compatibility tests.
Each SDK release should mention which Spield deployment/config it targets.
```

Recommended source attribution:

```txt
In the SDK README, state that the SDK wraps Spield Protocol contracts on Stellar Testnet.
Do not make the SDK depend on the app repo at install time.
```

### 1.2 Build Tooling

Use a small TypeScript library build stack:

```txt
tsup
typescript
vitest
@stellar/stellar-sdk
```

Build outputs:

```txt
dist/index.js       ESM
dist/index.cjs      CJS, optional
dist/index.d.ts     TypeScript declarations
```

Recommended `package.json` fields:

```json
{
  "name": "@spield/sdk",
  "version": "0.1.0",
  "description": "TypeScript SDK for Spield Protocol fixed-rate yield on Stellar.",
  "type": "module",
  "main": "./dist/index.cjs",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "files": ["dist", "README.md", "CHANGELOG.md", "RELEASE.md"],
  "sideEffects": false
}
```

### 1.3 Dependency Strategy

Runtime dependencies:

```txt
@stellar/stellar-sdk
```

Development dependencies:

```txt
typescript
tsup
vitest
eslint, optional
```

Do not import React, Vite, dashboard UI, localStorage-only history, or app-specific wallet state into the SDK core.

### 1.4 Browser and Node Compatibility

The SDK should support:

```txt
Browser apps: reads + wallet-signed writes
Node scripts: reads, and writes only when a caller supplies a compatible signer
```

Avoid hard dependency on injected browser wallet APIs in the SDK core. Browser wallet adapters can be optional helpers.

## Phase 2: Public API Design

### 2.1 Top-Level Client

Expose a single main client:

```ts
const client = new SpieldClient({
  network: testnet(),
  signer,
});
```

Top-level namespaces:

```ts
client.vault
client.wrapper
client.market
client.portfolio
client.protocol
client.tokens
```

Suggested responsibilities:

```txt
vault      -> fixed-rate quotes, deposits, fixed receipts, redeem fixed receipts
wrapper    -> raw PT/YT positions, claim yield, redeem PT, combine and redeem
market     -> PT/USDC stats, quote PT trades, buy/sell PT, preview YT route
portfolio  -> combined view of balances, wrapper positions, fixed receipts, LP position
protocol   -> solvency, pause state, maturity, current Blend rate
tokens     -> balances, trustlines, setup PT/YT trustlines
```

### 2.2 Configuration API

Testnet is the default initial profile:

```ts
const client = new SpieldClient();
```

Equivalent to:

```ts
const client = new SpieldClient({ network: testnet() });
```

Expose:

```ts
testnet()
mainnetPreview()
customNetwork(config)
```

Initial release should document testnet as supported and mainnet as experimental or disabled unless the team explicitly wants mainnet support.

Network config shape:

```ts
type SpieldNetworkConfig = {
  key: 'testnet' | 'mainnet' | 'custom';
  networkName: 'TESTNET' | 'PUBLIC' | string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerUrl: string;
  contracts: {
    wrapper: string;
    strategy: string;
    vault: string;
    market: string;
    pt: string;
    yt: string;
    usdc: string;
  };
  assets: {
    pt: { code: string; issuer: string };
    yt: { code: string; issuer: string };
  };
  decimals: number;
};
```

Testnet defaults should come from the verified current project config:

```txt
RPC: https://soroban-testnet.stellar.org
Horizon: https://horizon-testnet.stellar.org
Network passphrase: Test SDF Network ; September 2015

Wrapper: CDH7ZGX7QJYIIAUW6Z6LORTLJ7VW7KR4B2INITTSUZL4O22QTMVSYIV4
Strategy: CCTSIOSOVXPACHX2E4KXK4QH2CJKVFFWJHBBVLPB6X3XE3EQXKS3KYIT
Vault: CDEPQKWCBW4Z7XGKPDG2GHNBQ54MOCMCF6PXJFJ5EJM4VJPP6Y4A3ECN
Market: CBY7LGWONKPIRRFSK4BFHK2YLDFPYJ4SLMQJIDVKVXCQZFHYUKJXUFNU
PT: CCT4VJ32RBT2Q6UH5UH5QCCCZIRYKXYJX44IDLXUMVFUTLZDXBPBJLUW
YT: CA2QLQDSJUR6H5QNZSYURGGMZPGJI7D4WEYPXBSXWDLX7FCFZF7FD2OU
USDC: CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU
PT/YT issuer: GD6OOYY52IZRHSAMA6MMAG24MCPD5UWK7HLKPTBG5X2I2L7H3FF2U6LL
Decimals: 7
```

### 2.3 Signer API

Replace the frontend's active wallet singleton with an explicit signer interface.

```ts
export type SpieldSigner = {
  getAddress(): Promise<string>;
  signTransaction(
    xdr: string,
    opts: { networkPassphrase: string; address: string }
  ): Promise<{ signedTxXdr: string }>;
};
```

Every write method should either:

```ts
client = new SpieldClient({ signer });
await client.vault.deposit({ amount: '100' });
```

or:

```ts
await client.vault.deposit({ amount: '100', signer });
```

Recommended rule:

```txt
Use client-level signer by default, allow per-call signer override.
```

Provide optional signer helpers:

```ts
FreighterSigner
ManualSigner
```

Initial release can ship only a `FreighterSigner` helper and a generic `SpieldSigner` interface. Other wallet adapters can be documented as examples rather than included immediately.

### 2.4 Response Models

Avoid returning raw tuples or inconsistent shapes. Every method should return typed objects.

Example quote:

```ts
type FixedRateQuote = {
  inputAmount: TokenAmount;
  payout: TokenAmount;
  coupon: TokenAmount;
  rateBps: number;
  ratePct: number;
  maturity: number;
  maturityDate: Date;
};
```

Example transaction:

```ts
type TransactionResult = {
  hash: string;
  status: 'success';
  explorerUrl: string;
};
```

Example amount:

```ts
type TokenAmount = {
  raw: bigint;
  formatted: string;
  decimals: number;
  symbol: 'USDC' | 'PT' | 'YT' | string;
};
```

The SDK can expose both raw bigint and formatted values. This improves builder experience without hiding precision.

## Phase 3: Core SDK Functions

### 3.1 Quote Fixed Rate

Public method:

```ts
client.vault.quoteFixedRate({ amount: '100' })
```

Implementation source:

```txt
frontend/src/lib/vault.ts -> quote()
```

Behavior:

```txt
Validate amount > 0
Convert amount to base units
Call vault.quote(i128(amount))
Read vault stats or maturity if needed for complete response
Return FixedRateQuote
Throw SpieldValidationError for invalid amount
Throw SpieldRpcError or SpieldContractError for chain errors
```

### 3.2 Deposit Assets

Public method:

```ts
client.vault.deposit({ amount: '100' })
```

Implementation source:

```txt
frontend/src/lib/vault.ts -> deposit()
frontend/src/lib/soroban.ts -> writeContract()
```

Behavior:

```txt
Require signer
Resolve wallet address from signer
Validate amount > 0
Optionally verify testnet wallet/network when signer supports getNetwork()
Simulate transaction
Map common contract errors to clear messages
Sign transaction through signer
Submit and poll
Return TransactionResult with explorer URL
```

Important note:

Vault deposit currently may require PT/YT trustlines because the vault mints PT/YT under the hood. The SDK should either:

```txt
Option A: expose client.tokens.setupTrustlines() and document it before first deposit
Option B: add deposit({ autoSetupTrustlines: true }) that checks and submits trustline tx first
```

Recommended initial behavior:

```ts
await client.tokens.ensurePtYtTrustlines();
await client.vault.deposit({ amount: '100' });
```

Also allow:

```ts
await client.vault.deposit({ amount: '100', autoSetupTrustlines: true });
```

### 3.3 Redeem Positions

There are two redemption surfaces:

```txt
Fixed-rate vault receipt redemption
Raw wrapper PT/YT redemption
```

Public methods:

```ts
client.vault.redeemReceipt({ receiptId: 0 })
client.wrapper.redeemPt({ positionId: 0, amount: '100' })
client.wrapper.combineAndRedeem({ positionId: 0, amount: '100' })
client.wrapper.claimYield({ positionId: 0 })
```

Implementation sources:

```txt
frontend/src/lib/vault.ts -> redeem()
frontend/src/lib/spield.ts -> redeemPt(), combineAndRedeem(), claimYield()
```

Rules:

```txt
redeemReceipt: only after vault receipt maturity
redeemPt: only at or after PT maturity
combineAndRedeem: early exit path that combines equal PT + YT
claimYield: claim accrued yield without burning YT
```

SDK should include helper checks:

```ts
client.vault.canRedeemReceipt(receipt)
client.wrapper.canRedeemPt(position)
```

### 3.4 Fetch Portfolio

Public method:

```ts
client.portfolio.getPortfolio({ owner })
```

Should aggregate:

```txt
USDC balance
PT balance
YT balance
Wrapper positions
Vault fixed receipts
LP position
Protocol maturity
Vault stats
Market stats
```

Implementation sources:

```txt
frontend/src/lib/spield.ts -> getWalletBalances(), getOwnerPositions()
frontend/src/lib/vault.ts -> getOwnerReceipts(), getVaultStats()
frontend/src/lib/market.ts -> getLpPosition(), getMarketStats()
```

Response:

```ts
type Portfolio = {
  owner: string;
  balances: {
    usdc: TokenAmount;
    pt: TokenAmount;
    yt: TokenAmount;
  };
  wrapperPositions: PositionValue[];
  fixedReceipts: FixedReceipt[];
  lpPosition: LpPosition | null;
  totals: {
    principalRaw: bigint;
    claimableYieldRaw: bigint;
    fixedPayoutRaw: bigint;
  };
};
```

Scanning caveat:

The current contracts do not expose owner-indexed receipt or position lists. The SDK will scan IDs, just like the dashboard.

Expose scan options:

```ts
client.portfolio.getPortfolio({
  owner,
  maxPositionScan: 128,
  maxReceiptScan: 64,
});
```

Document that this is acceptable for testnet and early usage, but future contract/indexer improvements should replace scanning for production scale.

### 3.5 Fetch PT Receipts

Interpretation:

PT receipts can refer to raw wrapper PT positions or PT token holdings. The SDK should make this explicit.

Public methods:

```ts
client.wrapper.getPositions({ owner })
client.tokens.getBalance({ token: 'PT', owner })
```

For builder simplicity, expose:

```ts
client.portfolio.getPtReceipts({ owner })
```

Response should include:

```txt
positionId
principal
ptAmount
claimableYield
maturity
redeemable
```

### 3.6 Fetch YT Receipts

YT receipt view should come from the same wrapper positions plus YT balance.

Public methods:

```ts
client.portfolio.getYtReceipts({ owner })
client.tokens.getBalance({ token: 'YT', owner })
```

Response should include:

```txt
positionId
ytAmount
claimableYield
maturity
expired
```

Important wording:

YT is the yield claim. It receives variable yield until maturity and is worth zero after maturity.

### 3.7 Check Protocol Solvency

Public method:

```ts
client.protocol.getSolvency()
```

Implementation source:

```txt
frontend/src/lib/spield.ts -> getSolvency()
```

Response:

```ts
type SolvencyStatus = {
  backing: TokenAmount;
  principal: TokenAmount;
  unclaimed: TokenAmount;
  solvent: boolean;
  backingRatio: number | null;
};
```

Rules:

```txt
solvent = backing >= principal
backingRatio = principal > 0 ? backing / principal : null
```

Also expose:

```ts
client.protocol.isPaused()
client.protocol.getMaturity()
client.protocol.getCurrentRate()
```

### 3.8 Query Market Information

Public methods:

```ts
client.market.getStats()
client.market.quoteBuyPt({ usdcIn: '100' })
client.market.quoteSellPt({ ptIn: '100' })
client.market.previewBuyYt({ usdcIn: '100' })
client.market.getLpPosition({ owner })
```

Implementation source:

```txt
frontend/src/lib/market.ts
```

Response should include:

```txt
PT reserve
USDC reserve
PT price
Implied APY
Fee bps
Maturity
Total LP shares
Pool value estimate
```

Write methods can be included if stable:

```ts
client.market.buyPt({ usdcIn, minPtOut })
client.market.sellPt({ ptIn, minUsdcOut })
client.market.addLiquidity({ ptIn, usdcIn })
client.market.removeLiquidity({ shares })
```

Initial SDK requirement includes query market information, not necessarily LP write flows. Add write flows only if they can be tested cleanly.

## Phase 4: Developer Experience

### 4.1 Strong TypeScript Typings

All public API methods must have explicit input and response types.

Export:

```ts
SpieldClient
SpieldNetworkConfig
SpieldSigner
FixedRateQuote
FixedReceipt
PositionValue
Portfolio
SolvencyStatus
MarketStats
TransactionResult
TokenAmount
SpieldError
```

Do not export internal low-level functions unless useful:

```ts
toBaseUnits
fromBaseUnits
formatAmount
formatUsd
```

These utility exports are useful and should be public.

### 4.2 Clear Error Messages

Create an error hierarchy:

```ts
class SpieldError extends Error
class SpieldConfigError extends SpieldError
class SpieldValidationError extends SpieldError
class SpieldSignerError extends SpieldError
class SpieldRpcError extends SpieldError
class SpieldContractError extends SpieldError
class SpieldTimeoutError extends SpieldError
```

Every error should include:

```txt
code
message
cause, optional
details, optional
```

Map current common raw errors:

```txt
Missing signer -> "A signer is required for this transaction."
Wrong wallet network -> "Wallet must be connected to Stellar Testnet."
Missing PT/YT trustline -> "Your wallet needs PT & YT trustlines before receiving tokens."
Insufficient balance -> "Insufficient USDC balance for this deposit."
Paused protocol -> "The protocol is currently paused."
Not matured -> "This position can only be redeemed after maturity."
Slippage -> "Quote changed beyond the provided slippage limit."
Timeout -> "Timed out waiting for transaction confirmation."
```

### 4.3 Input Validation

Add validators for:

```txt
Stellar public key address
Contract ID
Amount string
Basis points
Receipt ID
Position ID
Slippage percentage
Network config completeness
```

Amount rules:

```txt
Must be positive
Must not exceed 7 decimals for USDC/PT/YT
Must not be NaN, Infinity, empty string, or negative
```

### 4.4 Utility Helpers

Public helpers:

```ts
toBaseUnits('1.25') -> 12500000n
fromBaseUnits(12500000n) -> '1.25' or number/string variants
formatTokenAmount(...)
formatUsd(...)
rateBpsToPct(500) -> 5
buildExplorerTxUrl(hash)
buildExplorerContractUrl(contractId)
isMatured(maturity, now)
applySlippage(rawAmount, slippageBps)
```

Prefer string formatting for display and bigint for calculations.

### 4.5 Consistent Promise-Based APIs

All reads and writes should return promises.

Reads:

```ts
Promise<FixedRateQuote>
Promise<Portfolio>
Promise<SolvencyStatus>
```

Writes:

```ts
Promise<TransactionResult>
```

Avoid returning `null` for operational failures. Throw typed errors instead.

Use `null` only for genuinely absent optional resources:

```txt
No LP position -> null
Missing receipt by id -> null
No position at id -> null
```

## Phase 5: Implementation Steps

### Step 1: Create SDK Package Skeleton

Create:

```txt
spield-sdk/package.json
spield-sdk/tsconfig.json
spield-sdk/src/index.ts
spield-sdk/src/client.ts
spield-sdk/src/types.ts
spield-sdk/src/config.ts
spield-sdk/src/errors.ts
```

Acceptance criteria:

```txt
pnpm install works
pnpm build works from the `spield-sdk` repository root
Package emits dist JS and d.ts files
```

### Step 2: Extract Pure Amount and Config Utilities

Move/adapt:

```txt
spield_protocol/frontend/src/lib/config.ts -> spield-sdk/src/config.ts
spield_protocol/frontend/src/lib/soroban.ts amount helpers -> spield-sdk/src/amount.ts
```

Changes needed:

```txt
Replace import.meta.env with explicit config objects
Default to testnet config
Make decimals configurable but default to 7
```

Acceptance criteria:

```txt
testnet() returns complete config
customNetwork() validates required fields
toBaseUnits/fromBaseUnits pass edge-case tests
```

### Step 3: Extract Low-Level Soroban Client

Move/adapt:

```txt
spield_protocol/frontend/src/lib/soroban.ts -> spield-sdk/src/soroban.ts
```

Changes needed:

```txt
No import from frontend config
No import from frontend stellar.ts
Accept network config and signer as constructor dependencies
Return typed TransactionResult with explorer URL
```

Recommended internal class:

```ts
class SorobanClient {
  read<T>(contractId, method, args, source?): Promise<T>
  write(params): Promise<TransactionResult>
}
```

Acceptance criteria:

```txt
Can simulate a read against testnet
Can build a write transaction with injected signer
Clear errors on simulation failure
```

### Step 4: Extract Horizon/Trustline Client

Move/adapt:

```txt
spield_protocol/frontend/src/lib/horizon.ts -> spield-sdk/src/horizon.ts
```

Changes needed:

```txt
Accept signer instead of signWithWallet singleton
Accept config assets
Expose getTrustlines and setupTrustlines
```

Acceptance criteria:

```txt
Can check PT/YT trustlines for a testnet address
setupTrustlines builds only missing trustlines
No-op when trustlines already exist
```

### Step 5: Extract Vault Client

Move/adapt:

```txt
spield_protocol/frontend/src/lib/vault.ts -> spield-sdk/src/vault.ts
```

Public class:

```ts
class VaultClient {
  quoteFixedRate(input): Promise<FixedRateQuote>
  getStats(): Promise<VaultStats>
  getReceipt(input): Promise<FixedReceipt | null>
  getReceipts(input): Promise<FixedReceipt[]>
  deposit(input): Promise<TransactionResult>
  redeemReceipt(input): Promise<TransactionResult>
  harvest(input?): Promise<TransactionResult>
}
```

Acceptance criteria:

```txt
Quote returns payout, coupon, rate, maturity
Deposit validates amount and requires signer
Receipt scan returns only owner receipts
Redeem maps not-matured errors clearly
```

### Step 6: Extract Wrapper Client

Move/adapt:

```txt
spield_protocol/frontend/src/lib/spield.ts -> spield-sdk/src/wrapper.ts
```

Public class:

```ts
class WrapperClient {
  getPosition(input): Promise<PositionValue | null>
  getPositions(input): Promise<PositionValue[]>
  getSolvency(): Promise<SolvencyStatus>
  getMaturity(): Promise<number>
  getCurrentRate(): Promise<bigint | null>
  isPaused(): Promise<boolean>
  mint(input): Promise<TransactionResult>
  claimYield(input): Promise<TransactionResult>
  redeemPt(input): Promise<TransactionResult>
  combineAndRedeem(input): Promise<TransactionResult>
}
```

Acceptance criteria:

```txt
Position-not-found is treated as null
Transient RPC failures throw
Solvency includes computed solvent boolean
Write methods require signer and validate ids/amounts
```

### Step 7: Extract Market Client

Move/adapt:

```txt
spield_protocol/frontend/src/lib/market.ts -> spield-sdk/src/market.ts
```

Public class:

```ts
class MarketClient {
  getStats(): Promise<MarketStats | null>
  getLpPosition(input): Promise<LpPosition | null>
  quoteBuyPt(input): Promise<SwapQuote>
  quoteSellPt(input): Promise<SwapQuote>
  previewBuyYt(input): Promise<YtRoutePreview>
  buyPt(input): Promise<TransactionResult>
  sellPt(input): Promise<TransactionResult>
}
```

Acceptance criteria:

```txt
Market stats returns PT price and implied APY
Quotes validate amount and return formatted output
Preview buy YT returns YT amount, USDC recovered, and net cost
```

### Step 8: Build Portfolio Aggregator

Create:

```txt
spield-sdk/src/portfolio.ts
```

Implementation:

```txt
Parallelize balances, wrapper positions, vault receipts, market LP position
Compute totals
Return a single builder-friendly portfolio model
```

Public methods:

```ts
getPortfolio({ owner, maxPositionScan?, maxReceiptScan? })
getPtReceipts({ owner })
getYtReceipts({ owner })
```

Acceptance criteria:

```txt
Portfolio works for an address with no activity
Portfolio works for an address with positions/receipts
No empty-state scan error hides real transient RPC failures
```

### Step 9: Create Top-Level `SpieldClient`

Create:

```txt
spield-sdk/src/client.ts
```

Constructor:

```ts
new SpieldClient({
  network?: SpieldNetworkConfig;
  signer?: SpieldSigner;
  sourceAccount?: string;
  timeoutMs?: number;
});
```

It should instantiate:

```ts
this.vault
this.wrapper
this.market
this.portfolio
this.protocol
this.tokens
```

Acceptance criteria:

```txt
Single import gives complete SDK
Default constructor targets testnet
Signer can be set at construction or per write
```

## Phase 6: Documentation

### 6.1 SDK README

Create:

```txt
spield-sdk/README.md
```

Must include:

```txt
Installation
Quick start
Testnet config
Wallet/signing setup
Fixed-rate quote
Deposit
Fetch portfolio
Fetch receipts
Redeem flow
Solvency check
Market query
Error handling
Best practices
API reference
```

### 6.2 Installation Docs

Example:

```bash
npm install @spield/sdk
```

or:

```bash
pnpm add @spield/sdk
```

### 6.3 Quick Start

Example:

```ts
import { SpieldClient, FreighterSigner } from '@spield/sdk';

const signer = new FreighterSigner();
const client = new SpieldClient({ signer });

const address = await signer.getAddress();
await client.tokens.ensurePtYtTrustlines({ owner: address });

const quote = await client.vault.quoteFixedRate({ amount: '10' });
console.log('Fixed APR:', quote.ratePct);
console.log('Payout:', quote.payout.formatted);

const tx = await client.vault.deposit({ amount: '10' });
console.log(tx.explorerUrl);
```

### 6.4 Authentication Docs

Explain:

```txt
Reads do not require wallet auth
Writes require a signer
Signer owns the source account and signs the transaction XDR
Wallet must be on Stellar Testnet for initial release
PT/YT trustlines are required before receiving tokens
```

### 6.5 Configuration Docs

Show:

```ts
new SpieldClient();
new SpieldClient({ network: testnet() });
new SpieldClient({ network: customNetwork({ ... }) });
```

### 6.6 API Reference

Document each method:

```txt
Method name
Purpose
Parameters
Return type
Throws
Example
```

Minimum API reference sections:

```txt
SpieldClient
Vault
Wrapper
Portfolio
Tokens
Protocol
Market
Signers
Utilities
Errors
```

### 6.7 Error Handling Docs

Example:

```ts
try {
  await client.vault.deposit({ amount: '100' });
} catch (err) {
  if (err instanceof SpieldValidationError) {
    console.error('Bad input:', err.message);
  } else if (err instanceof SpieldSignerError) {
    console.error('Wallet issue:', err.message);
  } else {
    console.error('Transaction failed:', err);
  }
}
```

### 6.8 Best Practices

Include:

```txt
Always quote immediately before deposit
Show maturity and payout before asking the user to sign
Check trustlines before first deposit
Use slippage bounds for market writes
Do not treat YT as a safe savings product
Handle RPC timeouts gracefully
Cache portfolio reads lightly, but refresh after writes
Display explorer links after transactions
Use testnet first
```

## Phase 7: Runnable Example Project

Create:

```txt
spield-sdk/examples/fixed-rate-vault
```

Recommended example stack:

```txt
Vite + React + TypeScript
```

Minimal UI:

```txt
Connect Freighter
Show connected address and network
Check/setup PT/YT trustlines
Input deposit amount
Fetch fixed-rate quote
Execute deposit
Fetch portfolio
Show fixed receipts
Redeem matured receipt
Show solvency status
Show market stats
```

Example screens/components:

```txt
WalletPanel
QuotePanel
DepositPanel
PortfolioPanel
ReceiptsPanel
SolvencyPanel
MarketPanel
```

Runnable commands:

```bash
cd spield-sdk/examples/fixed-rate-vault
pnpm install
pnpm dev
```

Acceptance criteria:

```txt
Fresh developer can run the example in under 5 minutes
Example connects to Stellar Testnet
Example fetches a fixed-rate quote without signing
Example asks wallet to sign deposit
Example refreshes portfolio after deposit
Example displays explorer URL
```

## Phase 8: Testing Strategy

### 8.1 Unit Tests

Use Vitest in the `spield-sdk` repository.

Test:

```txt
Amount conversion
Formatting
Bps/rate helpers
Config validation
Address validation
Input validation
Error mapping
Slippage helper
Response normalization
```

Important amount tests:

```txt
"1" -> 10000000n
"1.25" -> 12500000n
"0.0000001" -> 1n
"0.00000001" -> validation error
"abc" -> validation error
"-1" -> validation error
```

### 8.2 Mocked Contract Tests

Mock `SorobanClient.read` and `SorobanClient.write`.

Test:

```txt
quoteFixedRate maps tuple to FixedRateQuote
getStats maps raw vault stats correctly
getSolvency computes solvent boolean
getPortfolio aggregates balances, positions, receipts, LP position
quoteBuyPt maps raw quote to TokenAmount
PositionNotFound becomes null
Unexpected RPC error throws
```

### 8.3 Testnet Integration Tests

Add optional integration tests gated by env vars:

```txt
SPIELD_RUN_TESTNET=1
SPIELD_TESTNET_PUBLIC_KEY=...
SPIELD_TESTNET_SECRET_KEY=...
```

Use only funded testnet accounts.

Integration tests:

```txt
Read vault quote
Read vault stats
Read solvency
Read market stats
Read token balances
Check trustlines
Fetch empty portfolio
Optional: setup trustlines
Optional: deposit tiny amount
Optional: fetch receipt after deposit
```

Do not run write integration tests by default in CI unless testnet funding and secret management are configured.

### 8.4 Example App Smoke Test

Use Playwright or a simple build check:

```txt
pnpm --dir examples/fixed-rate-vault build
```

If Playwright is added:

```txt
Open example app
Verify quote panel renders
Mock wallet where possible
Verify no blank page
```

### 8.5 Contract Compatibility Tests

Because the SDK mirrors contract method names and response shapes, add a compatibility checklist:

```txt
wrapper.solvency returns [backing, principal, unclaimed]
wrapper.position_value returns principal, claimable_yield, pt_amount, yt_amount, open
vault.quote returns [payout, coupon, rate_bps]
vault.stats returns pt_inventory, yt_inventory, total_liability, coupon_capacity, rate_bps, maturity
market.reserves returns [pt, usdc]
market.pt_price returns SCALAR_12
market.implied_apy returns SCALAR_12
```

If contracts change, SDK tests should fail loudly.

## Phase 9: Release Process

### 9.1 Versioning

Initial release:

```txt
0.1.0
```

Use semantic versioning:

```txt
Patch: bug fixes, docs, non-breaking response additions
Minor: new methods, new optional fields, new signer helpers
Major: breaking API changes
```

### 9.2 Changelog

Create:

```txt
spield-sdk/CHANGELOG.md
```

Initial entry:

```md
## 0.1.0

- Initial Testnet SDK release.
- Added fixed-rate quote, deposit, receipt, portfolio, solvency, and market read APIs.
- Added wallet-agnostic signer interface.
- Added PT/YT trustline helpers.
- Added runnable fixed-rate vault example.
```

### 9.3 Release Notes

Create:

```txt
spield-sdk/RELEASE.md
```

Include:

```txt
What is included
What network is supported
Known limitations
Security notes
Example link
Upgrade path
```

Known limitations for 0.1.0:

```txt
Testnet-first release
Owner positions and receipts are discovered by bounded scans
Writes require a browser wallet signer or custom signer
No indexer yet
No mainnet production guarantee in SDK docs unless explicitly enabled
```

### 9.4 npm Publishing

Pre-publish checklist:

```bash
pnpm lint
pnpm test
pnpm build
pnpm --dir examples/fixed-rate-vault build
npm pack --dry-run
```

Publish:

```bash
npm publish --access public
```

Package should be published as:

```txt
@spield/sdk@0.1.0
```

### 9.5 GitHub Release

Create a GitHub release:

```txt
Title: @spield/sdk v0.1.0
Tag: sdk-v0.1.0
```

Release body:

```txt
Initial Builder SDK for Spield fixed-rate yield on Stellar Testnet.
Includes typed TypeScript client, fixed-rate quote/deposit/redeem flows, portfolio reads, solvency checks, market queries, and a runnable example app.
```

## Phase 10: Example Repository Strategy

Requirement asks for an example repository.

Two options:

```txt
Option A: Keep the runnable example inside `spield-sdk/examples/fixed-rate-vault`.
Option B: Create a separate public repo named `spield-sdk-example`.
```

Recommended:

```txt
Start with Option A for speed and correctness inside the SDK repo.
After SDK release, copy or template the example into `spield-sdk-example`.
```

Separate repo contents:

```txt
README.md
package.json
src/App.tsx
src/main.tsx
.env.example
```

The example repo README should say:

```txt
This app demonstrates @spield/sdk on Stellar Testnet.
No real funds are used.
You need a Stellar Testnet wallet with testnet USDC.
```

## Suggested Public SDK API

This is the target developer-facing API for v0.1.0.

```ts
import {
  SpieldClient,
  FreighterSigner,
  testnet,
  SpieldValidationError,
} from '@spield/sdk';

const signer = new FreighterSigner();
const client = new SpieldClient({
  network: testnet(),
  signer,
});

const owner = await signer.getAddress();

await client.tokens.ensurePtYtTrustlines({ owner });

const quote = await client.vault.quoteFixedRate({ amount: '25' });
console.log(quote.ratePct, quote.payout.formatted);

const depositTx = await client.vault.deposit({ amount: '25' });
console.log(depositTx.explorerUrl);

const portfolio = await client.portfolio.getPortfolio({ owner });
console.log(portfolio.fixedReceipts);

const solvency = await client.protocol.getSolvency();
console.log(solvency.solvent);

const market = await client.market.getStats();
console.log(market?.impliedApyPct);
```

## Documentation Outline

The SDK README should be structured like this:

```txt
# @spield/sdk

## What It Is
## Installation
## Quick Start
## Testnet Setup
## Wallet Authentication
## Fixed-Rate Vault
## Portfolio and Receipts
## PT/YT Wrapper
## Solvency
## Market Data
## Error Handling
## Utilities
## Best Practices
## API Reference
## Known Limitations
## License
```

## Full Testing Checklist

Before calling the SDK release complete:

```txt
[ ] SDK builds cleanly
[ ] Type declarations are generated
[ ] Unit tests pass
[ ] Mocked client tests pass
[ ] Optional testnet read integration tests pass
[ ] Example app installs cleanly
[ ] Example app builds cleanly
[ ] README quick start runs without TypeScript errors
[ ] npm pack dry run contains only intended files
[ ] Public API exports are reviewed
[ ] Error messages are human-readable
[ ] All testnet addresses match deployed contracts
[ ] Docs state testnet-first status clearly
[ ] Changelog includes v0.1.0
[ ] Release notes include known limitations
```

## Risks and Mitigations

### Risk: SDK Copies Too Much Frontend State

Mitigation:

Extract protocol logic only. Do not import React hooks, Vite env, dashboard components, or active wallet singleton.

### Risk: Wallet Support Becomes Too Broad Too Early

Mitigation:

Ship a generic signer interface and one optional Freighter helper first. Other wallets can adapt to `SpieldSigner`.

### Risk: Position and Receipt Scanning Is Slow

Mitigation:

Expose scan limits and document them. Keep defaults suitable for testnet. Plan an indexer or owner-indexed contract method later.

### Risk: Mainnet Misuse

Mitigation:

Default to testnet. Mark mainnet config as preview or omit it from the first release. Docs should say the first SDK release is for testnet integration.

### Risk: Contract Shape Changes Break SDK

Mitigation:

Add compatibility tests and keep contract method/response assumptions documented.

### Risk: Bigint Serialization Surprises Builders

Mitigation:

Return both raw bigint and formatted strings through `TokenAmount`. Document that raw bigint cannot be JSON serialized directly without conversion.

## Future SDK Roadmap

After v0.1.0:

```txt
0.2.0: React hooks package or examples
0.3.0: Additional wallet signer helpers
0.4.0: Indexer-backed portfolio discovery
0.5.0: Mainnet-ready config and safety checks
0.6.0: Advanced market flows, LP helpers, YT route execution
1.0.0: Stable public API after real builder feedback
```

Possible future packages:

```txt
@spield/sdk
@spield/react
@spield/examples
```

## Definition of Done

The SDK work is complete when:

```txt
1. A developer can install @spield/sdk from npm.
2. They can create a testnet SpieldClient with no custom contract setup.
3. They can fetch a fixed-rate quote in fewer than 10 lines of code.
4. They can connect/sign with a wallet through a documented signer interface.
5. They can setup PT/YT trustlines and deposit into the fixed-rate vault.
6. They can fetch portfolio, PT/YT positions, fixed receipts, and solvency.
7. They can redeem matured vault receipts or raw PT positions.
8. They can query market information and PT fixed-yield quotes.
9. The example app runs locally and demonstrates the full flow.
10. Tests, docs, changelog, and release notes are complete.
```

## Recommended Execution Order

```txt
1. Create SDK package skeleton.
2. Extract config, amount helpers, errors, and signer interface.
3. Extract low-level Soroban and Horizon clients.
4. Port vault read APIs first.
5. Port protocol/solvency and wrapper read APIs.
6. Port market read APIs.
7. Add write APIs with signer injection.
8. Add portfolio aggregator.
9. Add unit and mocked tests.
10. Add optional testnet integration tests.
11. Write SDK README, changelog, and release notes.
12. Build runnable example app.
13. Run full test/build checklist.
14. Publish `@spield/sdk@0.1.0`.
15. Announce with example repo and developer quick start.
```
