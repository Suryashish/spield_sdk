import type { SeriesSource } from '../config';
import type { SpieldErrorReason, SpieldSdkError } from '../errors';
import type { SpieldSigner } from '../signer';
import type { TokenAmount, TransactionResult } from '../types';

/** Strings and numbers are human amounts (`'10.5'`); a `bigint` is already in base units (7 decimals). */
export type AmountInput = string | number | bigint;

/** The asset a series is denominated in. Every amount you pass to a series is in this asset. */
export type SeriesAsset = 'USDC' | 'USTRY';

export type SeriesStatus = 'live' | 'matured';

/** Static facts about a series, available without a network call. */
export type SeriesSummary = {
  id: string;
  name: string;
  source: SeriesSource;
  asset: SeriesAsset;
  /** Unix seconds. */
  expiry: number;
  maturityDate: Date;
  status: SeriesStatus;
  /** Whole days until maturity, 0 once matured. */
  daysToMaturity: number;
};

/** What a user can do with this series right now. Check before showing a button. */
export type SeriesActions = {
  buyPt: boolean;
  sellPt: boolean;
  buyYt: boolean;
  sellYt: boolean;
  /** PT (plus YT before maturity) back to the asset. */
  redeem: boolean;
  claimYield: boolean;
  /** Blend only: open a fixed-rate vault receipt. Always false for USTRY. */
  fixedRateDeposit: boolean;
};

/** Live market and capacity data for one series. */
export type SeriesInfo = SeriesSummary & {
  /**
   * The fixed APY a PT buyer locks in at the current market price, as a percentage (`4.25` = 4.25%).
   * `null` when the market has no usable liquidity or the series has matured.
   */
  impliedApyPct: number | null;
  /**
   * Price of 1 PT in the series asset. `null` without liquidity. For Blend it approaches 1.0 USDC at
   * maturity. USTRY PT is a claim on $1 of USD face, so it approaches 1 / NAV USTRY instead.
   */
  ptPrice: number | null;
  /** Pool depth in the series asset. */
  liquidity: TokenAmount;
  /** Assets held by the series, in the series asset. */
  tvl: TokenAmount;
  /** `null` when the series has no deposit cap. */
  depositCap: TokenAmount | null;
  depositHeadroom: TokenAmount | null;
  /** Blend only: the vault's guaranteed rate for new receipts, as a percentage. `null` for USTRY. */
  fixedRateVaultPct: number | null;
  paused: boolean;
  actions: SeriesActions;
  /** Plain-English reasons an action is unavailable (stale NAV feed, cap reached, empty pool...). */
  warnings: string[];
};

/** A Blend fixed-rate vault receipt: principal in, a guaranteed payout at maturity. */
export type FixedRateReceipt = {
  receiptId: number;
  principal: TokenAmount;
  /** Payout at maturity (after any recognized loss haircut). */
  payout: TokenAmount;
  ratePct: number;
  /** Still owed by the vault. */
  remaining: TokenAmount;
  open: boolean;
  /** True once the vault has matured and this receipt can be redeemed. */
  redeemable: boolean;
};

/** One wallet's holdings in one series, valued in the series asset. */
export type SeriesPosition = {
  seriesId: string;
  owner: string;
  asset: SeriesAsset;
  /** Wallet balance of the series asset (USDC or USTRY). */
  assetBalance: TokenAmount;
  pt: TokenAmount;
  yt: TokenAmount;
  /**
   * Yield a claim would pay from the series' stored state, in the series asset, with no sync first.
   * On USTRY this is lower than `claimableYieldAfterSync` while the series is behind its NAV feed.
   * `estimatedValue` and `redeemable` use this same stored basis.
   */
  claimableYield: TokenAmount;
  /**
   * USTRY only (absent on Blend series, and when the series status could not be read): the yield
   * `claimYield()` actually pays, because it runs a `sync` first that folds in every published NAV
   * sample. Equal to `claimableYield` when the series is synced or finalized. The total value
   * (`estimatedValue`) is roughly the same on either basis: a sync moves value from PT to yield.
   */
  claimableYieldAfterSync?: TokenAmount;
  /** Liquidity-provider position, `null` when the wallet holds no LP shares. */
  lp: { shares: TokenAmount; value: TokenAmount } | null;
  /** Blend only; `[]` for USTRY. */
  fixedRateReceipts: FixedRateReceipt[];
  /** What `redeem()` with no amount would pay right now, in the series asset. */
  redeemable: TokenAmount;
  /** Mark-to-market of PT, YT, claimable yield, LP and open receipts (excludes `assetBalance`). */
  estimatedValue: TokenAmount;
  /** True if a trustline must be added before this wallet can receive PT or the asset. */
  needsTrustline: boolean;
  /** True when the wallet holds nothing in this series (ignores `assetBalance`). */
  isEmpty: boolean;
};

export type PtBuyQuote = {
  amountIn: TokenAmount;
  ptOut: TokenAmount;
  /**
   * What the PT pays if held to maturity, in the series asset. Blend PT redeems 1:1 for USDC. USTRY
   * PT is USD face, so this is valued at today's NAV; the USTRY actually paid falls slightly if NAV rises.
   * It is a USTRY amount, so its dollar value equals the face only if NAV is not below its high-water
   * mark at maturity; after a drawdown the same USTRY is worth fewer dollars.
   */
  payoutAtMaturity: TokenAmount;
  /**
   * The fixed APY this purchase locks in (in USD terms for USTRY), net of price impact, as a percentage.
   * For USTRY the dollar rate holds assuming NAV is not below its high-water mark at maturity, since PT
   * pays a USTRY amount; a drawdown at maturity pays fewer dollars than this rate implies.
   */
  fixedApyPct: number;
};

export type TradeQuote = {
  amountIn: TokenAmount;
  amountOut: TokenAmount;
};

/**
 * Every write resolves once the network confirms it. Multi-step actions (an automatic trustline,
 * a two-transaction YT trade) list each confirmed transaction in `steps`; `hash` and `explorerUrl`
 * are the final one.
 */
export type ActionResult = TransactionResult & { steps: TransactionResult[] };

/** Called before each signature of a multi-step action: `('trustline', 1, 2)`, `('buy', 2, 2)`. */
export type ProgressCallback = (step: string, index: number, total: number) => void;

export type WriteOptions = {
  /** Overrides the client's signer for this call. */
  signer?: SpieldSigner;
  /** Called before each wallet signature. */
  onProgress?: ProgressCallback;
};

export type TradeOptions = WriteOptions & {
  /** Maximum slippage in basis points. Default 100 (1%). */
  slippageBps?: number;
};

/**
 * What `preview()` found, without signing or sending anything. When `ok`, the action passed every
 * check the SDK makes and would ask for `signatures` signatures, one per entry in `steps`. When not,
 * `reason` and `message` are what the action itself would have thrown.
 */
export type ActionPreview = {
  ok: boolean;
  /** Signing steps in order, e.g. `['trustline', 'buy']` or `['wrap', 'buy']`. */
  steps: string[];
  signatures: number;
  /**
   * True when the first transaction is a contract call and the network simulated it successfully.
   * False when the first step is a trustline (the contract call depends on it, so it cannot be
   * simulated yet) or when the preview failed.
   */
  simulated: boolean;
  reason?: SpieldErrorReason;
  message?: string;
  error?: SpieldSdkError;
};

/** Inputs `preview(action, input)` takes: the action's own input, without signer or onProgress. */
export type PreviewInputs = {
  buyPt: { amount: AmountInput; minPtOut?: AmountInput; slippageBps?: number };
  sellPt: { pt: AmountInput; minAmountOut?: AmountInput; slippageBps?: number };
  buyYt: { yt: AmountInput; maxAmountIn?: AmountInput; slippageBps?: number };
  sellYt: { yt: AmountInput; minAmountOut?: AmountInput; slippageBps?: number };
  redeem: { pt?: AmountInput; slippageBps?: number };
  claimYield: { slippageBps?: number };
};
/** Blend series can also preview the fixed-rate vault; on a USTRY series these return `ok: false`. */
export type BlendPreviewInputs = PreviewInputs & {
  'fixedRate.deposit': { amount: AmountInput };
  'fixedRate.redeem': { receiptId: number };
};
export type PreviewAction = keyof BlendPreviewInputs;

/**
 * One series, Blend or USTRY, with the same verbs. Get one from `client.series(id)`.
 *
 * Asset amounts (`amount`, `amountIn`, `amountOut`) are in the series asset: USDC for Blend series,
 * USTRY for USTRY series. PT and YT amounts are token units; on USTRY one PT or YT is $1 of USD face.
 */
export interface SpieldSeriesBase extends SeriesSummary {
  /** Refresh the static summary (status and days to maturity move with the clock). */
  summary(): SeriesSummary;
  getInfo(): Promise<SeriesInfo>;
  /** Defaults to the signer's address. */
  getPosition(input?: { owner?: string }): Promise<SeriesPosition>;
  /** Add any trustline this series needs. Resolves to `null` when nothing was missing. Writes call this for you. */
  ensureTrustlines(input?: { signer?: SpieldSigner }): Promise<TransactionResult | null>;

  /** Lock a fixed rate: spend `amount` of the asset on PT. */
  quoteBuyPt(input: { amount: AmountInput }): Promise<PtBuyQuote>;
  buyPt(input: { amount: AmountInput; minPtOut?: AmountInput } & TradeOptions): Promise<ActionResult>;

  /** Exit a fixed-rate position before maturity. */
  quoteSellPt(input: { pt: AmountInput }): Promise<TradeQuote>;
  sellPt(input: { pt: AmountInput; minAmountOut?: AmountInput } & TradeOptions): Promise<ActionResult>;

  /** Go long yield: buy exactly `yt` YT. `amountIn` of the quote is the all-in cost in the asset. */
  quoteBuyYt(input: { yt: AmountInput }): Promise<TradeQuote>;
  buyYt(input: { yt: AmountInput; maxAmountIn?: AmountInput } & TradeOptions): Promise<ActionResult>;

  quoteSellYt(input: { yt: AmountInput }): Promise<TradeQuote>;
  sellYt(input: { yt: AmountInput; minAmountOut?: AmountInput } & TradeOptions): Promise<ActionResult>;

  /**
   * Turn PT back into the asset. After maturity PT alone redeems; before maturity it needs an equal
   * amount of YT (PT + YT = the underlying). `pt` defaults to everything redeemable.
   */
  redeem(input?: { pt?: AmountInput } & TradeOptions): Promise<ActionResult>;

  /** Collect accrued YT yield, paid in the series asset. */
  claimYield(input?: TradeOptions): Promise<ActionResult>;

  /**
   * Dry-run an action: every check it makes plus the network simulation of its first transaction,
   * stopping where a wallet would be asked to sign. Nothing is signed or sent. Use it to enable a
   * button, explain why it is disabled, or show "2 signatures needed" before the user clicks.
   * `owner` defaults to the signer's address.
   */
  preview<A extends PreviewAction>(action: A, input?: BlendPreviewInputs[A], options?: { owner?: string }): Promise<ActionPreview>;
}

export interface BlendSeries extends SpieldSeriesBase {
  readonly source: 'blend';
  readonly asset: 'USDC';
  /** The fixed-rate vault: deposit USDC, receive a guaranteed payout at maturity. No PT trustline needed. */
  readonly fixedRate: {
    quote(input: { amount: AmountInput }): Promise<{ amountIn: TokenAmount; payout: TokenAmount; ratePct: number }>;
    deposit(input: { amount: AmountInput } & WriteOptions): Promise<ActionResult>;
    /** Redeem a matured receipt. Large receipts may pay across several calls; check `remaining`. */
    redeem(input: { receiptId: number } & WriteOptions): Promise<ActionResult>;
  };
}

/** The NAV feed a USTRY series prices new deposits with. */
export type UstryNav = { priceUsd: number; updatedAt: Date; fresh: boolean; maxAgeSeconds: number };

export interface UstrySeries extends SpieldSeriesBase {
  readonly source: 'ustry';
  readonly asset: 'USTRY';
  /** The NAV feed status. New deposits (and therefore PT/YT buys that mint) need a fresh price. */
  getNav(): Promise<UstryNav>;
}

export type SpieldSeries = BlendSeries | UstrySeries;
