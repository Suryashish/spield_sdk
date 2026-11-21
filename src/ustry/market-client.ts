import { assertNonNegativeAmount, assertPositiveAmount, tokenAmount } from '../amount';
import type { UstrySeriesConfig } from '../config';
import { SpieldConfigurationError } from '../errors';
import { signerAddress } from '../internal';
import type { SpieldSigner } from '../signer';
import { addr, i128, toBig, toNum, u32, type SorobanClient } from '../soroban';
import type { TokenAmount, TransactionResult } from '../types';
import { USTRY_PRICE_12 } from './math';

type Amount = string | number | bigint;

export type UstryMarketReserves = {
  /** PT in the pool, USD face. */
  ptReserve: TokenAmount;
  /** USTRY in the pool. */
  assetReserve: TokenAmount;
};

export type UstryLpPosition = {
  shares: TokenAmount;
  /** PT the shares are worth at the recorded reserves. */
  pt: TokenAmount;
  /** USTRY the shares are worth at the recorded reserves. */
  asset: TokenAmount;
};

/**
 * Client for one `spield-ustry-market`: the PT/USTRY AMM. PT and YT amounts are USD face (7
 * decimals); the pool's other leg and every payment are USTRY. Quotes are views on the series'
 * stored NAV and return `0` when the pool cannot fill the size; a real trade folds any newer NAV
 * first, so size minimum outputs with the `simulate*` helpers where you can.
 *
 * There is no automatic trustline. Admin, fee-scheduling and governance methods are deliberately absent.
 */
export class UstryMarketClient {
  private readonly decimals: number;
  readonly contract: string;

  constructor(
    private readonly config: UstrySeriesConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {
    if (!config.contracts.market) {
      throw new SpieldConfigurationError(`Series "${config.id}" has no PT/USTRY market deployed.`);
    }
    this.contract = config.contracts.market;
    this.decimals = config.decimals ?? 7;
  }

  // ------------------------------------------------------------------ reads

  async getReserves(): Promise<UstryMarketReserves> {
    const raw = await this.soroban.read<unknown[]>(this.contract, 'reserves');
    return {
      ptReserve: tokenAmount(toBig(raw?.[0]), 'PT', this.decimals),
      assetReserve: tokenAmount(toBig(raw?.[1]), 'USTRY', this.decimals),
    };
  }

  /** USTRY reserve valued in USD face at the stored high-water NAV. */
  async getAssetReserveUsd(): Promise<TokenAmount> {
    return tokenAmount(toBig(await this.soroban.read(this.contract, 'asset_reserve_usd')), 'USD', this.decimals);
  }

  /**
   * PT price in USD face per unit of face, SCALAR_12 (`999000000000` = 0.999). `0n` = no price.
   * This is dollars of face, not USTRY: one PT pays `factor / FACTOR_SCALE` USTRY at maturity.
   */
  async getPtPrice(): Promise<{ raw: bigint; value: number }> {
    const raw = toBig(await this.soroban.read(this.contract, 'pt_price'));
    return { raw, value: Number(raw) / Number(USTRY_PRICE_12) };
  }

  /**
   * Implied growth of the series' high-water NAV, as a percentage. It is a NAV-growth rate, not a
   * USD return during a drawdown. `null` when the market has no rate.
   */
  async getImpliedApyPct(): Promise<number | null> {
    const raw = toBig(await this.soroban.read(this.contract, 'implied_apy'));
    return raw > 0n ? (Number(raw) / Number(USTRY_PRICE_12)) * 100 : null;
  }

  /** Whether `buy_yt_exact_out` can mint now: fresh, non-drawdown NAV, series unpaused, market open. */
  async isYtEntryOpen(): Promise<boolean> {
    return Boolean(await this.soroban.read(this.contract, 'yt_entry_open'));
  }

  /** `false` after an issuer clawback from the pool: trading is refused, LP exits pay pro-rata. */
  async isCustodyOk(): Promise<boolean> {
    return Boolean(await this.soroban.read(this.contract, 'custody_ok'));
  }

  async isPaused(): Promise<boolean> {
    return Boolean(await this.soroban.read(this.contract, 'is_paused'));
  }

  async getTotalShares(): Promise<TokenAmount> {
    return tokenAmount(toBig(await this.soroban.read(this.contract, 'total_shares')), 'LP', this.decimals);
  }

  /** Unix seconds; the market stops trading here. */
  async getExpiry(): Promise<number> {
    return toNum(await this.soroban.read(this.contract, 'expiry'));
  }

  async getLpPosition(owner: string): Promise<UstryLpPosition> {
    const raw = await this.soroban.read<unknown[]>(this.contract, 'lp_position', [addr(owner)]);
    return {
      shares: tokenAmount(toBig(raw?.[0]), 'LP', this.decimals),
      pt: tokenAmount(toBig(raw?.[1]), 'PT', this.decimals),
      asset: tokenAmount(toBig(raw?.[2]), 'USTRY', this.decimals),
    };
  }

  private async quote(method: string, amount: Amount, symbol: string): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, method, [i128(assertPositiveAmount(amount, this.decimals))]);
    return tokenAmount(toBig(raw), symbol, this.decimals);
  }

  /** PT out for spending `assetIn` USTRY. `raw` is `0n` when the pool cannot fill it. */
  quoteBuyPt(assetIn: Amount) {
    return this.quote('quote_buy_pt', assetIn, 'PT');
  }

  /** USTRY out for selling `ptIn` PT. */
  quoteSellPt(ptIn: Amount) {
    return this.quote('quote_sell_pt', ptIn, 'USTRY');
  }

  /** USTRY the buyer pays for at least `ytOut` YT. Does not check that YT entry is open. */
  quoteBuyYt(ytOut: Amount) {
    return this.quote('quote_buy_yt', ytOut, 'USTRY');
  }

  /** The YT face `buyYtExactOut(ytOut)` delivers: at least `ytOut`, more if NAV rose since the market last traded. */
  quoteBuyYtFace(ytOut: Amount) {
    return this.quote('quote_buy_yt_face', ytOut, 'YT');
  }

  /** USTRY the seller receives for `ytIn` YT. */
  quoteSellYt(ytIn: Amount) {
    return this.quote('quote_sell_yt', ytIn, 'USTRY');
  }

  // ------------------------------------------------------------------ simulations
  //
  // The quote views price on the stored NAV. The real entry points fold any newer sample first, so
  // simulating one AS the trader gives the number that will actually execute. `null` whenever the
  // simulation cannot run (unaffordable size, unfillable pool, closed entry): fall back to the quote.

  /** PT the real `swap_exact_asset_for_pt` would pay `owner` for `assetIn` USTRY. */
  simulateBuyPt(owner: string, assetIn: bigint): Promise<bigint | null> {
    return this.soroban.simulateAs(owner, this.contract, 'swap_exact_asset_for_pt', [
      addr(owner), i128(assetIn), i128(0n), u32(0),
    ]);
  }

  /** USTRY the real `swap_exact_pt_for_asset` would pay `owner` for `ptIn` PT. */
  simulateSellPt(owner: string, ptIn: bigint): Promise<bigint | null> {
    return this.soroban.simulateAs(owner, this.contract, 'swap_exact_pt_for_asset', [
      addr(owner), i128(ptIn), i128(0n), u32(0),
    ]);
  }

  /** USTRY the real `buy_yt_exact_out` would charge `owner` for `ytOut` YT, given a `maxAssetIn` ceiling. */
  simulateBuyYt(owner: string, ytOut: bigint, maxAssetIn: bigint): Promise<bigint | null> {
    return this.soroban.simulateAs(owner, this.contract, 'buy_yt_exact_out', [
      addr(owner), i128(ytOut), i128(maxAssetIn), u32(0),
    ]);
  }

  /** USTRY the real `sell_yt_exact_in` would pay `owner` for `ytIn` YT. */
  simulateSellYt(owner: string, ytIn: bigint): Promise<bigint | null> {
    return this.soroban.simulateAs(owner, this.contract, 'sell_yt_exact_in', [
      addr(owner), i128(ytIn), i128(0n), u32(0),
    ]);
  }

  // ------------------------------------------------------------------ writes

  private async call(
    method: string,
    args: Parameters<SorobanClient['write']>[2],
    signer?: SpieldSigner,
  ): Promise<TransactionResult> {
    return this.soroban.write(this.contract, method, args, signer ?? this.signer);
  }

  /** Sell exactly `ptIn` PT for USTRY; reverts if the output is below `minAssetOut`. */
  async swapExactPtForAsset(input: {
    ptIn: Amount;
    minAssetOut?: Amount;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.call('swap_exact_pt_for_asset', [
      addr(owner),
      i128(assertPositiveAmount(input.ptIn, this.decimals)),
      i128(assertNonNegativeAmount(input.minAssetOut ?? 0n, this.decimals)),
      u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  /** Buy PT with exactly `assetIn` USTRY; reverts if fewer than `minPtOut` PT come back. */
  async swapExactAssetForPt(input: {
    assetIn: Amount;
    minPtOut?: Amount;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.call('swap_exact_asset_for_pt', [
      addr(owner),
      i128(assertPositiveAmount(input.assetIn, this.decimals)),
      i128(assertNonNegativeAmount(input.minPtOut ?? 0n, this.decimals)),
      u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  /**
   * Buy at least `ytOut` YT. The contract pulls `maxAssetIn` from the wallet, charges the real cost
   * and refunds the rest, so the wallet must hold `maxAssetIn`. Needs a fresh NAV.
   */
  async buyYtExactOut(input: {
    ytOut: Amount;
    maxAssetIn: Amount;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.call('buy_yt_exact_out', [
      addr(owner),
      i128(assertPositiveAmount(input.ytOut, this.decimals)),
      i128(assertPositiveAmount(input.maxAssetIn, this.decimals)),
      u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  /** Sell exactly `ytIn` YT for USTRY. Credited yield is not paid here; collect it with `claimYield`. */
  async sellYtExactIn(input: {
    ytIn: Amount;
    minAssetOut?: Amount;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.call('sell_yt_exact_in', [
      addr(owner),
      i128(assertPositiveAmount(input.ytIn, this.decimals)),
      i128(assertNonNegativeAmount(input.minAssetOut ?? 0n, this.decimals)),
      u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  /**
   * Add PT and USTRY in the pool's proportion. `minShares` 0 accepts only the pool's own 0.1% ratio
   * band. The amounts actually taken derive from live reserves, so a trade landing between
   * simulation and execution can make this revert; retry.
   */
  async addLiquidity(input: {
    ptIn: Amount;
    assetIn: Amount;
    minShares?: Amount;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.call('add_liquidity', [
      addr(owner),
      i128(assertPositiveAmount(input.ptIn, this.decimals)),
      i128(assertPositiveAmount(input.assetIn, this.decimals)),
      i128(assertNonNegativeAmount(input.minShares ?? 0n, this.decimals)),
    ], signer);
  }

  /** Burn LP shares for PT and USTRY. Open while paused, after expiry and during an oracle outage. */
  async removeLiquidity(input: {
    shares: Amount;
    minPtOut?: Amount;
    minAssetOut?: Amount;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.call('remove_liquidity', [
      addr(owner),
      i128(assertPositiveAmount(input.shares, this.decimals)),
      i128(assertNonNegativeAmount(input.minPtOut ?? 0n, this.decimals)),
      i128(assertNonNegativeAmount(input.minAssetOut ?? 0n, this.decimals)),
    ], signer);
  }
}
