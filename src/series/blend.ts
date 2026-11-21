import { dispatchPreview, previewAction } from './preview';
import { ownerOrSigner, pinSigner, signerAddress } from '../internal';
import { assertNonNegativeAmount, assertPositiveAmount, tokenAmount } from '../amount';
import { blendDeployment, type BlendSeriesConfig } from '../config';
import { SpieldRpcError, SpieldSignerError, SpieldValidationError } from '../errors';
import type { SpieldSigner } from '../signer';
import { SCALAR_12, SR_LOSS_DUST, StandardizedReturnClient, fromScalar12 } from '../sr';
import { SrMarketClient } from '../sr-market';
import { SrRouterClient, assertSlippageBps, DEFAULT_ROUTER_SLIPPAGE_BPS } from '../sr-router';
import { SrVaultClient, type SrVaultReceipt } from '../sr-vault';
import { SorobanClient, addr, toBig } from '../soroban';
import { ensureTrustlines, missingTrustlines, type ClassicAsset } from '../trustline';
import type { TokenAmount, TransactionResult } from '../types';
import { YieldEngineClient } from '../yield-engine';
import { runSteps, withTrustline, type ActionStep } from './actions';
import { summarize, type SeriesContext } from './context';
import type {
  ActionResult,
  AmountInput,
  BlendSeries,
  FixedRateReceipt,
  PtBuyQuote,
  SeriesActions,
  SeriesInfo,
  SeriesPosition,
  SeriesSummary,
  TradeQuote,
  WriteOptions,
} from './types';

/**
 * Test-only seams. They are deliberately not part of the public types: `SpieldClient` never passes
 * them, so production code always talks to the real network and the real clock.
 * @internal
 */
export type BlendSeriesSeams = {
  soroban?: SorobanClient;
  trustlines?: {
    missing(owner: string, assets: ClassicAsset[]): Promise<ClassicAsset[]>;
    ensure(owner: string, assets: ClassicAsset[], signer: SpieldSigner): Promise<TransactionResult | null>;
  };
  /** Unix seconds. */
  now?: () => number;
};

/** A pool holding less than this (in USDC base units, 0.1 USDC) has no meaningful price or rate. */
const MIN_USABLE_LIQUIDITY = 1_000_000n;
const SECONDS_PER_YEAR = 365 * 86_400;
const BPS = 10_000n;
const MAX_I128_MARKER = (1n << 127n) - 1n;

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = async <T>(p: Promise<T>): Promise<Settled<T>> => {
  try {
    return { ok: true, value: await p };
  } catch (error) {
    return { ok: false, error };
  }
};
const valueOf = <T>(s: Settled<T>): T | undefined => (s.ok ? s.value : undefined);
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clampZero = (v: bigint) => (v > 0n ? v : 0n);
const dateOf = (secs: number) => new Date(secs * 1000).toISOString().slice(0, 10);

/** Everything `getInfo()` and the write gates know about the series, each piece optional (a read may fail or not exist). */
type Snapshot = {
  assets?: bigint;
  cap?: bigint;
  headroom?: bigint;
  srPaused?: boolean;
  /** `[highWater, realizable]`; `realizable` is 0 when the venue reports nothing. */
  rates?: { highWater: bigint; realizable: bigint };
  ptReserve?: bigint;
  srReserve?: bigint;
  assetReserve?: bigint;
  ptPrice12?: bigint;
  impliedApy12?: bigint;
  marketPaused?: boolean;
  yieldPaused?: boolean;
  routerPaused?: boolean;
  vaultPaused?: boolean;
  vaultRateBps?: number;
  couponCapacity?: bigint;
  lossFactor?: bigint;
  failures: string[];
};

export const createBlendSeries = (
  config: BlendSeriesConfig,
  ctx: SeriesContext,
  seams: BlendSeriesSeams = {},
): BlendSeries => {
  const decimals = config.decimals ?? 7;
  const deployment = blendDeployment(ctx.network, config);
  const soroban =
    seams.soroban ??
    new SorobanClient({
      network: deployment,
      signer: ctx.signer,
      simulationSource: ctx.simulationSource,
      confirmationTimeoutMs: ctx.confirmationTimeoutMs,
      rpcTimeoutMs: ctx.rpcTimeoutMs,
      confirmationPollIntervalMs: ctx.confirmationPollIntervalMs,
      inclusionFee: ctx.inclusionFee,
      maxInclusionFee: ctx.maxInclusionFee,
        rpcConcurrency: ctx.rpcConcurrency,
    });
  const sr = new StandardizedReturnClient(deployment, soroban, ctx.signer);
  const engine = new YieldEngineClient(deployment, soroban, ctx.signer);
  const market = new SrMarketClient(deployment, soroban, ctx.signer);
  const vault = new SrVaultClient(deployment, soroban, ctx.signer);
  const router = new SrRouterClient(deployment, soroban, ctx.signer);

  const contracts = config.contracts;
  const now = () => seams.now?.() ?? Math.floor(Date.now() / 1000);
  const trustlines = seams.trustlines ?? {
    missing: (owner: string, assets: ClassicAsset[]) => missingTrustlines(ctx.network, owner, assets),
    ensure: (owner: string, assets: ClassicAsset[], signer: SpieldSigner) =>
      ensureTrustlines(ctx.network, owner, assets, signer),
  };

  const usdc = (raw: bigint): TokenAmount => tokenAmount(raw, 'USDC', decimals);
  const isExpired = () => now() >= config.expiry;

  // ---------------------------------------------------------------- guards

  const requireSigner = async (override?: SpieldSigner): Promise<{ signer: SpieldSigner; owner: string }> => {
    const signer = override ?? ctx.signer;
    const owner = await signerAddress(signer);
    return { signer: pinSigner(signer!, owner), owner };
  };

  const slippageOf = (opts: { slippageBps?: number }) =>
    assertSlippageBps(opts.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS);

  const assertLive = (doing: string) => {
    if (isExpired()) {
      throw new SpieldValidationError(
        `${config.name} matured on ${dateOf(config.expiry)}, so you can no longer ${doing}. Use redeem() to turn PT back into USDC and claimYield() to collect any yield.`,
        undefined,
        'series_matured',
      );
    }
  };

  const read = <T>(contract: string, method: string, args: Parameters<SorobanClient['read']>[2] = []) =>
    soroban.read<T>(contract, method, args);

  // ---------------------------------------------------------------- shared reads

  const loadSnapshot = async (): Promise<Snapshot> => {
    const [
      assets, cap, headroom, srPaused, rateGuard,
      reserves, assetReserve, ptPrice, apy, marketPaused,
      yieldPaused, routerPaused, vaultStats, vaultPaused, lossFactor,
    ] = await Promise.all([
      settle(read(contracts.sr, 'total_assets')),
      settle(read(contracts.sr, 'deposit_cap')),
      settle(read(contracts.sr, 'deposit_headroom')),
      settle(read<boolean>(contracts.sr, 'is_paused')),
      settle(readRateGuard()),
      settle(read<unknown[]>(contracts.market, 'reserves')),
      settle(read(contracts.market, 'asset_reserve')),
      settle(read(contracts.market, 'pt_price')),
      settle(read(contracts.market, 'implied_apy')),
      settle(read<boolean>(contracts.market, 'is_paused')),
      settle(read<boolean>(contracts.yieldEngine, 'is_paused')),
      settle(read<boolean>(contracts.router, 'is_paused')),
      settle(vault.getStats()),
      settle(read<boolean>(contracts.vault, 'is_paused')),
      // Absent on older binaries: that is "no loss recognized", not a failure.
      vault.getLossFactor().then((v) => ({ ok: true, value: v }) as Settled<bigint | null>),
    ]);
    // An unreachable RPC fails every read: report that, rather than an empty series that looks healthy.
    const core: Settled<unknown>[] = [assets, reserves, ptPrice, vaultStats];
    const rpcDown = core.find((c) => !c.ok && (c as { error: unknown }).error instanceof SpieldRpcError);
    if (rpcDown && core.every((c) => !c.ok)) throw (rpcDown as { error: unknown }).error;
    const failures: string[] = [];
    const note = (what: string, s: Settled<unknown>) => {
      if (!s.ok) failures.push(`Could not read ${what}: ${reason(s.error)}`);
    };
    note('the SR token state', assets);
    note('the deposit cap', cap);
    note('the market reserves', reserves);
    note('the market price', ptPrice);
    note('the fixed-rate vault', vaultStats);

    const res = valueOf(reserves);
    const capRaw = valueOf(cap);
    const headRaw = valueOf(headroom);
    const stats = valueOf(vaultStats);
    return {
      assets: assets.ok ? toBig(assets.value) : undefined,
      cap: capRaw === undefined ? undefined : toBig(capRaw),
      // `i128::MAX` is "uncapped"; an older binary can also report a negative headroom once
      // accrued yield pushes assets past the cap. Neither is a usable number: clamp.
      headroom: headRaw === undefined ? undefined : clampZero(toBig(headRaw)),
      srPaused: valueOf(srPaused),
      rates: valueOf(rateGuard),
      ptReserve: res ? toBig(res[0]) : undefined,
      srReserve: res ? toBig(res[1]) : undefined,
      assetReserve: assetReserve.ok ? toBig(assetReserve.value) : undefined,
      ptPrice12: ptPrice.ok ? toBig(ptPrice.value) : undefined,
      impliedApy12: apy.ok ? toBig(apy.value) : undefined,
      marketPaused: valueOf(marketPaused),
      yieldPaused: valueOf(yieldPaused),
      routerPaused: valueOf(routerPaused),
      vaultPaused: valueOf(vaultPaused),
      vaultRateBps: stats?.rateBps,
      couponCapacity: stats?.couponCapacity.raw,
      lossFactor: lossFactor.ok ? (lossFactor.value ?? undefined) : undefined,
      failures,
    };
  };

  /** `rate_snapshot` where it exists, else the two older views; `undefined` if neither answers. */
  async function readRateGuard(): Promise<{ highWater: bigint; realizable: bigint } | undefined> {
    const snap = await sr.getRateSnapshot();
    if (snap) return { highWater: snap.highWater, realizable: snap.realizable };
    const realizable = await sr.getRealizableRate();
    if (realizable <= 0n) return undefined;
    return { highWater: await sr.getExchangeRate(), realizable };
  }

  const venueBelowHighWater = (s: Snapshot) =>
    !!s.rates && s.rates.realizable > 0n && s.rates.realizable + SR_LOSS_DUST < s.rates.highWater;
  const vaultLossRecognized = (s: Snapshot) => s.lossFactor !== undefined && s.lossFactor < SCALAR_12;
  const capReached = (s: Snapshot) => s.cap !== undefined && s.cap > 0n && s.headroom !== undefined && s.headroom === 0n;
  /** PT valued at spot where the market has a price; at par otherwise. */
  const poolValue = (s: Snapshot): bigint => {
    const price = s.ptPrice12 && s.ptPrice12 > 0n ? s.ptPrice12 : SCALAR_12;
    return (s.ptReserve ?? 0n) * price / SCALAR_12 + (s.assetReserve ?? 0n);
  };
  const hasLiquidity = (s: Snapshot) =>
    (s.ptReserve ?? 0n) > 0n && (s.srReserve ?? 0n) > 0n && poolValue(s) >= MIN_USABLE_LIQUIDITY;

  const toInfo = (s: Snapshot): SeriesInfo => {
    const expired = isExpired();
    const liquid = hasLiquidity(s);
    const marketKnown = s.ptReserve !== undefined;
    const warnings: string[] = [...s.failures];

    const paused = !!(s.srPaused || s.marketPaused || s.yieldPaused || s.routerPaused || s.vaultPaused);
    if (paused) warnings.push('Part of the protocol is paused. Trades and deposits may be refused until it resumes.');
    if (expired) {
      warnings.push(
        `This series matured on ${dateOf(config.expiry)}. Trading is closed: redeem PT for USDC and claim any yield.`,
      );
    } else if (marketKnown && !liquid) {
      warnings.push('The market has almost no liquidity, so there is no usable price or rate and PT/YT trades are off.');
    }
    const atCap = capReached(s);
    if (!expired && atCap) {
      warnings.push('The deposit cap is reached. New deposits, PT buys and YT buys are closed until room frees up.');
    }
    const lossNow = vaultLossRecognized(s);
    if (!expired && lossNow) {
      warnings.push('The fixed-rate vault recognized a venue loss. New fixed-rate deposits are closed, and existing receipts redeem under a pro-rata haircut.');
    } else if (!expired && venueBelowHighWater(s)) {
      warnings.push('The Blend position is currently below its high-water rate. New fixed-rate deposits are refused until it recovers. Selling and redeeming still work.');
    }
    const vaultRoom = s.couponCapacity !== undefined && s.couponCapacity > 0n;
    if (!expired && s.couponCapacity !== undefined && !vaultRoom) {
      warnings.push('The fixed-rate vault has no spare capacity for new receipts right now.');
    }

    // PT trades go through the router; Blend YT trades call the market directly, and buying YT
    // mints PT+YT in the engine (which refuses while paused).
    const marketOpen = !expired && liquid && !s.marketPaused;
    const routerOpen = !s.routerPaused;
    const depositsOpen = !atCap && !s.srPaused;
    const actions: SeriesActions = {
      buyPt: marketOpen && routerOpen && depositsOpen,
      sellPt: marketOpen && routerOpen,
      buyYt: marketOpen && depositsOpen && !s.yieldPaused,
      sellYt: marketOpen,
      // Exits never pause: the engine gates only minting, and the router gates only trades.
      redeem: true,
      claimYield: true,
      fixedRateDeposit:
        !expired && !s.vaultPaused && !s.srPaused && s.vaultRateBps !== undefined && vaultRoom &&
        !lossNow && !venueBelowHighWater(s) && !atCap,
    };

    const uncapped = s.cap === undefined || s.cap === 0n || s.cap === MAX_I128_MARKER;
    const priced = !expired && liquid && !!s.ptPrice12 && s.ptPrice12 > 0n;
    return {
      ...summarize(config, now()),
      impliedApyPct: priced && s.impliedApy12 && s.impliedApy12 > 0n ? fromScalar12(s.impliedApy12) * 100 : null,
      ptPrice: priced ? fromScalar12(s.ptPrice12!) : null,
      liquidity: usdc(marketKnown ? poolValue(s) : 0n),
      tvl: usdc(s.assets ?? 0n),
      depositCap: uncapped ? null : usdc(s.cap!),
      depositHeadroom: uncapped ? null : usdc(s.headroom ?? 0n),
      fixedRateVaultPct: s.vaultRateBps === undefined ? null : s.vaultRateBps / 100,
      paused,
      actions,
      warnings,
    };
  };

  const balanceOf = (contract: string, owner: string) =>
    read(contract, 'balance', [addr(owner)]).then(toBig);

  /**
   * Balance of a classic-asset SAC (USDC, PT). A wallet with no trustline, or no account at all,
   * makes the SAC revert with its own error #13; that is a zero balance, not a failure. Anything
   * else (RPC trouble, an archived contract) is rethrown rather than shown as an empty wallet.
   */
  const assetBalanceOf = async (contract: string, owner: string): Promise<bigint> => {
    try {
      return await balanceOf(contract, owner);
    } catch (err) {
      const raw = err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : '';
      if (/Error\(Contract, #13\)|trustline entry is missing|needs a PT trustline/.test(raw)) return 0n;
      throw err;
    }
  };

  /** The series' USDC as "CODE:ISSUER", read once from its asset contract. */
  let usdcName: Promise<string | undefined> | undefined;
  const usdcAssetName = () => (usdcName ??= read<string>(contracts.usdc, 'name').catch(() => undefined));

  /**
   * Refuse before anything is signed (an automatic trustline included) when the wallet cannot pay.
   * Without this, a wallet with no USDC adds the PT trustline and only then fails on the trade.
   */
  const assertUsdc = async (owner: string, needed: bigint, what: string) => {
    const held = await assetBalanceOf(contracts.usdc, owner);
    if (held >= needed) return;
    const [code, issuer] = (await usdcAssetName())?.split(':') ?? [];
    const which = issuer
      ? ` This series uses ${code} issued by ${issuer}; ${code} from another issuer does not count.`
      : '';
    throw new SpieldValidationError(
      `Cannot ${what}: it needs ${usdc(needed).formatted} USDC and the wallet holds ${usdc(held).formatted}.${which}`,
      undefined,
      'insufficient_balance',
    );
  };

  /**
   * Refuse up front when getInfo() says the series does not allow this right now (paused contract,
   * no liquidity, deposit cap), so a two-step action never signs its first step for nothing.
   */
  const assertAllowed = async (action: keyof SeriesActions, what: string) => {
    const snap = await loadSnapshot();
    const info = toInfo(snap);
    if (!info.actions[action]) {
      const reason = isExpired()
        ? 'series_matured'
        : capReached(snap)
          ? 'cap_reached'
          : !hasLiquidity(snap)
            ? (snap.failures.length ? 'rpc_unavailable' : 'no_liquidity') // unreadable is not the same as empty
            : 'paused';
      throw new SpieldValidationError(`Cannot ${what} right now. ${info.warnings.join(' ') || 'The market is not accepting it.'}`, undefined, reason);
    }
  };

  /** Refuse a sale of more PT or YT than the wallet holds, before anything is signed. */
  const assertHolds = async (contract: string, owner: string, needed: bigint, token: 'PT' | 'YT') => {
    const held = await assetBalanceOf(contract, owner);
    if (held < needed) {
      throw new SpieldValidationError(
        `The wallet holds ${usdc(held).formatted} ${token}, less than the ${usdc(needed).formatted} ${token} to sell.`,
        undefined,
        'insufficient_balance',
      );
    }
  };

  // ---------------------------------------------------------------- quotes

  const noQuote = (what: string) =>
    new SpieldValidationError(
      `The market cannot fill ${what} right now: there is no liquidity at that size. Try a smaller amount.`,
      undefined,
      'no_liquidity',
    );

  const fixedApy = (amountIn: bigint, ptOut: bigint): number => {
    const secs = config.expiry - now();
    if (secs <= 0 || amountIn <= 0n || ptOut <= 0n) return 0;
    // Pendle-style compounding: (payout / cost) annualised over the time left.
    const ratio = Number(ptOut) / Number(amountIn);
    return Math.expm1(Math.log(ratio) * (SECONDS_PER_YEAR / secs)) * 100;
  };

  const quoteBuyPt = async (input: { amount: AmountInput }): Promise<PtBuyQuote> => {
    const amount = assertPositiveAmount(input.amount, decimals);
    assertLive('buy PT');
    const ptOut = (await router.quoteBuyPt({ usdcIn: amount })).raw;
    if (ptOut <= 0n) throw noQuote('that PT purchase');
    return {
      amountIn: usdc(amount),
      ptOut: tokenAmount(ptOut, 'PT', decimals),
      payoutAtMaturity: usdc(ptOut),
      fixedApyPct: fixedApy(amount, ptOut),
    };
  };

  const quoteSellPt = async (input: { pt: AmountInput }): Promise<TradeQuote> => {
    const pt = assertPositiveAmount(input.pt, decimals);
    assertLive('sell PT on the market');
    const out = (await router.quoteSellPt({ ptIn: pt })).raw;
    if (out <= 0n) throw noQuote('that PT sale');
    return { amountIn: tokenAmount(pt, 'PT', decimals), amountOut: usdc(out) };
  };

  const quoteBuyYt = async (input: { yt: AmountInput }): Promise<TradeQuote> => {
    const yt = assertPositiveAmount(input.yt, decimals);
    assertLive('buy YT');
    const cost = (await router.quoteBuyYt({ ytOut: yt })).raw;
    if (cost <= 0n) throw noQuote('that YT purchase');
    return { amountIn: usdc(cost), amountOut: tokenAmount(yt, 'YT', decimals) };
  };

  const quoteSellYt = async (input: { yt: AmountInput }): Promise<TradeQuote> => {
    const yt = assertPositiveAmount(input.yt, decimals);
    assertLive('sell YT');
    const out = (await router.quoteSellYt({ ytIn: yt })).raw;
    if (out <= 0n) throw noQuote('that YT sale');
    return { amountIn: tokenAmount(yt, 'YT', decimals), amountOut: usdc(out) };
  };

  /** USDC value of `amount` PT (and YT, before maturity) redeemed through the engine. Face value if the quote is unavailable. */
  const redeemValue = async (amount: bigint): Promise<bigint> => {
    if (amount <= 0n) return 0n;
    try {
      const q = (await router.quoteRedeemPy({ amount })).raw;
      return q > 0n ? q : amount;
    } catch {
      return amount;
    }
  };

  // ---------------------------------------------------------------- write helpers

  /** Refuse a USDC wrap the SR deposit cap would reject, before anything is signed. */
  const assertCapacity = async (wrapAmount: bigint) => {
    if (wrapAmount <= 0n) return;
    const [cap, headroom] = await Promise.all([
      settle(read(contracts.sr, 'deposit_cap')),
      settle(read(contracts.sr, 'deposit_headroom')),
    ]);
    if (!cap.ok || !headroom.ok || toBig(cap.value) === 0n) return;
    const room = clampZero(toBig(headroom.value));
    if (wrapAmount > room) {
      throw new SpieldValidationError(
        room === 0n
          ? 'The deposit cap is reached, so new deposits are closed until room frees up.'
          : `The deposit cap leaves room for ${usdc(room).formatted} USDC; reduce the amount.`,
        undefined,
        'cap_reached',
      );
    }
  };

  /** The rate a deposit will actually be priced at: the live synced index where the engine offers it. */
  const liveRate = async (): Promise<bigint> => {
    const [stored, live] = await Promise.all([sr.getExchangeRate(), engine.getPyIndexCurrent()]);
    return live !== null && live > stored ? live : stored;
  };

  // ---------------------------------------------------------------- the handle

  const series: BlendSeries = {
    async preview(action, input, options = {}) {
      return previewAction(() => ownerOrSigner(options.owner, ctx.signer), (signer, onProgress) =>
        dispatchPreview(series as unknown as Record<string, unknown>, action, input, signer, onProgress));
    },

    // Live getters, so a cached handle never reports a stale status or day count.
    get id() { return config.id; },
    get name() { return config.name; },
    get expiry() { return config.expiry; },
    get maturityDate() { return summarize(config, now()).maturityDate; },
    get status() { return summarize(config, now()).status; },
    get daysToMaturity() { return summarize(config, now()).daysToMaturity; },
    source: 'blend',
    asset: 'USDC',

    summary(): SeriesSummary {
      return summarize(config, now());
    },

    async getInfo() {
      return toInfo(await loadSnapshot());
    },

    async getPosition(input = {}): Promise<SeriesPosition> {
      // Validated before any read starts: a bad address must fail as one clear error, not as a
      // rejection inside a Promise.all that leaves its sibling reads unobserved.
      const owner = await ownerOrSigner(input.owner, ctx.signer);
      const expired = isExpired();

      const [usdcBal, pt, ytBal, missing, lpPos, receipts, srBal] = await Promise.all([
        assetBalanceOf(contracts.usdc, owner),
        assetBalanceOf(contracts.pt, owner),
        balanceOf(contracts.yieldEngine, owner),
        trustlines.missing(owner, [config.ptAsset]),
        market.getLpPosition({ owner }),
        vault.getOwnerReceipts({ owner, maxScan: Number.MAX_SAFE_INTEGER }),
        balanceOf(contracts.sr, owner),
      ]);
      // Loose SR (for example the refunded slippage pad of a YT buy) is the wallet's USDC in Blend.
      const srValue = srBal > 0n ? sr.srToUnderlying(srBal, await sr.getExchangeRate()) : 0n;
      const needsTrustline = missing.length > 0;

      // Claimable yield, in USDC. The router quote nets the protocol fee; fall back to the engine's own number.
      const claimable = await (async () => {
        try {
          return (await router.quoteClaimYield({ owner })).raw;
        } catch {
          const [gross, rate, feeBps] = await Promise.all([
            engine.getClaimableInterest({ owner }),
            sr.getExchangeRate(),
            read(contracts.yieldEngine, 'yield_fee_bps').then(toBig).catch(() => 0n),
          ]);
          return sr.srToUnderlying(gross.raw - gross.raw * feeBps / BPS, rate);
        }
      })();

      const needsMarket = pt > 0n || lpPos.shares.raw > 0n;
      const ptPrice12 = needsMarket && !expired
        ? await read(contracts.market, 'pt_price').then(toBig).catch(() => 0n)
        : 0n;
      const spotPt = (amount: bigint) => amount * (ptPrice12 > 0n ? ptPrice12 : SCALAR_12) / SCALAR_12;

      // What `redeem()` with no arguments would pay now.
      const redeemableAmount = expired ? pt : pt < ytBal ? pt : ytBal;
      const redeemable = await redeemValue(redeemableAmount);

      // PT at spot before maturity, at the redemption value after it.
      const ptValue = expired ? redeemable : spotPt(pt);
      // YT is worth what the market would pay for it; after maturity only the accrued yield remains.
      const ytValue = await (async () => {
        if (expired || ytBal <= 0n) return 0n;
        try {
          return (await router.quoteSellYt({ ytIn: ytBal })).raw;
        } catch {
          return 0n;
        }
      })();

      let lp: SeriesPosition['lp'] = null;
      let lpValue = 0n;
      if (lpPos.shares.raw > 0n) {
        const rate = await sr.getExchangeRate();
        lpValue = (expired ? lpPos.ptClaim.raw : spotPt(lpPos.ptClaim.raw)) + sr.srToUnderlying(lpPos.srClaim.raw, rate);
        lp = { shares: tokenAmount(lpPos.shares.raw, 'LP', decimals), value: usdc(lpValue) };
      }

      const fixedRateReceipts: FixedRateReceipt[] = receipts.map((r: SrVaultReceipt) => ({
        receiptId: r.receiptId,
        principal: r.principal,
        payout: r.payout,
        ratePct: r.ratePct,
        remaining: r.remaining,
        open: r.open,
        redeemable: r.open && now() >= r.maturity,
      }));
      const receiptValue = fixedRateReceipts.reduce((sum, r) => sum + r.remaining.raw, 0n);

      return {
        seriesId: config.id,
        owner,
        asset: 'USDC',
        assetBalance: usdc(usdcBal),
        pt: tokenAmount(pt, 'PT', decimals),
        yt: tokenAmount(ytBal, 'YT', decimals),
        claimableYield: usdc(claimable),
        lp,
        fixedRateReceipts,
        redeemable: usdc(redeemable + srValue),
        estimatedValue: usdc(ptValue + ytValue + claimable + lpValue + receiptValue + srValue),
        needsTrustline,
        isEmpty: pt === 0n && ytBal === 0n && srBal === 0n && claimable === 0n && lp === null && fixedRateReceipts.length === 0,
      };
    },

    async ensureTrustlines(input = {}) {
      const { signer, owner } = await requireSigner(input.signer);
      return trustlines.ensure(owner, [config.ptAsset], signer);
    },

    quoteBuyPt,

    async buyPt(input) {
      const amount = assertPositiveAmount(input.amount, decimals);
      const minPtOut = input.minPtOut === undefined ? undefined : assertNonNegativeAmount(input.minPtOut, decimals);
      const slippageBps = slippageOf(input);
      const { signer, owner } = await requireSigner(input.signer);
      assertLive('buy PT');
      await assertCapacity(amount);
      await assertUsdc(owner, amount, 'buy PT');
      await assertAllowed('buyPt', 'buy PT');
      // Price check before the trustline step: a size the pool cannot fill, or a floor above the
      // current quote, would otherwise fail only after the trustline was already signed.
      const quote = await quoteBuyPt({ amount });
      if (minPtOut !== undefined && minPtOut > quote.ptOut.raw) {
        throw new SpieldValidationError(
          `minPtOut is above the ${quote.ptOut.formatted} PT the pool pays for that amount right now.`,
          undefined,
          'slippage',
        );
      }
      const needsTrustline = (await trustlines.missing(owner, [config.ptAsset])).length > 0;
      return runSteps(
        withTrustline(needsTrustline, () => trustlines.ensure(owner, [config.ptAsset], signer), [
          { name: 'buy', run: () => router.buyPt({ usdcIn: amount, minPtOut, slippageBps, signer }) },
        ]),
        input.onProgress,
      );
    },

    quoteSellPt,

    async sellPt(input) {
      const pt = assertPositiveAmount(input.pt, decimals);
      const minUsdcOut = input.minAmountOut === undefined ? undefined : assertNonNegativeAmount(input.minAmountOut, decimals);
      const slippageBps = slippageOf(input);
      const { signer, owner } = await requireSigner(input.signer);
      assertLive('sell PT on the market');
      await assertHolds(contracts.pt, owner, pt, 'PT');
      if (minUsdcOut !== undefined) {
        const quote = await quoteSellPt({ pt });
        if (minUsdcOut > quote.amountOut.raw) {
          throw new SpieldValidationError(
            `minAmountOut is above the ${quote.amountOut.formatted} USDC the market pays for that PT right now.`,
            undefined,
            'slippage',
          );
        }
      }
      return runSteps(
        [{ name: 'sell', run: () => router.sellPt({ ptIn: pt, minUsdcOut, slippageBps, signer }) }],
        input.onProgress,
      );
    },

    quoteBuyYt,

    /**
     * Two signatures at most: wrap the missing USDC into SR, then buy the YT. A single-transaction
     * router route exists but exceeds the Soroban budget against the real Blend pool.
     * Any padding the slippage setting adds comes back as SR in the wallet.
     */
    async buyYt(input) {
      const yt = assertPositiveAmount(input.yt, decimals);
      const maxIn = input.maxAmountIn === undefined ? undefined : assertPositiveAmount(input.maxAmountIn, decimals);
      const slippageBps = slippageOf(input);
      const { signer, owner } = await requireSigner(input.signer);
      assertLive('buy YT');
      await assertAllowed('buyYt', 'buy YT'); // before the wrap: a paused engine would strand it as SR

      const srQuote = await market.quoteBuyYt({ ytOut: yt });
      if (!srQuote.available) throw noQuote('that YT purchase');
      const rate = await liveRate();
      const srBudget = maxIn === undefined
        ? srQuote.output.raw + srQuote.output.raw * BigInt(slippageBps) / BPS + 1n
        : sr.underlyingToSr(maxIn, rate);
      if (srBudget < srQuote.output.raw) {
        const cost = (await router.quoteBuyYt({ ytOut: yt })).raw;
        throw new SpieldValidationError(
          `maxAmountIn is below the current price of ${usdc(cost).formatted} USDC for that much YT.`,
          undefined,
          'slippage',
        );
      }

      const held = await balanceOf(contracts.sr, owner);
      let wrap = 0n;
      if (held < srBudget) {
        // Round up so the wrap is certain to cover the shortfall at the live rate.
        wrap = ((srBudget - held) * rate + SCALAR_12 - 1n) / SCALAR_12 + 1n;
        if (maxIn !== undefined && wrap > maxIn) wrap = maxIn;
        await assertCapacity(wrap);
        await assertUsdc(owner, wrap, 'buy YT');
      }

      const steps: ActionStep[] = [];
      if (wrap > 0n) steps.push({ name: 'wrap', run: () => sr.deposit({ amount: wrap, signer }) });
      steps.push({
        name: 'buy',
        run: async () => {
          // Re-read after the wrap: the market pulls exactly `maxSrIn`, so it must be held.
          const owned = await balanceOf(contracts.sr, owner);
          const maxSrIn = owned < srBudget ? owned : srBudget;
          if (maxSrIn < srQuote.output.raw) {
            throw new SpieldValidationError(
              'The wrapped amount no longer covers the YT price (the rate moved). Run the purchase again.',
              undefined,
              'slippage',
            );
          }
          return market.buyYt({ ytOut: yt, maxSrIn, signer });
        },
      });
      return runSteps(steps, input.onProgress);
    },

    quoteSellYt,

    /**
     * Two signatures: sell the YT to the market for SR, then unwrap the proceeds to USDC. (The
     * single-transaction route exceeds the Soroban budget against the real Blend pool.)
     */
    async sellYt(input) {
      const yt = assertPositiveAmount(input.yt, decimals);
      const minOut = input.minAmountOut === undefined ? undefined : assertNonNegativeAmount(input.minAmountOut, decimals);
      const slippageBps = slippageOf(input);
      const { signer, owner } = await requireSigner(input.signer);
      assertLive('sell YT');
      await assertHolds(contracts.yieldEngine, owner, yt, 'YT');

      const srQuote = await market.quoteSellYt({ ytIn: yt });
      if (!srQuote.available) throw noQuote('that YT sale');
      const rate = await liveRate();
      const slipFloor = srQuote.output.raw - srQuote.output.raw * BigInt(slippageBps) / BPS;
      // An explicit USDC floor also bounds the SR leg, so a bad sale never reaches the unwrap.
      const minSrOut = minOut === undefined
        ? slipFloor
        : (minOut * SCALAR_12 + rate - 1n) / rate;
      if (minOut !== undefined && minSrOut > srQuote.output.raw) {
        throw new SpieldValidationError(
          `minAmountOut is above what the market currently pays (about ${usdc(sr.srToUnderlying(srQuote.output.raw, rate)).formatted} USDC).`,
          undefined,
          'slippage',
        );
      }

      let before = 0n;
      return runSteps(
        [
          {
            name: 'sell',
            run: async () => {
              before = await balanceOf(contracts.sr, owner);
              return market.sellYt({ ytIn: yt, minSrOut, signer });
            },
          },
          {
            name: 'unwrap',
            run: async () => {
              const proceeds = (await balanceOf(contracts.sr, owner)) - before;
              if (proceeds <= 0n) throw new SpieldValidationError('The YT sale completed but produced no SR to unwrap.', undefined, 'nothing_to_redeem');
              const expected = (await sr.previewRedeem({ shares: proceeds })).raw;
              const floor = minOut ?? expected - expected * BigInt(slippageBps) / BPS;
              return sr.redeem({ shares: proceeds, minUnderlyingOut: floor, signer });
            },
          },
        ],
        input.onProgress,
      );
    },

    /**
     * Turn PT back into USDC at face value. After maturity PT alone redeems; before maturity each
     * unit needs a matching YT (PT + YT = the underlying). Without `pt` this redeems everything
     * redeemable right now, and also unwraps any loose SR in the wallet (such as the refunded
     * slippage pad of a YT buy) as a second `unwrap` step.
     */
    async redeem(input = {}) {
      const explicit = input.pt === undefined ? undefined : assertPositiveAmount(input.pt, decimals);
      const slippageBps = slippageOf(input);
      const { signer, owner } = await requireSigner(input.signer);
      const expired = isExpired();

      const [pt, ytBal, srBal, rate] = await Promise.all([
        assetBalanceOf(contracts.pt, owner),
        expired ? Promise.resolve(0n) : balanceOf(contracts.yieldEngine, owner),
        explicit === undefined ? balanceOf(contracts.sr, owner) : Promise.resolve(0n),
        sr.getExchangeRate(),
      ]);
      const max = expired ? pt : pt < ytBal ? pt : ytBal;
      // SR worth less than one USDC stroop would revert as dust; leave it.
      const unwrapSr = srBal > 0n && sr.srToUnderlying(srBal, rate) > 0n;
      if (max <= 0n && !unwrapSr) {
        throw new SpieldValidationError(
          expired
            ? 'Nothing to redeem: this wallet holds no PT.'
            : 'Nothing to redeem yet: before maturity PT redeems only together with an equal amount of YT. Sell PT on the market or wait until maturity.',
          undefined,
          'nothing_to_redeem',
        );
      }
      const amount = explicit ?? max;
      if (amount > max) {
        throw new SpieldValidationError(
          `You can redeem at most ${tokenAmount(max, 'PT', decimals).formatted} PT right now${expired ? '' : ' (limited by your PT and YT balances)'}.`,
          undefined,
          'insufficient_balance',
        );
      }
      const steps: ActionStep[] = [];
      if (amount > 0n) steps.push({ name: 'redeem', run: () => router.redeemPy({ amount, slippageBps, signer }) });
      if (unwrapSr) {
        steps.push({
          name: 'unwrap',
          run: async () => {
            const shares = await balanceOf(contracts.sr, owner);
            if (shares <= 0n) return null;
            const expected = (await sr.previewRedeem({ shares })).raw;
            return sr.redeem({ shares, minUnderlyingOut: expected - expected * BigInt(slippageBps) / BPS, signer });
          },
        });
      }
      return runSteps(steps, input.onProgress);
    },

    async claimYield(input = {}) {
      const slippageBps = slippageOf(input);
      const { signer, owner } = await requireSigner(input.signer);
      const quoted = (await router.quoteClaimYield({ owner })).raw;
      if (quoted <= 0n) throw new SpieldValidationError('There is no yield to claim yet.', undefined, 'nothing_to_claim');
      return runSteps(
        [{ name: 'claim', run: () => router.claimYield({ slippageBps, signer }) }],
        input.onProgress,
      );
    },

    fixedRate: {
      async quote(input) {
        const amount = assertPositiveAmount(input.amount, decimals);
        assertLive('open a fixed-rate receipt');
        const q = await vault.quoteFixedRate({ amount });
        return { amountIn: q.input, payout: q.payout, ratePct: q.ratePct };
      },

      async deposit(input: { amount: AmountInput } & WriteOptions): Promise<ActionResult> {
        const amount = assertPositiveAmount(input.amount, decimals);
        const { signer, owner } = await requireSigner(input.signer);
        assertLive('open a fixed-rate receipt');
        await assertUsdc(owner, amount, 'open a fixed-rate receipt');

        const [snap, quote] = await Promise.all([loadSnapshot(), vault.quoteFixedRate({ amount })]);
        if (snap.vaultPaused) throw new SpieldValidationError('The fixed-rate vault is paused.', undefined, 'paused');
        if (vaultLossRecognized(snap)) {
          throw new SpieldValidationError(
            'The fixed-rate vault recognized a venue loss, so new deposits are closed. Existing receipts redeem under a pro-rata haircut.',
            undefined,
            'vault_unavailable',
          );
        }
        if (venueBelowHighWater(snap)) {
          throw new SpieldValidationError(
            'The Blend position is below its high-water rate, so new fixed-rate deposits are refused until it recovers.',
            undefined,
            'vault_unavailable',
          );
        }
        if (capReached(snap) || (snap.cap !== undefined && snap.cap > 0n && snap.headroom !== undefined && amount > snap.headroom)) {
          throw new SpieldValidationError(
            snap.headroom === 0n
              ? 'The deposit cap is reached, so new deposits are closed until room frees up.'
              : `The deposit cap leaves room for ${usdc(snap.headroom ?? 0n).formatted} USDC; reduce the amount.`,
            undefined,
            'cap_reached',
          );
        }
        const coupon = quote.coupon.raw;
        if (snap.couponCapacity !== undefined && coupon > snap.couponCapacity) {
          throw new SpieldValidationError(
            `The fixed-rate vault can back about ${usdc(snap.couponCapacity).formatted} USDC of coupon right now, and this deposit needs ${quote.coupon.formatted}. Try a smaller amount.`,
            undefined,
            'vault_unavailable',
          );
        }
        return runSteps([{ name: 'deposit', run: () => vault.deposit({ amount, signer }) }], input.onProgress);
      },

      /**
       * Redeem a matured receipt. Each call pays out whatever the venue can release at that moment,
       * so a large receipt may take several calls: check `remaining` on the receipt in `getPosition()`
       * and call again until it closes.
       */
      async redeem(input: { receiptId: number } & WriteOptions): Promise<ActionResult> {
        if (!Number.isSafeInteger(input.receiptId) || input.receiptId < 0) {
          throw new SpieldValidationError('receiptId must be a non-negative whole number.');
        }
        const { signer, owner } = await requireSigner(input.signer);
        const receipt = await vault.getReceipt({ receiptId: input.receiptId });
        if (!receipt) throw new SpieldValidationError(`Receipt ${input.receiptId} does not exist in this series.`, undefined, 'nothing_to_redeem');
        if (receipt.owner !== owner) throw new SpieldValidationError(`Receipt ${input.receiptId} belongs to another wallet.`);
        if (!receipt.open) throw new SpieldValidationError(`Receipt ${input.receiptId} is already fully redeemed.`, undefined, 'nothing_to_redeem');
        if (now() < receipt.maturity) {
          throw new SpieldValidationError(
            `Receipt ${input.receiptId} matures on ${dateOf(receipt.maturity)} and cannot be redeemed before then.`,
            undefined,
            'nothing_to_redeem',
          );
        }
        return runSteps(
          [{ name: 'redeem', run: () => vault.redeemReceipt({ receiptId: input.receiptId, signer }) }],
          input.onProgress,
        );
      },
    },
  };

  return series;
};
