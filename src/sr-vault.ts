import { assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import { SpieldValidationError } from './errors';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, toNum, u64, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';
import { requireV2, signerAddress } from './v2-config';

export type SrFixedRateQuote = {
  input: TokenAmount;
  payout: TokenAmount;
  coupon: TokenAmount;
  rateBps: number;
  ratePct: number;
};

export type SrVaultStats = {
  ptInventory: TokenAmount;
  ytInventory: TokenAmount;
  totalLiability: TokenAmount;
  couponCapacity: TokenAmount;
  rateBps: number;
  ratePct: number;
  maturity: number;
  maturityDate: Date;
  openReceipts: number;
  paused: boolean;
};

export type SrVaultReceipt = {
  receiptId: number;
  owner: string;
  principal: TokenAmount;
  payout: TokenAmount;
  rateBps: number;
  ratePct: number;
  maturity: number;
  maturityDate: Date;
  open: boolean;
};

/** Fixed-rate USDC vault backed by v2 bearer PT inventory. */
export class SrVaultClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  private get contract() {
    return requireV2(this.network).contracts.vault;
  }

  async quoteFixedRate(input: { amount: string | number | bigint }): Promise<SrFixedRateQuote> {
    const amount = assertPositiveAmount(input.amount, this.network.decimals);
    const tuple = await this.soroban.read<unknown[]>(this.contract, 'quote', [i128(amount)]);
    const [payoutRaw, couponRaw, rateRaw] = tuple ?? [];
    const rateBps = toNum(rateRaw);
    return {
      input: tokenAmount(amount, 'USDC', this.network.decimals),
      payout: tokenAmount(toBig(payoutRaw), 'USDC', this.network.decimals),
      coupon: tokenAmount(toBig(couponRaw), 'USDC', this.network.decimals),
      rateBps,
      ratePct: rateBps / 100,
    };
  }

  async getStats(): Promise<SrVaultStats> {
    const [raw, paused] = await Promise.all([
      this.soroban.read<Record<string, unknown>>(this.contract, 'stats'),
      this.soroban.read<boolean>(this.contract, 'is_paused'),
    ]);
    const maturity = toNum(raw.maturity);
    const rateBps = toNum(raw.rate_bps);
    return {
      ptInventory: tokenAmount(toBig(raw.pt_inventory), 'PT', this.network.decimals),
      ytInventory: tokenAmount(toBig(raw.yt_inventory), 'YT', this.network.decimals),
      totalLiability: tokenAmount(toBig(raw.total_liability), 'USDC', this.network.decimals),
      couponCapacity: tokenAmount(toBig(raw.coupon_capacity), 'PT', this.network.decimals),
      rateBps,
      ratePct: rateBps / 100,
      maturity,
      maturityDate: new Date(maturity * 1000),
      openReceipts: toNum(raw.open_receipts),
      paused,
    };
  }

  async getReceipt(input: { receiptId: number }): Promise<SrVaultReceipt | null> {
    if (!Number.isSafeInteger(input.receiptId) || input.receiptId < 0) {
      throw new SpieldValidationError('receiptId must be a non-negative safe integer.');
    }
    try {
      const raw = await this.soroban.read<Record<string, unknown>>(this.contract, 'get_receipt', [u64(input.receiptId)]);
      const maturity = toNum(raw.maturity);
      const rateBps = toNum(raw.rate_bps);
      return {
        receiptId: input.receiptId,
        owner: String(raw.owner),
        principal: tokenAmount(toBig(raw.principal), 'USDC', this.network.decimals),
        payout: tokenAmount(toBig(raw.payout), 'USDC', this.network.decimals),
        rateBps,
        ratePct: rateBps / 100,
        maturity,
        maturityDate: new Date(maturity * 1000),
        open: Boolean(raw.open),
      };
    } catch {
      return null;
    }
  }

  async getOwnerReceipts(input: { owner: string; maxScan?: number }): Promise<SrVaultReceipt[]> {
    const maxScan = input.maxScan ?? 64;
    if (!Number.isSafeInteger(maxScan) || maxScan < 0) {
      throw new SpieldValidationError('maxScan must be a non-negative safe integer.');
    }
    const receipts: SrVaultReceipt[] = [];
    let misses = 0;
    for (let id = 0; id < maxScan && misses < 5; id += 1) {
      const receipt = await this.getReceipt({ receiptId: id });
      if (!receipt) {
        misses += 1;
      } else {
        misses = 0;
        if (receipt.owner === input.owner && receipt.open) receipts.push(receipt);
      }
    }
    return receipts;
  }

  async deposit(input: { amount: string | number | bigint; signer?: SpieldSigner }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'deposit', [
      addr(owner), i128(assertPositiveAmount(input.amount, this.network.decimals)),
    ], signer);
  }

  redeemReceipt(input: { receiptId: number; signer?: SpieldSigner }): Promise<TransactionResult> {
    if (!Number.isSafeInteger(input.receiptId) || input.receiptId < 0) {
      throw new SpieldValidationError('receiptId must be a non-negative safe integer.');
    }
    return this.soroban.write(this.contract, 'redeem', [u64(input.receiptId)], input.signer ?? this.signer);
  }

  /** Permissionless claim and reinvestment of the vault's YT yield. */
  harvest(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    return this.soroban.write(this.contract, 'harvest', [], input.signer ?? this.signer);
  }
}
