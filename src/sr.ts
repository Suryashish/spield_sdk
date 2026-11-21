import { assertNonNegativeAmount, assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';
import { signerAddress } from './internal';

export const SCALAR_12 = 10n ** 12n;

/** SR's own tolerance when it compares the realizable rate with its high-water mark (`ensure_no_realizable_loss`). */
export const SR_LOSS_DUST = 1_000n;

/** The stored high-water exchange rate and what the venue would actually redeem per share. */
export type SrRateSnapshot = {
  highWater: bigint;
  /** `0n` when nothing is issued or the venue reports no value. */
  realizable: bigint;
  /** True when `deposit_checked` would refuse: the venue is below its high-water mark beyond SR's dust band. */
  lossRecognized: boolean;
};

/** Convert a 12-decimal fixed-point contract scalar (price, rate, APY) to a JS number. */
export const fromScalar12 = (v: bigint): number => Number(v) / Number(SCALAR_12);

export type SrState = {
  exchangeRate: bigint;
  exchangeRateNumber: number;
  totalSupply: TokenAmount;
  totalAssets: TokenAmount;
  maxRedeemable: TokenAmount | null;
  depositCap: TokenAmount | null;
  depositHeadroom: TokenAmount | null;
  /**
   * Cost basis the deposit cap is measured against (`total_principal`). `null` on a deployment that
   * predates the view, where the cap is measured against `totalAssets` instead.
   */
  totalPrincipal: TokenAmount | null;
  /** True when the configured TVL cap, rather than a pause, blocks every new deposit. */
  depositCapReached: boolean;
  paused: boolean;
};

/** Client for Spield's Standardized Return (SR) share token. */
export class StandardizedReturnClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  private get contract() {
    return this.network.contracts.sr;
  }

  async getExchangeRate(): Promise<bigint> {
    return toBig(await this.soroban.read(this.contract, 'exchange_rate'));
  }

  /**
   * **The honest twin of {@link getExchangeRate} — what a share is ACTUALLY worth.**
   *
   * `exchange_rate` is a high-water mark: it ratchets up and never falls. That stops the protocol
   * repricing on a transient dip, but it means every value built on it — `previewRedeem`,
   * `getAssetsOf` — reports MORE underlying than a redemption pays once Blend has taken a real loss.
   *
   * This reads the venue with no monotonicity guard, so unlike the guarded paths it keeps answering
   * while exits are frozen — which is exactly when somebody needs the number.
   *
   * Returns `0n` on a deployment predating it. Sitting slightly ABOVE `exchange_rate` in normal
   * operation is expected (it sees accrual the stored rate has not synced); only the other
   * direction is interesting.
   */
  async getRealizableRate(): Promise<bigint> {
    try {
      return toBig(await this.soroban.read(this.contract, 'realizable_rate'));
    } catch {
      return 0n;
    }
  }

  /** A holder's actual pro-rata claim. See {@link getRealizableRate}. `null` if unavailable. */
  async getRealizableValue(input: { shares: string | number | bigint }): Promise<TokenAmount | null> {
    const shares = assertPositiveAmount(input.shares, this.network.decimals);
    try {
      const value = await this.soroban.read(this.contract, 'realizable_value', [i128(shares)]);
      return tokenAmount(toBig(value), 'USDC', this.network.decimals);
    } catch {
      return null;
    }
  }

  /**
   * The stored high-water rate beside the venue's realizable rate, in one call. Returns `null` on a
   * deployment predating `rate_snapshot`; fall back to {@link getRealizableRate} then.
   */
  async getRateSnapshot(): Promise<SrRateSnapshot | null> {
    try {
      const tuple = await this.soroban.read<unknown[]>(this.contract, 'rate_snapshot');
      const [highWater, realizable] = tuple ?? [];
      const hw = toBig(highWater);
      const real = toBig(realizable);
      return { highWater: hw, realizable: real, lossRecognized: real > 0n && real + SR_LOSS_DUST < hw };
    } catch {
      return null;
    }
  }

  srToUnderlying(shares: bigint, rate: bigint): bigint {
    return rate > 0n ? (shares * rate) / SCALAR_12 : 0n;
  }

  underlyingToSr(amount: bigint, rate: bigint): bigint {
    return rate > 0n ? (amount * SCALAR_12) / rate : 0n;
  }

  async previewDeposit(input: { amount: string | number | bigint }): Promise<TokenAmount> {
    const amount = assertPositiveAmount(input.amount, this.network.decimals);
    const raw = await this.soroban.read(this.contract, 'preview_deposit', [i128(amount)]);
    return tokenAmount(toBig(raw), 'SR', this.network.decimals);
  }

  async previewRedeem(input: { shares: string | number | bigint }): Promise<TokenAmount> {
    const shares = assertPositiveAmount(input.shares, this.network.decimals);
    const raw = await this.soroban.read(this.contract, 'preview_redeem', [i128(shares)]);
    return tokenAmount(toBig(raw), 'USDC', this.network.decimals);
  }

  async getBalance(input: { owner: string }): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, 'balance', [addr(input.owner)]);
    return tokenAmount(toBig(raw), 'SR', this.network.decimals);
  }

  async getAssetsOf(input: { owner: string }): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, 'assets_of', [addr(input.owner)]);
    return tokenAmount(toBig(raw), 'USDC', this.network.decimals);
  }

  async getState(): Promise<SrState> {
    const [rateRaw, supplyRaw, assetsRaw, maxRaw, capRaw, headroomRaw, paused, principalRaw] = await Promise.all([
      this.soroban.read(this.contract, 'exchange_rate'),
      this.soroban.read(this.contract, 'total_supply'),
      this.soroban.read(this.contract, 'total_assets'),
      this.soroban.read(this.contract, 'max_redeemable'),
      this.soroban.read(this.contract, 'deposit_cap'),
      this.soroban.read(this.contract, 'deposit_headroom'),
      this.soroban.read<boolean>(this.contract, 'is_paused'),
      // Newer deployments only. A missing view must not fail the whole read.
      this.soroban.read(this.contract, 'total_principal').catch(() => null),
    ]);
    const rate = toBig(rateRaw);
    const max = toBig(maxRaw);
    const cap = toBig(capRaw);
    // An older binary measures the cap against mark-to-market assets, so headroom can come back
    // negative once yield pushes assets past the cap. Nothing can be deposited then: report 0.
    const headroom = toBig(headroomRaw) > 0n ? toBig(headroomRaw) : 0n;
    return {
      exchangeRate: rate,
      exchangeRateNumber: Number(rate) / Number(SCALAR_12),
      totalSupply: tokenAmount(toBig(supplyRaw), 'SR', this.network.decimals),
      totalAssets: tokenAmount(toBig(assetsRaw), 'USDC', this.network.decimals),
      maxRedeemable: max === (1n << 127n) - 1n ? null : tokenAmount(max, 'SR', this.network.decimals),
      depositCap: cap === 0n ? null : tokenAmount(cap, 'USDC', this.network.decimals),
      depositHeadroom: cap === 0n ? null : tokenAmount(headroom, 'USDC', this.network.decimals),
      totalPrincipal: principalRaw === null || principalRaw === undefined
        ? null
        : tokenAmount(toBig(principalRaw), 'USDC', this.network.decimals),
      depositCapReached: cap > 0n && headroom === 0n,
      paused,
    };
  }

  async deposit(input: {
    amount: string | number | bigint;
    receiver?: string;
    minSharesOut?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const from = await signerAddress(signer);
    return this.soroban.write(this.contract, 'deposit', [
      addr(from),
      addr(input.receiver ?? from),
      i128(assertPositiveAmount(input.amount, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minSharesOut ?? 0n, this.network.decimals)),
    ], signer);
  }

  /**
   * Like {@link deposit}, but refuses (`VenueLossRecognized`, #109) while the Blend position is below
   * SR's high-water rate. The fixed-rate vault uses this entry point; ordinary deposits do not.
   * Deployments predating it do not have the method.
   */
  async depositChecked(input: {
    amount: string | number | bigint;
    receiver?: string;
    minSharesOut?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const from = await signerAddress(signer);
    return this.soroban.write(this.contract, 'deposit_checked', [
      addr(from),
      addr(input.receiver ?? from),
      i128(assertPositiveAmount(input.amount, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minSharesOut ?? 0n, this.network.decimals)),
    ], signer);
  }

  async redeem(input: {
    shares: string | number | bigint;
    receiver?: string;
    minUnderlyingOut?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const from = await signerAddress(signer);
    return this.soroban.write(this.contract, 'redeem', [
      addr(from),
      addr(input.receiver ?? from),
      i128(assertPositiveAmount(input.shares, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minUnderlyingOut ?? 0n, this.network.decimals)),
    ], signer);
  }

  async redeemPartial(input: {
    shares: string | number | bigint;
    receiver?: string;
    minUnderlyingOut?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const from = await signerAddress(signer);
    return this.soroban.write(this.contract, 'redeem_partial', [
      addr(from),
      addr(input.receiver ?? from),
      i128(assertPositiveAmount(input.shares, this.network.decimals)),
      i128(assertNonNegativeAmount(input.minUnderlyingOut ?? 0n, this.network.decimals)),
    ], signer);
  }

  /** Permissionless update of SR's stored high-water exchange rate. */
  syncRate(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    return this.soroban.write(this.contract, 'sync_rate', [], input.signer ?? this.signer);
  }

  /** Permissionless keep-alive for an SR holder's persistent balance entry. */
  bumpHolder(input: { owner?: string; signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    return signerAddress(signer).then((signerOwner) => this.soroban.write(
      this.contract,
      'bump_holder',
      [addr(input.owner ?? signerOwner)],
      signer,
    ));
  }
}
