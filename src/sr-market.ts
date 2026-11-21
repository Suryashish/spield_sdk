import { assertNonNegativeAmount, assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import { SpieldConfigurationError } from './errors';
import type { SpieldSigner } from './signer';
import { SCALAR_12 } from './sr';
import { addr, i128, toBig, toNum, u32, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';
import { signerAddress } from './internal';

export const YT_MAX_IN_PAD_BPS = 300n;

/**
 * Shares the first liquidity provider can never withdraw. The first `addLiquidity` mints
 * `sqrt(pt * sr) - MINIMUM_LIQUIDITY` shares to the caller and locks the rest in the pool.
 */
export const MINIMUM_LIQUIDITY = 1_000n;

export type SrMarketStats = {
  ptReserve: TokenAmount;
  srReserve: TokenAmount;
  assetReserve: TokenAmount;
  totalShares: TokenAmount;
  ptPrice: bigint;
  ptPriceNumber: number;
  impliedApy: bigint;
  impliedApyPct: number;
  expiry: number;
  expiryDate: Date;
  treasuryEarned: TokenAmount;
  treasuryFeeShareBps: number;
  paused: boolean;
};

export type SrMarketQuote = { input: TokenAmount; output: TokenAmount; available: boolean };

export type SrLpPosition = {
  shares: TokenAmount;
  ptClaim: TokenAmount;
  srClaim: TokenAmount;
};

/** Client for the current PT/SR AMM and its YT routes. */
export class SrMarketClient {
  private latestLiquidityAbi: Promise<boolean> | undefined;

  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  private get contract() {
    return this.network.contracts.market;
  }

  async getStats(): Promise<SrMarketStats> {
    const [reserves, assetRaw, sharesRaw, priceRaw, apyRaw, expiryRaw, earnedRaw, feeShareRaw, paused] =
      await Promise.all([
        this.soroban.read<unknown[]>(this.contract, 'reserves'),
        this.soroban.read(this.contract, 'asset_reserve'),
        this.soroban.read(this.contract, 'total_shares'),
        this.soroban.read(this.contract, 'pt_price'),
        this.soroban.read(this.contract, 'implied_apy'),
        this.soroban.read(this.contract, 'expiry'),
        // Fee accounting views are absent on the oldest deployments; they must not fail the read.
        this.soroban.read(this.contract, 'treasury_earned').catch(() => 0n),
        this.soroban.read(this.contract, 'treasury_fee_share_bps').catch(() => 0n),
        this.soroban.read<boolean>(this.contract, 'is_paused'),
      ]);
    const [ptRaw, srRaw] = reserves ?? [];
    const price = toBig(priceRaw);
    const apy = toBig(apyRaw);
    const expiry = toNum(expiryRaw);
    return {
      ptReserve: tokenAmount(toBig(ptRaw), 'PT', this.network.decimals),
      srReserve: tokenAmount(toBig(srRaw), 'SR', this.network.decimals),
      assetReserve: tokenAmount(toBig(assetRaw), 'USDC', this.network.decimals),
      totalShares: tokenAmount(toBig(sharesRaw), 'LP', this.network.decimals),
      ptPrice: price,
      ptPriceNumber: Number(price) / Number(SCALAR_12),
      impliedApy: apy,
      impliedApyPct: Number(apy) / Number(SCALAR_12) * 100,
      expiry,
      expiryDate: new Date(expiry * 1000),
      treasuryEarned: tokenAmount(toBig(earnedRaw), 'SR', this.network.decimals),
      treasuryFeeShareBps: toNum(feeShareRaw),
      paused,
    };
  }

  private async quote(
    method: string,
    amount: string | number | bigint,
    inputSymbol: 'PT' | 'SR' | 'YT',
    outputSymbol: 'PT' | 'SR',
  ): Promise<SrMarketQuote> {
    const input = assertPositiveAmount(amount, this.network.decimals);
    const output = toBig(await this.soroban.read(this.contract, method, [i128(input)]));
    return {
      input: tokenAmount(input, inputSymbol, this.network.decimals),
      output: tokenAmount(output, outputSymbol, this.network.decimals),
      available: output > 0n,
    };
  }

  quoteBuyPt(input: { srIn: string | number | bigint }) {
    return this.quote('quote_buy_pt', input.srIn, 'SR', 'PT');
  }

  quoteSellPt(input: { ptIn: string | number | bigint }) {
    return this.quote('quote_sell_pt', input.ptIn, 'PT', 'SR');
  }

  quoteBuyYt(input: { ytOut: string | number | bigint }) {
    return this.quote('quote_buy_yt', input.ytOut, 'YT', 'SR');
  }

  quoteSellYt(input: { ytIn: string | number | bigint }) {
    return this.quote('quote_sell_yt', input.ytIn, 'YT', 'SR');
  }

  async getLpPosition(input: { owner: string }): Promise<SrLpPosition> {
    const tuple = await this.soroban.read<unknown[]>(this.contract, 'lp_position', [addr(input.owner)]);
    const [shares, ptClaim, srClaim] = tuple ?? [];
    return {
      shares: tokenAmount(toBig(shares), 'LP', this.network.decimals),
      ptClaim: tokenAmount(toBig(ptClaim), 'PT', this.network.decimals),
      srClaim: tokenAmount(toBig(srClaim), 'SR', this.network.decimals),
    };
  }

  async buyPt(input: {
    srIn: string | number | bigint;
    minPtOut?: string | number | bigint;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'swap_exact_sr_for_pt', [
      addr(owner),
      i128(assertPositiveAmount(input.srIn, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minPtOut ?? 0n, this.network.decimals)),
      u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  async sellPt(input: {
    ptIn: string | number | bigint;
    minSrOut?: string | number | bigint;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'swap_exact_pt_for_sr', [
      addr(owner),
      i128(assertPositiveAmount(input.ptIn, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minSrOut ?? 0n, this.network.decimals)),
      u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  async buyYt(input: {
    ytOut: string | number | bigint;
    maxSrIn?: string | number | bigint;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const ytOut = assertPositiveAmount(input.ytOut, this.network.decimals);
    let maxSrIn: bigint;
    if (input.maxSrIn === undefined) {
      const quoted = (await this.quoteBuyYt({ ytOut })).output.raw;
      if (quoted <= 0n) throw new Error('No YT quote is available for that size.');
      maxSrIn = quoted + quoted * YT_MAX_IN_PAD_BPS / 10_000n + 1n;
    } else {
      maxSrIn = assertPositiveAmount(input.maxSrIn, this.network.decimals);
    }
    return this.soroban.write(this.contract, 'buy_yt_exact_out', [
      addr(owner), i128(ytOut), i128(maxSrIn), u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  async sellYt(input: {
    ytIn: string | number | bigint;
    minSrOut?: string | number | bigint;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'sell_yt_exact_in', [
      addr(owner),
      i128(assertPositiveAmount(input.ytIn, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minSrOut ?? 0n, this.network.decimals)),
      u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  /**
   * Add liquidity. The first provider sets the reserve ratio and receives `sqrt(pt * sr) - 1000`
   * shares (`MINIMUM_LIQUIDITY` stays locked). Every later add is taken at the pool's current ratio:
   * the contract pulls only the proportional PT and SR that `minShares` worth of shares needs and
   * leaves any excess with the caller, so an over-sized leg is not donated.
   */
  async addLiquidity(input: {
    ptIn: string | number | bigint;
    srIn: string | number | bigint;
    /** Minimum LP shares accepted. Positive values opt into the new caller-controlled tolerance. */
    minShares?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const minShares = assertNonNegativeAmount(input.minShares ?? 0n, this.network.decimals);
    const args = [
      addr(owner),
      i128(assertPositiveAmount(input.ptIn, this.network.decimals)),
      i128(assertPositiveAmount(input.srIn, this.network.decimals)),
    ];
    if (await this.supportsLatestLiquidityAbi(owner)) {
      return this.soroban.write(this.contract, 'add_liquidity', [...args, i128(minShares)], signer);
    }
    if (minShares > 0n) {
      throw new SpieldConfigurationError(
        'This market deployment predates addLiquidity.minShares; use minShares=0 or upgrade the market contract.',
      );
    }
    return this.soroban.write(this.contract, 'add_liquidity', args, signer);
  }

  async removeLiquidity(input: {
    shares: string | number | bigint;
    minPtOut?: string | number | bigint;
    minSrOut?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'remove_liquidity', [
      addr(owner),
      i128(assertPositiveAmount(input.shares, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minPtOut ?? 0n, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minSrOut ?? 0n, this.network.decimals)),
    ], signer);
  }

  /** Permissionless keep-alive for an LP share entry. */
  async bumpLp(input: { owner?: string; signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const signerOwner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'bump_lp', [addr(input.owner ?? signerOwner)], signer);
  }

  private supportsLatestLiquidityAbi(owner: string): Promise<boolean> {
    this.latestLiquidityAbi ??= this.soroban
      .read(this.contract, 'bump_lp', [addr(owner)])
      .then(() => true, () => false);
    return this.latestLiquidityAbi;
  }
}
