/**
 * @spield/sdk: fixed-rate and yield trading on Spield, on Stellar mainnet and Testnet.
 *
 * Start with `new SpieldClient()` (Testnet) or `new SpieldClient({ network: mainnet() })`, pick a
 * series with `listSeries()` / `series(id)`, then use the series' verbs. Per-contract clients live in
 * `@spield/sdk/advanced`.
 */
export { SpieldClient } from './client';
export type { AllSeriesInfo, ListSeriesFilter, Portfolio, RedeemMaturedResult, RedeemMaturedStep, SeriesReadError, SpieldClientOptions } from './client';
export type { SeriesRegistryOptions, SeriesRegistryStatus } from './registry';

export { DEFAULT_MAINNET_RPC_URL, MAINNET_SERIES, TESTNET_SERIES, customNetwork, defineSeries, mainnet, testnet } from './config';
export type {
  BlendSeriesConfig,
  NetworkEndpoints,
  SeriesConfig,
  SeriesSource,
  SpieldNetwork,
  SpieldNetworkKey,
  UstrySeriesConfig,
} from './config';

export type {
  ActionPreview,
  ActionResult,
  AmountInput,
  BlendPreviewInputs,
  BlendSeries,
  FixedRateReceipt,
  ProgressCallback,
  PreviewAction,
  PreviewInputs,
  PtBuyQuote,
  SeriesActions,
  SeriesAsset,
  SeriesInfo,
  SeriesPosition,
  SeriesStatus,
  SeriesSummary,
  SpieldSeries,
  SpieldSeriesBase,
  TradeOptions,
  TradeQuote,
  UstryNav,
  UstrySeries,
  WriteOptions,
} from './series/types';

export { FreighterSigner, KeypairSigner, ManualSigner } from './signer';
export type { SpieldSigner } from './signer';

export { fromBaseUnits, toBaseUnits } from './amount';
export type { TokenAmount, TransactionResult } from './types';

export type { SpieldErrorReason } from './errors';
export {
  SpieldConfigurationError,
  SpieldContractError,
  SpieldPartialActionError,
  SpieldRpcError,
  SpieldSdkError,
  SpieldSignerError,
  SpieldValidationError,
} from './errors';
