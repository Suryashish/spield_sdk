import { assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import { SpieldValidationError } from './errors';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, toNum, u64, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';
import { signerAddress } from './internal';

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
  /** USDC banked for receipts by the legacy all-or-nothing redemption path. New legs pay out directly. */
  totalCollected: TokenAmount;
  /** Flooring loss already realized by partial redemptions across open receipts. Tiny and bounded. */
  totalResidue: TokenAmount;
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
  /** USDC banked by the legacy all-or-nothing redemption (older receipts only). Paid out on the next redeem. */
  collected: TokenAmount;
  /**
   * USDC already paid to the owner by earlier partial redemption legs. Derived as
   * `payout - collected - remaining`, because the contract keeps it outside the receipt record.
   */
  paid: TokenAmount;
  /**
   * USDC the vault still owes this receipt: `payout - paid - collected`, after any loss haircut.
   * `0` once the receipt is closed.
   */
  remaining: TokenAmount;
};

/** Receipts are probed in batches this wide while scanning an owner's receipts. */
const RECEIPT_SCAN_BATCH = 16;

const isReceiptNotFound = (err: unknown) =>
  err instanceof Error && /Error\(Contract, #60\)/.test(`${err.message} ${String((err as { cause?: unknown }).cause ?? '')}`);

export type SrVaultSurplus = {
  sr: TokenAmount;
  yt: TokenAmount;
  usdc: TokenAmount;
};

const clampZero = (v: bigint) => (v > 0n ? v : 0n);

/** Fixed-rate USDC vault backed by v2 bearer PT inventory. */
export class SrVaultClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  private get contract() {
    return this.network.contracts.vault;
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
      totalCollected: tokenAmount(toBig(raw.total_collected), 'USDC', this.network.decimals),
      totalResidue: tokenAmount(toBig(raw.total_residue), 'USDC', this.network.decimals),
      couponCapacity: tokenAmount(toBig(raw.coupon_capacity), 'PT', this.network.decimals),
      rateBps,
      ratePct: rateBps / 100,
      maturity,
      maturityDate: new Date(maturity * 1000),
      openReceipts: toNum(raw.open_receipts),
      paused,
    };
  }

  /** The raw receipt record, or `null` when the id does not exist. Other failures are thrown. */
  private async fetchReceipt(receiptId: number): Promise<Record<string, unknown> | null> {
    try {
      const raw = await this.soroban.read<Record<string, unknown>>(this.contract, 'get_receipt', [u64(receiptId)]);
      return raw && typeof raw === 'object' ? raw : null;
    } catch (err) {
      if (isReceiptNotFound(err)) return null;
      throw err;
    }
  }

  private async shapeReceipt(receiptId: number, raw: Record<string, unknown>): Promise<SrVaultReceipt> {
    const maturity = toNum(raw.maturity);
    const rateBps = toNum(raw.rate_bps);
    const payout = toBig(raw.payout);
    const collected = toBig(raw.collected);
    const open = Boolean(raw.open);
    // `payout - paid - collected` lives in `redeem_remaining`; the receipt record has no `paid`.
    const remaining = open ? await this.remainingFor(receiptId, payout - collected) : 0n;
    const paid = open ? clampZero(payout - collected - remaining) : clampZero(payout - collected);
    return {
      receiptId,
      owner: String(raw.owner),
      principal: tokenAmount(toBig(raw.principal), 'USDC', this.network.decimals),
      payout: tokenAmount(payout, 'USDC', this.network.decimals),
      rateBps,
      ratePct: rateBps / 100,
      maturity,
      maturityDate: new Date(maturity * 1000),
      open,
      collected: tokenAmount(collected, 'USDC', this.network.decimals),
      paid: tokenAmount(paid, 'USDC', this.network.decimals),
      remaining: tokenAmount(remaining, 'USDC', this.network.decimals),
    };
  }

  /**
   * One receipt, or `null` when the id does not exist. The payout already reflects any recognized
   * venue-loss haircut. Other failures (RPC, archived entry) are thrown, not reported as "missing".
   */
  async getReceipt(input: { receiptId: number }): Promise<SrVaultReceipt | null> {
    this.assertReceiptId(input.receiptId);
    const raw = await this.fetchReceipt(input.receiptId);
    return raw ? this.shapeReceipt(input.receiptId, raw) : null;
  }

  /** Open receipts owned by `owner`, scanned from id 0 until five consecutive ids do not exist. */
  async getOwnerReceipts(input: { owner: string; maxScan?: number }): Promise<SrVaultReceipt[]> {
    const maxScan = input.maxScan ?? 64;
    if (!Number.isSafeInteger(maxScan) || maxScan < 0) {
      throw new SpieldValidationError('maxScan must be a non-negative safe integer.');
    }
    const mine: { id: number; raw: Record<string, unknown> }[] = [];
    let misses = 0;
    for (let start = 0; start < maxScan && misses < 5; start += RECEIPT_SCAN_BATCH) {
      const ids = Array.from({ length: Math.min(RECEIPT_SCAN_BATCH, maxScan - start) }, (_, i) => start + i);
      const batch = await Promise.all(ids.map((id) => this.fetchReceipt(id)));
      for (const [i, raw] of batch.entries()) {
        if (!raw) {
          misses += 1;
        } else {
          misses = 0;
          if (String(raw.owner) === input.owner && Boolean(raw.open)) mine.push({ id: ids[i], raw });
        }
        if (misses >= 5) break;
      }
    }
    // `redeem_remaining` is only worth a round trip for receipts that are actually the owner's.
    return Promise.all(mine.map(({ id, raw }) => this.shapeReceipt(id, raw)));
  }

  async deposit(input: { amount: string | number | bigint; signer?: SpieldSigner }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.soroban.write(this.contract, 'deposit', [
      addr(owner), i128(assertPositiveAmount(input.amount, this.network.decimals)),
    ], signer);
  }

  /**
   * Redeem a matured receipt. Each call pays the owner immediately for whatever the venue can
   * release, so a large receipt may need several calls; read `remaining` after each one.
   * Returns once the transaction confirms, not once the receipt is closed.
   */
  redeemReceipt(input: { receiptId: number; signer?: SpieldSigner }): Promise<TransactionResult> {
    if (!Number.isSafeInteger(input.receiptId) || input.receiptId < 0) {
      throw new SpieldValidationError('receiptId must be a non-negative safe integer.');
    }
    return this.soroban.write(this.contract, 'redeem', [u64(input.receiptId)], input.signer ?? this.signer);
  }

  /** Remaining USDC owed before a receipt can close (`payout - paid - collected`). `0` for a closed or unknown receipt. */
  async getRedeemRemaining(input: { receiptId: number }): Promise<TokenAmount> {
    this.assertReceiptId(input.receiptId);
    const receipt = await this.getReceipt(input);
    return tokenAmount(receipt?.remaining.raw ?? 0n, 'USDC', this.network.decimals);
  }

  /**
   * The vault's venue-loss factor, scaled 1e12. `1e12` means no loss; below it a loss was recognized,
   * new deposits revert (#108) and receipts redeem under a pro-rata haircut. `null` on a deployment
   * predating the view (treat as no loss).
   */
  async getLossFactor(): Promise<bigint | null> {
    try {
      return toBig(await this.soroban.read(this.contract, 'loss_factor'));
    } catch {
      return null;
    }
  }

  /** `redeem_remaining`, or `fallback` on a deployment that predates it. */
  private async remainingFor(receiptId: number, fallback: bigint): Promise<bigint> {
    try {
      return clampZero(toBig(await this.soroban.read(this.contract, 'redeem_remaining', [u64(receiptId)])));
    } catch {
      return clampZero(fallback);
    }
  }

  /** Read surplus SR, YT and USDC that the latest vault ABI can release after expiry. */
  async getSurplus(): Promise<SrVaultSurplus | null> {
    try {
      const tuple = await this.soroban.read<unknown[]>(this.contract, 'surplus');
      const [sr, yt, usdc] = tuple ?? [];
      return {
        sr: tokenAmount(toBig(sr), 'SR', this.network.decimals),
        yt: tokenAmount(toBig(yt), 'YT', this.network.decimals),
        usdc: tokenAmount(toBig(usdc), 'USDC', this.network.decimals),
      };
    } catch {
      return null;
    }
  }

  /** Permissionless keep-alive for a long-dated vault receipt. */
  bumpReceipt(input: { receiptId: number; signer?: SpieldSigner }): Promise<TransactionResult> {
    this.assertReceiptId(input.receiptId);
    return this.soroban.write(this.contract, 'bump_receipt', [u64(input.receiptId)], input.signer ?? this.signer);
  }

  /** Permissionless claim and reinvestment of the vault's YT yield. */
  harvest(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    return this.soroban.write(this.contract, 'harvest', [], input.signer ?? this.signer);
  }

  private assertReceiptId(receiptId: number) {
    if (!Number.isSafeInteger(receiptId) || receiptId < 0) {
      throw new SpieldValidationError('receiptId must be a non-negative safe integer.');
    }
  }
}
