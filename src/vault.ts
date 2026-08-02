import { assertPositiveAmount, tokenAmount, toBaseUnits } from './amount';
import { SpieldValidationError } from './errors';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, toNum, u64, type SorobanClient } from './soroban';
import type { SpieldNetworkConfig } from './config';
import type { TokenAmount, TransactionResult } from './types';

export type FixedReceipt = {
  receiptId: number;
  owner?: string;
  principal: TokenAmount;
  payout: TokenAmount;
  rateBps: number;
  ratePct: number;
  maturity: number;
  maturityDate: Date;
  open: boolean;
};

export type VaultStats = {
  ptInventory: TokenAmount;
  ytInventory: TokenAmount;
  totalLiability: TokenAmount;
  couponCapacity: TokenAmount;
  rateBps: number;
  ratePct: number;
  maturity: number;
  maturityDate: Date;
};

export type FixedRateQuote = {
  inputAmount: TokenAmount;
  payout: TokenAmount;
  coupon: TokenAmount;
  rateBps: number;
  ratePct: number;
  maturity?: number;
  maturityDate?: Date;
};

export class VaultClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  async quoteFixedRate(input: { amount: string | number }): Promise<FixedRateQuote> {
    const rawAmount = assertPositiveAmount(input.amount, this.network.decimals);
    const tuple = await this.soroban.read<unknown[]>(this.network.contracts.vault, 'quote', [i128(rawAmount)]);
    const [payout, coupon, rateBps] = tuple ?? [];
    const stats = await this.getStats().catch(() => null);
    return {
      inputAmount: tokenAmount(rawAmount, 'USDC', this.network.decimals),
      payout: tokenAmount(toBig(payout), 'USDC', this.network.decimals),
      coupon: tokenAmount(toBig(coupon), 'USDC', this.network.decimals),
      rateBps: toNum(rateBps),
      ratePct: toNum(rateBps) / 100,
      maturity: stats?.maturity,
      maturityDate: stats?.maturityDate,
    };
  }

  async getStats(): Promise<VaultStats> {
    const raw = await this.soroban.read<Record<string, unknown>>(this.network.contracts.vault, 'stats');
    return {
      ptInventory: tokenAmount(toBig(raw.pt_inventory), 'PT', this.network.decimals),
      ytInventory: tokenAmount(toBig(raw.yt_inventory), 'YT', this.network.decimals),
      totalLiability: tokenAmount(toBig(raw.total_liability), 'USDC', this.network.decimals),
      couponCapacity: tokenAmount(toBig(raw.coupon_capacity), 'PT', this.network.decimals),
      rateBps: toNum(raw.rate_bps),
      ratePct: toNum(raw.rate_bps) / 100,
      maturity: toNum(raw.maturity),
      maturityDate: new Date(toNum(raw.maturity) * 1000),
    };
  }

  async getReceipt(input: { receiptId: number }): Promise<FixedReceipt | null> {
    if (!Number.isInteger(input.receiptId) || input.receiptId < 0) {
      throw new SpieldValidationError('receiptId must be a non-negative integer.');
    }
    try {
      const raw = await this.soroban.read<Record<string, unknown>>(this.network.contracts.vault, 'get_receipt', [
        u64(input.receiptId),
      ]);
      return this.mapReceipt(input.receiptId, raw);
    } catch {
      return null;
    }
  }

  async getOwnerReceipts(input: { owner: string; maxScan?: number }): Promise<FixedReceipt[]> {
    const receipts: FixedReceipt[] = [];
    let misses = 0;
    const maxScan = input.maxScan ?? 64;
    for (let id = 0; id < maxScan && misses < 5; id += 1) {
      const receipt = await this.getReceipt({ receiptId: id });
      if (!receipt) {
        misses += 1;
        continue;
      }
      misses = 0;
      if (receipt.owner === input.owner && receipt.open) receipts.push(receipt);
    }
    return receipts;
  }

  canRedeemReceipt(receipt: Pick<FixedReceipt, 'open' | 'maturity'>, now = Date.now()): boolean {
    return receipt.open && now >= receipt.maturity * 1000;
  }

  async deposit(input: { amount: string | number; signer?: SpieldSigner }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const wallet = await signer?.getAddress();
    if (!wallet) throw new SpieldValidationError('A signer is required to deposit.');
    return this.soroban.write(
      this.network.contracts.vault,
      'deposit',
      [addr(wallet), i128(assertPositiveAmount(input.amount, this.network.decimals))],
      signer,
    );
  }

  async redeemReceipt(input: { receiptId: number; signer?: SpieldSigner }): Promise<TransactionResult> {
    return this.soroban.write(this.network.contracts.vault, 'redeem', [u64(input.receiptId)], input.signer ?? this.signer);
  }

  async harvest(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    return this.soroban.write(this.network.contracts.vault, 'harvest', [], input.signer ?? this.signer);
  }

  private mapReceipt(receiptId: number, raw: Record<string, unknown>): FixedReceipt {
    const maturity = toNum(raw.maturity);
    return {
      receiptId,
      owner: raw.owner ? String(raw.owner) : undefined,
      principal: tokenAmount(toBig(raw.principal), 'USDC', this.network.decimals),
      payout: tokenAmount(toBig(raw.payout), 'USDC', this.network.decimals),
      rateBps: toNum(raw.rate_bps),
      ratePct: toNum(raw.rate_bps) / 100,
      maturity,
      maturityDate: new Date(maturity * 1000),
      open: Boolean(raw.open),
    };
  }
}

export const parseVaultAmount = (amount: string | number, decimals = 7) => toBaseUnits(amount, decimals);
