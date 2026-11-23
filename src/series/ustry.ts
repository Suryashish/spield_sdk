import { dispatchPreview, previewAction } from './preview';
import { ustryClassifier } from '../error-reasons';
import { ownerOrSigner, pinSigner } from '../internal';
import { assertNonNegativeAmount, assertPositiveAmount, fromBaseUnits, tokenAmount } from '../amount';
import type { SpieldNetwork, UstrySeriesConfig } from '../config';
import { SpieldConfigurationError, SpieldRpcError, SpieldSignerError, SpieldValidationError } from '../errors';
import { signerAddress } from '../internal';
import type { SpieldSigner } from '../signer';
import { SorobanClient } from '../soroban';
import {
  ensureTrustlines as ensureClassicTrustlines,
  missingTrustlines,
  type ClassicAsset,
} from '../trustline';
import type { TokenAmount, TransactionResult } from '../types';
import { ustryErrorResolver } from '../ustry/errors';
import { UstryMarketClient } from '../ustry/market-client';
import {
  USTRY_FACTOR_SCALE,
  assertSlippageBps,
  faceToUstry,
  minBig,
  ptValueUstry,
  slippageCeiling,
  slippageFloor,
  ytValueUstry,
} from '../ustry/math';
import {
  UstrySeriesClient,
  claimableYield,
  navPriceUsd,
  syncMovesFactor,
  type UstrySeriesChainConfig,
  type UstrySeriesStatus,
  type UstryState,
} from '../ustry/series-client';
import { runSteps, withTrustline, type ActionStep } from './actions';
import { summarize, type SeriesContext } from './context';
import type {
  ActionPreview,
  ActionResult,
  AmountInput,
  BlendPreviewInputs,
  PreviewAction,
  PtBuyQuote,
  SeriesActions,
  SeriesInfo,
  SeriesPosition,
  SeriesSummary,
  TradeOptions,
  TradeQuote,
  UstrySeries,
} from './types';

const YEAR_SECS = 365 * 24 * 3600;
/** `fixedApyPct` is clamped here: a quote seconds before expiry would otherwise annualize to infinity. */
const MAX_APY_PCT = 1e9;

/**
 * Test seams. Not part of the public API: `createUstrySeries(config, ctx)` is what the client calls.
 * A `SorobanClient`-shaped fake, a clock and the classic-trustline functions can be swapped in.
 */
export type UstryInternals = {
  soroban?: SorobanClient;
  /** Unix seconds. Defaults to the wall clock. */
  now?: () => number;
  trustlines?: {
    missing: (network: SpieldNetwork, owner: string, assets: ClassicAsset[]) => Promise<ClassicAsset[]>;
    ensure: (
      network: SpieldNetwork,
      owner: string,
      assets: ClassicAsset[],
      signer?: SpieldSigner,
    ) => Promise<TransactionResult | null>;
  };
};

const ok = <T>(r: PromiseSettledResult<T> | undefined): T | undefined =>
  r && r.status === 'fulfilled' ? r.value : undefined;
const reason = (r: PromiseSettledResult<unknown>): string =>
  r.status === 'rejected' ? (r.reason instanceof Error ? r.reason.message : String(r.reason)) : '';

const room = (cap: bigint, used: bigint): bigint => (cap > used ? cap - used : 0n);

/**
 * Room left for minting PT and YT (`split`, `deposit_split` and every YT buy), in USTRY base units.
 * A series with a split cap limits `backing` alone. An older series has one cap over `receipts +
 * backing` for every entry.
 */
const splitHeadroomOf = (cfg: UstrySeriesChainConfig, state: UstryState): bigint =>
  cfg.splitCap
    ? room(cfg.splitCap.raw, state.backing.raw)
    : room(cfg.cap.raw, state.receipts.raw + state.backing.raw);

/**
 * Room left for a plain `deposit` (unsplit receipts), in USTRY base units. A series with a split cap
 * limits `receipts` alone. An older series uses the one cap over `receipts + backing`. The high-level
 * handle never makes a plain deposit, so this is for callers of the low-level client.
 */
export const receiptHeadroomOf = (cfg: UstrySeriesChainConfig, state: UstryState): bigint =>
  cfg.splitCap ? room(cfg.cap.raw, state.receipts.raw) : room(cfg.cap.raw, state.receipts.raw + state.backing.raw);

const hours = (secs: number) => {
  const h = secs / 3600;
  return h >= 48 ? `${Math.round(h / 24)} days` : `${h < 10 ? h.toFixed(1) : Math.round(h)} hours`;
};
const dateOf = (secs: number) => new Date(secs * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/**
 * Why `split` (and therefore buying YT) is closed right now, or `null` when it is open. Mirrors the
 * checks in `status().entry_open` (ustry-series lib.rs:689) so the SDK never contradicts the contract.
 */
const entryClosedReason = (
  status: UstrySeriesStatus,
  cfg: UstrySeriesChainConfig | undefined,
  headroom: bigint | null,
  now: number,
): string | null => {
  if (!status.oracleOk) {
    return 'The NAV feed cannot be read right now, so buying YT (which mints new PT and YT) is closed. PT trades, YT sales, redemptions and claims do not need it.';
  }
  if (!status.fresh) {
    const age = Math.max(0, now - status.state.lastObservation.timestamp);
    const limit = cfg ? ` (the series accepts at most ${hours(cfg.maxAge)})` : '';
    return `The NAV is stale: the last price is ${hours(age)} old${limit}, so buying YT (which mints new PT and YT) is closed until a fresh price is published. PT trades, YT sales, redemptions and claims do not need it.`;
  }
  if (cfg?.paused) return 'The series is paused for new deposits, so buying YT is closed. Exits still work.';
  if (status.state.lastObservation.price < status.state.highWater) {
    return 'NAV is below its previous high, so the series is not minting new YT. PT trades and YT sales still work.';
  }
  if (headroom !== null && headroom <= 0n) {
    return cfg?.splitCap
      ? 'The series split cap is reached, so no new PT or YT can be minted.'
      : 'The series deposit cap is reached, so no new YT can be minted.';
  }
  if (!status.entryOpen) return 'The series is not accepting new deposits right now, so buying YT is closed.';
  return null;
};

/** Sync before a grace-path finalize from this long before the boundary (see `redeem`). */
const GRACE_SYNC_MARGIN_SECS = 3_600;

class UstrySeriesHandle implements UstrySeries {
  private readonly soroban: SorobanClient;
  private readonly series: UstrySeriesClient;
  private readonly market?: UstryMarketClient;
  private readonly decimals: number;
  private readonly now: () => number;
  private readonly trustlines: NonNullable<UstryInternals['trustlines']>;
  private trustlineAsset?: Promise<ClassicAsset>;

  constructor(
    private readonly config: UstrySeriesConfig,
    private readonly ctx: SeriesContext,
    internals: UstryInternals = {},
  ) {
    this.soroban =
      internals.soroban ??
      new SorobanClient({
        network: ctx.network,
        resolveError: ustryErrorResolver(config),
        classifyError: ustryClassifier(config.contracts),
        signer: ctx.signer,
        simulationSource: ctx.simulationSource,
        confirmationTimeoutMs: ctx.confirmationTimeoutMs,
        rpcTimeoutMs: ctx.rpcTimeoutMs,
        confirmationPollIntervalMs: ctx.confirmationPollIntervalMs,
        inclusionFee: ctx.inclusionFee,
        maxInclusionFee: ctx.maxInclusionFee,
        rpcConcurrency: ctx.rpcConcurrency,
      });
    this.decimals = config.decimals ?? 7;
    this.series = new UstrySeriesClient(config, this.soroban, ctx.signer);
    this.market = config.contracts.market ? new UstryMarketClient(config, this.soroban, ctx.signer) : undefined;
    this.now = internals.now ?? (() => Math.floor(Date.now() / 1000));
    this.trustlines = internals.trustlines ?? { missing: missingTrustlines, ensure: ensureClassicTrustlines };
  }

  // ------------------------------------------------------------------ summary (live getters)

  get id() { return this.config.id; }
  get name() { return this.config.name; }
  get source() { return 'ustry' as const; }
  get asset() { return 'USTRY' as const; }
  get expiry() { return this.config.expiry; }
  get maturityDate() { return new Date(this.config.expiry * 1000); }
  get status() { return this.summary().status; }
  get daysToMaturity() { return this.summary().daysToMaturity; }

  summary(): SeriesSummary {
    return summarize(this.config, this.now());
  }

  // ------------------------------------------------------------------ helpers

  private amount(raw: bigint, symbol: string): TokenAmount {
    return tokenAmount(raw, symbol, this.decimals);
  }

  private parse(value: AmountInput): bigint {
    return assertPositiveAmount(value, this.decimals);
  }

  private async signerOf(input?: { signer?: SpieldSigner }) {
    const signer = input?.signer ?? this.ctx.signer;
    const owner = await signerAddress(signer);
    return { signer: pinSigner(signer!, owner), owner };
  }

  private requireMarket(): UstryMarketClient {
    if (!this.market) {
      throw new SpieldConfigurationError(`${this.config.name} has no PT/USTRY market, so PT and YT cannot be traded.`);
    }
    return this.market;
  }

  private requireLive(action: string) {
    if (this.now() >= this.config.expiry) {
      throw new SpieldValidationError(
        `${this.config.name} matured on ${dateOf(this.config.expiry)}, so ${action} is closed. Use redeem() to turn PT back into USTRY.`,
        undefined,
        'series_matured',
      );
    }
  }

  private async resolveTrustlineAsset(): Promise<ClassicAsset> {
    const configured = this.config.assetTrustline;
    if (configured.issuer) return configured;
    // A custom series may leave the issuer blank; the asset contract's name() is `CODE:ISSUER`.
    this.trustlineAsset ??= this.soroban.read<string>(this.config.contracts.asset, 'name').then((name) => {
      const [code, issuer] = String(name).split(':');
      if (!code || !issuer) throw new SpieldConfigurationError(`Cannot read the USTRY issuer from asset name "${name}".`);
      return { code, issuer };
    });
    return this.trustlineAsset;
  }

  private async needsTrustline(owner: string): Promise<boolean> {
    const asset = await this.resolveTrustlineAsset();
    return (await this.trustlines.missing(this.ctx.network, owner, [asset])).length > 0;
  }

  async ensureTrustlines(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult | null> {
    const { signer, owner } = await this.signerOf(input);
    return this.trustlines.ensure(this.ctx.network, owner, [await this.resolveTrustlineAsset()], signer);
  }

  /** Prepend a trustline step when the wallet is about to receive USTRY and lacks the trustline. */
  private async payoutSteps(owner: string, signer: SpieldSigner | undefined, steps: ActionStep[]) {
    return withTrustline(await this.needsTrustline(owner), () => this.ensureTrustlines({ signer }), steps);
  }

  /** What the real entry point would pay, falling back to the quote when it cannot be simulated. */
  private async executable(simulated: Promise<bigint | null>, quoted: bigint): Promise<bigint> {
    const sim = await simulated.catch(() => null);
    return sim !== null && sim > 0n ? sim : quoted;
  }

  private async walletUstry(owner: string): Promise<bigint> {
    try {
      return (await this.series.getAssetBalance(owner)).raw;
    } catch (err) {
      // The asset contract refuses a balance read without a trustline: that is a zero balance.
      // Anything else (RPC trouble) is rethrown rather than shown as an empty wallet.
      const raw = err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : String(err);
      if (/Error\(Contract, #13\)|trustline/i.test(raw)) return 0n;
      throw err;
    }
  }

  // ------------------------------------------------------------------ NAV

  async preview<A extends PreviewAction>(action: A, input?: BlendPreviewInputs[A], options: { owner?: string } = {}): Promise<ActionPreview> {
    return previewAction(() => ownerOrSigner(options.owner, this.ctx.signer), (signer, onProgress) =>
      dispatchPreview(this as unknown as Record<string, unknown>, action, input, signer, onProgress));
  }

  async getNav() {
    const [status, cfg] = await Promise.all([this.series.getStatus(), this.series.getConfig()]);
    const obs = status.state.lastObservation;
    return {
      priceUsd: navPriceUsd(obs.price),
      updatedAt: new Date(obs.timestamp * 1000),
      fresh: status.fresh,
      maxAgeSeconds: cfg.maxAge,
    };
  }

  // ------------------------------------------------------------------ info

  async getInfo(): Promise<SeriesInfo> {
    const m = this.market;
    const now = this.now();
    const [cfgR, statusR, custodyR, reservesR, priceR, apyR, ytOpenR, poolCustodyR, mPausedR] = await Promise.allSettled([
      this.series.getConfig(),
      this.series.getStatus(),
      this.series.getCustody(),
      m?.getReserves(),
      m?.getPtPrice(),
      m?.getImpliedApyPct(),
      m?.isYtEntryOpen(),
      m?.isCustodyOk(),
      m?.isPaused(),
    ]);
    // An unreachable RPC fails every read: report that, rather than an empty series that looks healthy.
    if (cfgR.status === 'rejected' && statusR.status === 'rejected' && statusR.reason instanceof SpieldRpcError) throw statusR.reason;
    const cfg = ok(cfgR);
    const status = ok(statusR);
    const state = status?.state;
    const reserves = ok(reservesR);
    const factor = state?.factor ?? 0n;
    const ptPrice12 = ok(priceR)?.raw ?? 0n;
    const matured = now >= (cfg?.expiry ?? this.config.expiry);
    const finalized = Boolean(state?.finalized);

    const outstanding = state ? state.receipts.raw + state.backing.raw : 0n;
    const held = ok(custodyR)?.raw;
    const frozen = state !== undefined && held !== undefined && held < outstanding;
    const headroom = cfg && state ? splitHeadroomOf(cfg, state) : null;

    const depositCap = cfg ? (cfg.splitCap ?? cfg.cap) : undefined;
    const marketPaused = ok(mPausedR) ?? false;
    const poolCustodyOk = ok(poolCustodyR) ?? true;
    const hasPool = Boolean(reserves && reserves.ptReserve.raw > 0n && reserves.assetReserve.raw > 0n);
    const tradable = Boolean(m) && !matured && hasPool && !marketPaused && poolCustodyOk && ptPrice12 > 0n;
    const sellYt = tradable && !frozen && !finalized;
    const closedReason = !matured && status ? entryClosedReason(status, cfg, headroom, now) : null;
    const buyYt = sellYt && (ok(ytOpenR) ?? false) && closedReason === null;

    const actions: SeriesActions = {
      buyPt: tradable,
      sellPt: tradable,
      buyYt,
      sellYt,
      redeem: !frozen && (matured ? finalized || Boolean(status?.finalizable) : true),
      claimYield: !frozen,
      fixedRateDeposit: false,
    };

    const warnings: string[] = [];
    const failed = (label: string, r: PromiseSettledResult<unknown>) => {
      if (r.status === 'rejected') warnings.push(`Could not read ${label}: ${reason(r)}`);
    };
    failed('the series config', cfgR);
    failed('the series status', statusR);
    failed('the series custody balance', custodyR);
    if (!m) {
      warnings.push('This series has no PT/USTRY market, so PT and YT cannot be traded here.');
    } else {
      failed('the market reserves', reservesR);
      failed('the market PT price', priceR);
      if (reservesR.status === 'fulfilled' && !hasPool) warnings.push('The market pool is empty, so there is no price to trade at.');
      if (marketPaused) warnings.push('The market is paused: trading is closed. Liquidity can still be withdrawn.');
      if (!poolCustodyOk) {
        warnings.push('The pool holds less than its recorded reserves (likely an issuer clawback). Trading is frozen; liquidity withdrawals are paid pro-rata from what is held.');
      }
    }
    if (frozen && held !== undefined) {
      warnings.push(
        `The series holds ${fromBaseUnits(outstanding - held, this.decimals)} USTRY less than it owes (likely an issuer clawback). Redeeming, claiming and selling YT are frozen until it is restored.`,
      );
    }
    if (matured && !finalized && status) {
      warnings.push(
        status.finalizable
          ? 'This series has matured. The first redeem() also finalizes it.'
          : `This series has matured but is not finalized: it needs a NAV sample published after expiry, or the grace period to end${cfg ? ` (${dateOf(cfg.expiry + cfg.grace)})` : ''}, after which anyone can finalize it and redeem() does that for you. PT redeems after that.`,
      );
    }
    if (matured && finalized) warnings.push('This series has matured. Redeem PT for USTRY and claim any yield.');
    if (closedReason && m) warnings.push(closedReason);
    if (status && !status.synced && !finalized) {
      warnings.push('The NAV feed has published prices the series has not folded in yet. Claimable yield rises after the next trade or sync.');
    }

    const hasPrice = ptPrice12 > 0n && factor > 0n;
    const pool = reserves
      ? reserves.assetReserve.raw + (factor > 0n ? ptValueUstry(reserves.ptReserve.raw, factor, ptPrice12) : 0n)
      : 0n;

    return {
      ...this.summary(),
      impliedApyPct: matured || !hasPool ? null : (ok(apyR) ?? null),
      // USTRY per PT. PT is USD face, so this approaches 1 / NAV at maturity, not 1.0.
      ptPrice: hasPrice ? (Number(ptPrice12) / 1e12) * (Number(factor) / Number(USTRY_FACTOR_SCALE)) : null,
      liquidity: this.amount(pool, 'USTRY'),
      tvl: this.amount(outstanding, 'USTRY'),
      // The cap that gates this handle's entry path: buying YT mints through `deposit_split`, so it is
      // the split cap (the one cap over receipts + backing on an older series). A zero or i128-max
      // cap means uncapped, reported as null like Blend series. `depositHeadroom` is room under it.
      depositCap: depositCap && depositCap.raw > 0n && depositCap.raw < (1n << 127n) - 1n ? depositCap : null,
      depositHeadroom: headroom === null ? null : this.amount(headroom, 'USTRY'),
      fixedRateVaultPct: null,
      paused: Boolean(cfg?.paused) || marketPaused,
      actions,
      warnings,
    };
  }

  // ------------------------------------------------------------------ position

  async getPosition(input: { owner?: string } = {}): Promise<SeriesPosition> {
    const owner = await ownerOrSigner(input.owner, this.ctx.signer);
    const m = this.market;
    const now = this.now();
    const [holding, state] = await Promise.all([this.series.getHolding(owner), this.series.getState()]);
    const [statusR, balanceR, lpR, priceR, trustR] = await Promise.allSettled([
      this.series.getStatus(),
      this.series.getAssetBalance(owner),
      m?.getLpPosition(owner),
      m?.getPtPrice(),
      this.needsTrustline(owner),
    ]);
    const status = ok(statusR);
    const factor = state.factor;
    const matured = now >= this.config.expiry;
    const settled = matured || state.finalized;
    const ptPrice12 = ok(priceR)?.raw ?? 0n;
    const claimable = claimableYield(holding, state);
    // What claimYield() pays: it syncs first, so it reads the status' simulated fold, not the stored state.
    const claimableAfterSync = status ? claimableYield(holding, status.state) : undefined;

    const pt = holding.pt.raw;
    const yt = holding.yt.raw;
    const receipts = holding.receipt.raw;
    // redeem() with no amount: PT + YT pairs before maturity, PT after it (once finalizable).
    const redeemFace = matured ? (state.finalized || status?.finalizable ? pt : 0n) : minBig(pt, yt);
    const redeemable = faceToUstry(redeemFace, factor) + receipts;

    const lpRaw = ok(lpR);
    const lp =
      lpRaw && lpRaw.shares.raw > 0n
        ? {
            shares: lpRaw.shares,
            value: this.amount(
              lpRaw.asset.raw + (settled ? faceToUstry(lpRaw.pt.raw, factor) : ptValueUstry(lpRaw.pt.raw, factor, ptPrice12)),
              'USTRY',
            ),
          }
        : null;

    const ptValue = settled ? faceToUstry(pt, factor) : ptValueUstry(pt, factor, ptPrice12);
    const ytValue = settled ? 0n : ytValueUstry(yt, factor, ptPrice12);
    const estimated = ptValue + ytValue + claimable + (lp?.value.raw ?? 0n) + receipts;

    return {
      seriesId: this.config.id,
      owner,
      asset: 'USTRY',
      assetBalance: ok(balanceR) ?? this.amount(0n, 'USTRY'),
      pt: holding.pt,
      yt: holding.yt,
      claimableYield: this.amount(claimable, 'USTRY'),
      ...(claimableAfterSync === undefined ? {} : { claimableYieldAfterSync: this.amount(claimableAfterSync, 'USTRY') }),
      lp,
      fixedRateReceipts: [],
      redeemable: this.amount(redeemable, 'USTRY'),
      estimatedValue: this.amount(estimated, 'USTRY'),
      needsTrustline: trustR.status === 'fulfilled' ? trustR.value : true,
      isEmpty: pt === 0n && yt === 0n && receipts === 0n && claimable === 0n && lp === null,
    };
  }

  // ------------------------------------------------------------------ quotes

  /**
   * `payoutAtMaturity` is in USTRY at today's high-water NAV: PT is a claim on USD face, so the USTRY
   * it finally pays is `face / NAV at maturity`, a little less if NAV rises first. `fixedApyPct` is the
   * USD-terms rate this purchase locks in (the same number either way): the buyer pays `amountIn`
   * USTRY (worth `amountIn * NAV` dollars) for `ptOut` dollars of face at maturity. The dollar rate
   * holds assuming NAV is not below its high-water mark at maturity, because PT pays a USTRY amount;
   * after a drawdown that USTRY is worth fewer dollars.
   */
  async quoteBuyPt(input: { amount: AmountInput }): Promise<PtBuyQuote> {
    const amountIn = this.parse(input.amount);
    const market = this.requireMarket();
    this.requireLive('PT trading');
    const [ptOut, state] = await Promise.all([market.quoteBuyPt(amountIn), this.series.getState()]);
    if (ptOut.raw <= 0n) throw new SpieldValidationError('No quote: the pool cannot fill this size right now.', undefined, 'no_liquidity');
    const payout = faceToUstry(ptOut.raw, state.factor);
    const secondsLeft = Math.max(1, this.config.expiry - this.now());
    const apy = (Math.pow(Number(payout) / Number(amountIn), YEAR_SECS / secondsLeft) - 1) * 100;
    return {
      amountIn: this.amount(amountIn, 'USTRY'),
      ptOut,
      payoutAtMaturity: this.amount(payout, 'USTRY'),
      fixedApyPct: Number.isFinite(apy) ? Math.min(apy, MAX_APY_PCT) : MAX_APY_PCT,
    };
  }

  async quoteSellPt(input: { pt: AmountInput }): Promise<TradeQuote> {
    const ptIn = this.parse(input.pt);
    const market = this.requireMarket();
    this.requireLive('selling PT');
    const out = await market.quoteSellPt(ptIn);
    if (out.raw <= 0n) throw new SpieldValidationError('No quote: the pool cannot fill this size right now.', undefined, 'no_liquidity');
    return { amountIn: this.amount(ptIn, 'PT'), amountOut: out };
  }

  /** `amountIn` is the all-in cost in USTRY; `amountOut` is the YT delivered (at least `yt`). */
  async quoteBuyYt(input: { yt: AmountInput }): Promise<TradeQuote> {
    const yt = this.parse(input.yt);
    const market = this.requireMarket();
    this.requireLive('buying YT');
    const [cost, face] = await Promise.all([
      market.quoteBuyYt(yt),
      market.quoteBuyYtFace(yt).catch(() => this.amount(yt, 'YT')),
    ]);
    if (cost.raw <= 0n) throw new SpieldValidationError('No quote: the pool cannot fill this size right now.', undefined, 'no_liquidity');
    return { amountIn: cost, amountOut: face.raw > 0n ? face : this.amount(yt, 'YT') };
  }

  async quoteSellYt(input: { yt: AmountInput }): Promise<TradeQuote> {
    const ytIn = this.parse(input.yt);
    const market = this.requireMarket();
    this.requireLive('selling YT');
    const out = await market.quoteSellYt(ytIn);
    if (out.raw <= 0n) throw new SpieldValidationError('No quote: the pool cannot fill this size right now.', undefined, 'no_liquidity');
    return { amountIn: this.amount(ytIn, 'YT'), amountOut: out };
  }

  // ------------------------------------------------------------------ trades

  async buyPt(input: { amount: AmountInput; minPtOut?: AmountInput } & TradeOptions): Promise<ActionResult> {
    const bps = assertSlippageBps(input.slippageBps ?? 100);
    const amountIn = this.parse(input.amount);
    const explicitMin = input.minPtOut === undefined ? undefined : assertNonNegativeAmount(input.minPtOut, this.decimals);
    const market = this.requireMarket();
    this.requireLive('PT trading');
    const { signer, owner } = await this.signerOf(input);
    await this.assertWalletHolds(owner, amountIn, 'buy PT');

    // Quote even with an explicit floor, so a floor above the price is refused with an accurate reason.
    const quoted = (await market.quoteBuyPt(amountIn)).raw;
    if (quoted <= 0n) throw new SpieldValidationError('No quote: the pool cannot fill this size right now.', undefined, 'no_liquidity');
    if (explicitMin !== undefined && explicitMin > quoted) {
      throw new SpieldValidationError(`minPtOut is above the ${fromBaseUnits(quoted, this.decimals)} PT the pool gives for that amount right now.`, undefined, 'slippage');
    }
    const minOut = explicitMin ?? slippageFloor(await this.executable(market.simulateBuyPt(owner, amountIn), quoted), bps);
    return runSteps(
      [{ name: 'buy', run: () => market.swapExactAssetForPt({ assetIn: amountIn, minPtOut: minOut, signer }) }],
      input.onProgress,
    );
  }

  async sellPt(input: { pt: AmountInput; minAmountOut?: AmountInput } & TradeOptions): Promise<ActionResult> {
    const bps = assertSlippageBps(input.slippageBps ?? 100);
    const ptIn = this.parse(input.pt);
    const explicitMin = input.minAmountOut === undefined ? undefined : assertNonNegativeAmount(input.minAmountOut, this.decimals);
    const market = this.requireMarket();
    this.requireLive('selling PT');
    const { signer, owner } = await this.signerOf(input);
    await this.assertHoldsClaim(owner, 'pt', ptIn);

    // Quote even with an explicit floor: refusing here beats failing after a trustline step.
    const quoted = (await market.quoteSellPt(ptIn)).raw;
    if (quoted <= 0n) throw new SpieldValidationError('No quote: the pool cannot fill this size right now.', undefined, 'no_liquidity');
    if (explicitMin !== undefined && explicitMin > quoted) {
      throw new SpieldValidationError(`minAmountOut is above the ${fromBaseUnits(quoted, this.decimals)} USTRY the pool pays for that PT right now.`, undefined, 'slippage');
    }
    const minOut = explicitMin ?? slippageFloor(await this.executable(market.simulateSellPt(owner, ptIn), quoted), bps);
    const steps = await this.payoutSteps(owner, signer, [
      { name: 'sell', run: () => market.swapExactPtForAsset({ ptIn, minAssetOut: minOut, signer }) },
    ]);
    return runSteps(steps, input.onProgress);
  }

  async buyYt(input: { yt: AmountInput; maxAmountIn?: AmountInput } & TradeOptions): Promise<ActionResult> {
    const bps = assertSlippageBps(input.slippageBps ?? 100);
    const yt = this.parse(input.yt);
    const explicitMax = input.maxAmountIn === undefined ? undefined : assertPositiveAmount(input.maxAmountIn, this.decimals);
    const market = this.requireMarket();
    this.requireLive('buying YT');
    const { signer, owner } = await this.signerOf(input);
    await this.assertYtEntryOpen(market);

    const quoted = (await market.quoteBuyYt(yt)).raw;
    if (quoted <= 0n) throw new SpieldValidationError('No quote: the pool cannot fill this size right now.', undefined, 'no_liquidity');
    // The contract pulls `maxAmountIn`, charges the real cost and refunds the rest, so the ceiling
    // has to be affordable. Simulate with a generous ceiling to learn the real cost first.
    const cost = await this.executable(market.simulateBuyYt(owner, yt, slippageCeiling(quoted, 2_000)), quoted);
    let max = explicitMax ?? slippageCeiling(cost, bps);
    const balance = await this.walletUstry(owner);
    if (explicitMax === undefined && balance < max && balance >= cost) max = balance;
    if (balance < max) {
      throw new SpieldValidationError(
        `Buying ${fromBaseUnits(yt, this.decimals)} YT can cost up to ${fromBaseUnits(max, this.decimals)} USTRY (the unused part is refunded) and the wallet holds ${fromBaseUnits(balance, this.decimals)}.`,
        undefined,
        'insufficient_balance',
      );
    }
    return runSteps(
      [{ name: 'buy', run: () => market.buyYtExactOut({ ytOut: yt, maxAssetIn: max, signer }) }],
      input.onProgress,
    );
  }

  async sellYt(input: { yt: AmountInput; minAmountOut?: AmountInput } & TradeOptions): Promise<ActionResult> {
    const bps = assertSlippageBps(input.slippageBps ?? 100);
    const ytIn = this.parse(input.yt);
    const explicitMin = input.minAmountOut === undefined ? undefined : assertNonNegativeAmount(input.minAmountOut, this.decimals);
    const market = this.requireMarket();
    this.requireLive('selling YT');
    const { signer, owner } = await this.signerOf(input);
    await this.assertHoldsClaim(owner, 'yt', ytIn);

    const quoted = (await market.quoteSellYt(ytIn)).raw;
    if (quoted <= 0n) throw new SpieldValidationError('No quote: the pool cannot fill this size right now.', undefined, 'no_liquidity');
    if (explicitMin !== undefined && explicitMin > quoted) {
      throw new SpieldValidationError(`minAmountOut is above the ${fromBaseUnits(quoted, this.decimals)} USTRY the pool pays for that YT right now.`, undefined, 'slippage');
    }
    const minOut = explicitMin ?? slippageFloor(await this.executable(market.simulateSellYt(owner, ytIn), quoted), bps);
    // Selling credits (does not pay) any yield accrued on the YT; claimYield() collects it.
    const steps = await this.payoutSteps(owner, signer, [
      { name: 'sell', run: () => market.sellYtExactIn({ ytIn, minAssetOut: minOut, signer }) },
    ]);
    return runSteps(steps, input.onProgress);
  }

  // ------------------------------------------------------------------ redeem and claim

  /**
   * Before maturity: combines PT with an equal amount of YT. After maturity: finalizes the series
   * first when it has not been (a permissionless transaction, run as an extra step), then redeems PT
   * alone. When finalizing on the grace path (from an hour before `expiry + grace`) and the series is
   * behind its NAV feed in a way that moves the factor (see `syncMovesFactor`), a `sync` step runs before `finalize`: that path
   * freezes the stored state without reading the feed, so an unsynced finalize would drop yield
   * published before expiry. Before the grace period ends, finalize folds the feed itself. `pt` defaults to everything
   * redeemable. With no `pt`, unsplit receipts (sUSTRY) are
   * withdrawn too. Never reads the NAV feed, so a stale NAV does not block it.
   */
  async redeem(input: { pt?: AmountInput } & TradeOptions = {}): Promise<ActionResult> {
    const bps = assertSlippageBps(input.slippageBps ?? 100);
    const explicit = input.pt === undefined ? undefined : this.parse(input.pt);
    const { signer, owner } = await this.signerOf(input);
    const [cfg, status, holding, stored] = await Promise.all([
      this.series.getConfig(),
      this.series.getStatus(),
      this.series.getHolding(owner),
      this.series.getState(),
    ]);
    const matured = this.now() >= cfg.expiry;
    const pt = holding.pt.raw;
    const yt = holding.yt.raw;
    const needsFinalize = matured && !status.state.finalized;
    // Unsplit receipts withdraw at any time, so only a PT redemption has to wait for finalization.
    const ptWanted = explicit !== undefined ? explicit > 0n : pt > 0n;
    if (needsFinalize && !status.finalizable && ptWanted) {
      throw new SpieldValidationError(
        `${this.config.name} cannot be finalized yet: it needs a NAV sample published after expiry, or the grace period to end (${dateOf(cfg.expiry + cfg.grace)}), after which anyone can finalize it and redeem() does that for you. PT redeems after that.`,
        undefined,
        'not_finalized',
      );
    }

    const available = matured ? pt : minBig(pt, yt);
    const face = explicit ?? available;
    if (explicit !== undefined && explicit > available) {
      throw new SpieldValidationError(
        matured
          ? `You hold ${fromBaseUnits(pt, this.decimals)} PT.`
          : `Before maturity PT redeems only together with an equal amount of YT: you hold ${fromBaseUnits(pt, this.decimals)} PT and ${fromBaseUnits(yt, this.decimals)} YT.`,
        undefined,
        'insufficient_balance',
      );
    }
    const withReceipts = explicit === undefined && holding.receipt.raw > 0n;
    if (face <= 0n && !withReceipts) {
      throw new SpieldValidationError(
        matured
          ? 'You hold no PT to redeem.'
          : `Nothing to redeem before maturity: PT redeems only together with an equal amount of YT (you hold ${fromBaseUnits(pt, this.decimals)} PT and ${fromBaseUnits(yt, this.decimals)} YT).`,
        undefined,
        'nothing_to_redeem',
      );
    }

    const steps: ActionStep[] = [];
    if (needsFinalize && face > 0n) {
      // Before the grace period ends, finalize folds the feed itself, so a sync would only cost the
      // user a signature. On the grace path it reads no feed, so unfolded pre-expiry prints would be
      // lost for good: sync first. The hour of margin covers a transaction that lands after the
      // boundary although it was built before it.
      const gracePath = this.now() >= cfg.expiry + cfg.grace - GRACE_SYNC_MARGIN_SECS;
      if (gracePath && syncMovesFactor(status, stored)) steps.push({ name: 'sync', run: () => this.series.sync({ signer }) });
      steps.push({ name: 'finalize', run: () => this.series.finalize({ signer }) });
    }
    if (face > 0n) {
      steps.push({
        name: 'redeem',
        run: async () => {
          // Read at run time: finalizing (the step before) may have lowered the factor.
          const { factor } = await this.series.getState();
          const expected = faceToUstry(face, factor);
          return this.series.redeem({ face, minTokens: slippageFloor(expected, bps), signer });
        },
      });
    }
    if (withReceipts) {
      steps.push({ name: 'withdraw', run: () => this.series.withdrawReceipts({ amount: holding.receipt.raw, signer }) });
    }
    return runSteps(await this.payoutSteps(owner, signer, steps), input.onProgress);
  }

  /** Collect accrued YT yield in USTRY. Never reads the NAV feed. */
  async claimYield(input: TradeOptions = {}): Promise<ActionResult> {
    assertSlippageBps(input.slippageBps ?? 100);
    const { signer, owner } = await this.signerOf(input);
    const [holding, state, status] = await Promise.all([
      this.series.getHolding(owner),
      this.series.getState(),
      this.series.getStatus(),
    ]);
    const claimable = claimableYield(holding, state);
    // claim_yield pays what the stored state has folded; a published-but-unfolded NAV adds more.
    const canSync = holding.yt.raw > 0n && syncMovesFactor(status, state);
    if (claimable === 0n && !canSync) {
      throw new SpieldValidationError('There is no yield to claim yet.', undefined, 'nothing_to_claim');
    }
    const steps: ActionStep[] = [];
    if (canSync) steps.push({ name: 'sync', run: () => this.series.sync({ signer }) });
    steps.push({
      name: 'claim',
      run: async () => {
        // After a sync the folded yield can still be zero (the newest NAV was not higher): then
        // there is nothing to claim, and the action ends with the sync rather than a revert.
        if (canSync && claimableYield(await this.series.getHolding(owner), await this.series.getState()) === 0n) return null;
        return this.series.claimYield({ signer });
      },
    });
    return runSteps(await this.payoutSteps(owner, signer, steps), input.onProgress);
  }

  // ------------------------------------------------------------------ pre-checks

  private async assertWalletHolds(owner: string, needed: bigint, what: string) {
    const balance = await this.walletUstry(owner);
    if (balance < needed) {
      throw new SpieldValidationError(
        `Cannot ${what}: spending ${fromBaseUnits(needed, this.decimals)} USTRY needs that much in the wallet, which holds ${fromBaseUnits(balance, this.decimals)}.`,
        undefined,
        'insufficient_balance',
      );
    }
  }

  private async assertHoldsClaim(owner: string, kind: 'pt' | 'yt', needed: bigint) {
    const held = (await this.series.getClaimBalance(owner, kind)).raw;
    if (held < needed) {
      throw new SpieldValidationError(
        `The wallet holds ${fromBaseUnits(held, this.decimals)} ${kind.toUpperCase()}, less than the ${fromBaseUnits(needed, this.decimals)} requested.`,
        undefined,
        'insufficient_balance',
      );
    }
  }

  private async assertYtEntryOpen(market: UstryMarketClient) {
    const open = await market.isYtEntryOpen().catch(() => true); // a failed read must not block; the trade still simulates
    if (open) return;
    const [statusR, cfgR] = await Promise.allSettled([this.series.getStatus(), this.series.getConfig()]);
    const status = ok(statusR);
    const cfg = ok(cfgR);
    const headroom = cfg && status ? splitHeadroomOf(cfg, status.state) : null;
    const reason = status && (!status.oracleOk || !status.fresh)
      ? 'nav_stale'
      : headroom !== null && headroom <= 0n
        ? 'cap_reached'
        : 'paused';
    throw new SpieldValidationError(
      (status && entryClosedReason(status, cfg, headroom, this.now())) ??
        'Buying YT is closed right now: the series is not accepting new deposits.',
      undefined,
      reason,
    );
  }
}

/** The USTRY series handle `SpieldClient.series(id)` returns. */
export const createUstrySeries = (
  config: UstrySeriesConfig,
  ctx: SeriesContext,
  internals?: UstryInternals,
): UstrySeries => new UstrySeriesHandle(config, ctx, internals);
