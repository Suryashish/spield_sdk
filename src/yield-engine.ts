import { assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, toNum, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';
import { signerAddress } from './internal';

export type UserInterest = {
  index: bigint;
  accrued: TokenAmount;
  withdrawn: TokenAmount;
};

export type YieldSolvency = {
  held: TokenAmount;
  needed: TokenAmount;
  surplus: TokenAmount;
  solvent: boolean;
};

export type YieldState = YieldSolvency & {
  totalPy: TokenAmount;
  totalAccrued: TokenAmount;
  pyIndex: bigint;
  yieldFeeBps: number;
  yieldFeePct: number;
  expiry: number;
  expiryDate: Date;
  expired: boolean;
  paused: boolean;
};

/** Client for the PT/YT engine. The engine contract itself is the YT token. */
export class YieldEngineClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  private get contract() {
    return this.network.contracts.yieldEngine;
  }

  async getYtBalance(input: { owner: string }): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, 'balance', [addr(input.owner)]);
    return tokenAmount(toBig(raw), 'YT', this.network.decimals);
  }

  async getClaimableInterest(input: { owner: string }): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, 'claimable_interest', [addr(input.owner)]);
    return tokenAmount(toBig(raw), 'SR', this.network.decimals);
  }

  async getInterest(input: { owner: string }): Promise<UserInterest> {
    const raw = await this.soroban.read<Record<string, unknown>>(this.contract, 'interest_of', [addr(input.owner)]);
    return {
      index: toBig(raw.index),
      accrued: tokenAmount(toBig(raw.accrued), 'SR', this.network.decimals),
      withdrawn: tokenAmount(toBig(raw.withdrawn), 'SR', this.network.decimals),
    };
  }

  /**
   * The index value-moving paths price on (`py_index_current`). Unlike `py_index` it first syncs SR
   * from the strategy, so it can run ahead of the pure view; it is only simulated here, never
   * written. `null` on a deployment predating the entry point.
   */
  async getPyIndexCurrent(): Promise<bigint | null> {
    try {
      return toBig(await this.soroban.read(this.contract, 'py_index_current'));
    } catch {
      return null;
    }
  }

  async getSolvency(): Promise<YieldSolvency> {
    const tuple = await this.soroban.read<unknown[]>(this.contract, 'solvency');
    const [heldRaw, neededRaw, surplusRaw] = tuple ?? [];
    const held = toBig(heldRaw);
    const needed = toBig(neededRaw);
    return {
      held: tokenAmount(held, 'SR', this.network.decimals),
      needed: tokenAmount(needed, 'SR', this.network.decimals),
      surplus: tokenAmount(toBig(surplusRaw), 'SR', this.network.decimals),
      solvent: held >= needed,
    };
  }

  async getState(): Promise<YieldState> {
    const [solvency, totalPyRaw, totalAccruedRaw, indexRaw, feeRaw, expiryRaw, expired, paused] = await Promise.all([
      this.getSolvency(),
      this.soroban.read(this.contract, 'total_py'),
      this.soroban.read(this.contract, 'total_accrued'),
      this.soroban.read(this.contract, 'py_index'),
      this.soroban.read(this.contract, 'yield_fee_bps'),
      this.soroban.read(this.contract, 'expiry'),
      this.soroban.read<boolean>(this.contract, 'is_expired'),
      this.soroban.read<boolean>(this.contract, 'is_paused'),
    ]);
    const expiry = toNum(expiryRaw);
    const yieldFeeBps = toNum(feeRaw);
    return {
      ...solvency,
      totalPy: tokenAmount(toBig(totalPyRaw), 'PT/YT', this.network.decimals),
      totalAccrued: tokenAmount(toBig(totalAccruedRaw), 'SR', this.network.decimals),
      pyIndex: toBig(indexRaw),
      yieldFeeBps,
      yieldFeePct: yieldFeeBps / 100,
      expiry,
      expiryDate: new Date(expiry * 1000),
      expired,
      paused,
    };
  }

  async mintPy(input: {
    srIn: string | number | bigint;
    receiver?: string;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const from = await signerAddress(signer);
    return this.soroban.write(this.contract, 'mint_py', [
      addr(from),
      addr(input.receiver ?? from),
      i128(assertPositiveAmount(input.srIn, this.network.decimals)),
    ], signer);
  }

  async redeemPy(input: {
    amount: string | number | bigint;
    receiver?: string;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const from = await signerAddress(signer);
    return this.soroban.write(this.contract, 'redeem_py', [
      addr(from),
      addr(input.receiver ?? from),
      i128(assertPositiveAmount(input.amount, this.network.decimals)),
    ], signer);
  }

  async claimYield(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'redeem_due_interest', [addr(owner)], signer);
  }

  async transferYt(input: {
    to: string;
    amount: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const from = await signerAddress(signer);
    return this.soroban.write(this.contract, 'transfer', [
      addr(from),
      addr(input.to),
      i128(assertPositiveAmount(input.amount, this.network.decimals)),
    ], signer);
  }

  /** Permissionless expiry-index stamp; only succeeds at or after expiry. */
  stampExpiryIndex(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    return this.soroban.write(this.contract, 'stamp_expiry_index', [], input.signer ?? this.signer);
  }

  /** Keep both a holder's YT balance and interest entries alive. Permissionless on the latest ABI. */
  async bumpHolder(input: { owner?: string; signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const signerOwner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'bump_holder', [addr(input.owner ?? signerOwner)], signer);
  }
}
