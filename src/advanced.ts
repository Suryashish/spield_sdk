/**
 * @spield/sdk/advanced: per-contract clients for integrators who need a call the series API does
 * not cover (raw PT/YT minting, LP, keep-alives, protocol health, rate guards).
 *
 * These mirror the contracts one-to-one and do less for you: amounts are in the contract's own
 * units (SR shares, not USDC), there is no automatic trustline, and you wire the deployment
 * yourself with `blendDeployment(network, seriesConfig)`.
 */
export { blendDeployment, builtInSeries, explorerTx, STELLAR_NETWORK_PASSPHRASES } from './config';
export type { BlendDeployment, SpieldNetworkConfig } from './config';
// The hosted series list: the defaults the client uses, and the checks the signing script reuses.
export {
  MAINNET_REGISTRY_KEYS,
  MAINNET_REGISTRY_URL,
  REGISTRY_FORMAT,
  TESTNET_REGISTRY_KEYS,
  TESTNET_REGISTRY_URL,
  defaultRegistryFor,
  fetchSeriesRegistry,
  validateSeriesConfig,
  verifySeriesRegistry,
} from './registry';
export type { SeriesRegistryPayload, SignedSeriesRegistry } from './registry';
export { SorobanClient, DEFAULT_MAX_INCLUSION_FEE, DEFAULT_RPC_CONCURRENCY, DEFAULT_SIMULATION_SOURCE, MIN_INCLUSION_FEE, parseContractError, genericContractError } from './soroban';
export type { ContractErrorResolver, SorobanContext } from './soroban';
export { HorizonClient } from './horizon';
export type { PtTrustlineStatus } from './horizon';
export { assertNonNegativeAmount, assertPositiveAmount, tokenAmount } from './amount';
// The same classes as the root export (one shared chunk), so `instanceof` works across both.
export {
  SpieldConfigurationError, SpieldContractError, SpieldPartialActionError, SpieldRpcError,
  SpieldSdkError, SpieldSignerError, SpieldValidationError,
} from './errors';

export { StandardizedReturnClient, SCALAR_12, SR_LOSS_DUST, fromScalar12 } from './sr';
export type * from './sr';
export { BlendStrategyClient } from './blend-strategy';
export type * from './blend-strategy';
export { YieldEngineClient } from './yield-engine';
export type * from './yield-engine';
export { SrMarketClient, YT_MAX_IN_PAD_BPS, MINIMUM_LIQUIDITY } from './sr-market';
export type * from './sr-market';
export { SrVaultClient } from './sr-vault';
export type * from './sr-vault';
export { SrRouterClient, DEFAULT_ROUTER_SLIPPAGE_BPS } from './sr-router';
export type * from './sr-router';
export { SrTokensClient } from './sr-tokens';
export type * from './sr-tokens';
export { SrProtocolClient } from './sr-protocol';
export type * from './sr-protocol';

// USTRY (tokenized Treasuries) series and market. PT and YT amounts are USD face; deposits and
// payouts are USTRY. No automatic trustline, and no admin, governance or oracle methods.
export { UstrySeriesClient, claimableYield, navPriceUsd, syncMovesFactor } from './ustry/series-client';
export type {
  UstryClaimKind,
  UstryHolding,
  UstryObservation,
  UstrySeriesChainConfig,
  UstrySeriesStatus,
  UstryState,
} from './ustry/series-client';
export { UstryMarketClient } from './ustry/market-client';
export type { UstryLpPosition, UstryMarketReserves } from './ustry/market-client';
export { ustryErrorResolver } from './ustry/errors';
export { USTRY_FACTOR_SCALE, USTRY_PRICE_SCALE, faceToUstry, ustryToFace } from './ustry/math';
