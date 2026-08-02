import { assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, toNum, u64, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';

export type PositionValue = {
  positionId: number;
  principal: TokenAmount;
  claimableYield: TokenAmount;
  ptAmount: TokenAmount;
  ytAmount: TokenAmount;
  open: boolean;
  redeemable: boolean;
};

export type SolvencyStatus = {
  backing: TokenAmount;
  principal: TokenAmount;
  unclaimed: TokenAmount;
  solvent: boolean;
  backingRatio: number | null;
};

export class WrapperClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  async getPositionValue(input: { positionId: number }): Promise<PositionValue | null> {
    try {
      const raw = await this.soroban.read<Record<string, unknown>>(this.network.contracts.wrapper, 'position_value', [
        u64(input.positionId),
      ]);
      return this.mapPosition(input.positionId, raw, await this.getMaturity().catch(() => 0));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PositionNotFound') || /Error\(Contract, ?#20\)/.test(msg)) return null;
      throw err;
    }
  }

  async getPositions(input: { owner: string; maxScan?: number; missStreakLimit?: number }): Promise<PositionValue[]> {
    const positions: PositionValue[] = [];
    let misses = 0;
    const maxScan = input.maxScan ?? 128;
    const missStreakLimit = input.missStreakLimit ?? 12;
    for (let id = 0; id < maxScan && misses < missStreakLimit; id += 1) {
      let raw: Record<string, unknown> | undefined;
      try {
        raw = await this.soroban.read<Record<string, unknown>>(this.network.contracts.wrapper, 'get_position', [u64(id)]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('PositionNotFound') || /Error\(Contract, ?#20\)/.test(msg)) {
          // Position slot is empty — count as a miss toward the streak limit.
          misses += 1;
          continue;
        }
        // XDR / protocol-version parse errors: the position exists on-chain but
        // the local stellar-sdk cannot decode it yet.  Skip it without inflating
        // the miss streak so the rest of the range is still scanned.
        if (msg.includes('version mismatch') || msg.includes('could not be parsed') || err instanceof TypeError) {
          continue;
        }
        throw err;
      }
      misses = 0;
      if (String(raw.owner) !== input.owner) continue;
      let value: PositionValue | null = null;
      try {
        value = await this.getPositionValue({ positionId: id });
      } catch {
        // If position_value also fails to parse, skip this position silently.
        continue;
      }
      if (value && (value.open || value.ptAmount.raw > 0n || value.ytAmount.raw > 0n)) positions.push(value);
    }
    return positions;
  }


  async getSolvency(): Promise<SolvencyStatus> {
    const tuple = await this.soroban.read<unknown[]>(this.network.contracts.wrapper, 'solvency');
    const [backingRaw, principalRaw, unclaimedRaw] = tuple ?? [];
    const backing = toBig(backingRaw);
    const principal = toBig(principalRaw);
    return {
      backing: tokenAmount(backing, 'USDC', this.network.decimals),
      principal: tokenAmount(principal, 'USDC', this.network.decimals),
      unclaimed: tokenAmount(toBig(unclaimedRaw), 'USDC', this.network.decimals),
      solvent: backing >= principal,
      backingRatio: principal > 0n ? Number(backing) / Number(principal) : null,
    };
  }

  async getMaturity(): Promise<number> {
    return toNum(await this.soroban.read<unknown>(this.network.contracts.wrapper, 'maturity'));
  }

  async getCurrentRate(): Promise<bigint | null> {
    try {
      return toBig(await this.soroban.read<unknown>(this.network.contracts.strategy, 'current_rate'));
    } catch {
      return null;
    }
  }

  async isPaused(): Promise<boolean> {
    return this.soroban.read<boolean>(this.network.contracts.wrapper, 'is_paused');
  }

  canRedeemPt(position: Pick<PositionValue, 'open'>, maturity: number, now = Date.now()): boolean {
    return position.open && now >= maturity * 1000;
  }

  async mint(input: { amount: string | number; signer?: SpieldSigner }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const wallet = await signer?.getAddress();
    if (!wallet) throw new Error('A signer is required to mint.');
    return this.soroban.write(
      this.network.contracts.wrapper,
      'mint',
      [addr(wallet), i128(assertPositiveAmount(input.amount, this.network.decimals))],
      signer,
    );
  }

  async claimYield(input: { positionId: number; signer?: SpieldSigner }): Promise<TransactionResult> {
    return this.soroban.write(this.network.contracts.wrapper, 'claim_yield', [u64(input.positionId)], input.signer ?? this.signer);
  }

  async redeemPt(input: { positionId: number; amount: string | number; signer?: SpieldSigner }): Promise<TransactionResult> {
    return this.soroban.write(
      this.network.contracts.wrapper,
      'redeem_pt',
      [u64(input.positionId), i128(assertPositiveAmount(input.amount, this.network.decimals))],
      input.signer ?? this.signer,
    );
  }

  async combineAndRedeem(input: { positionId: number; amount: string | number; signer?: SpieldSigner }): Promise<TransactionResult> {
    return this.soroban.write(
      this.network.contracts.wrapper,
      'combine_and_redeem',
      [u64(input.positionId), i128(assertPositiveAmount(input.amount, this.network.decimals))],
      input.signer ?? this.signer,
    );
  }

  private mapPosition(positionId: number, raw: Record<string, unknown>, maturity: number): PositionValue {
    return {
      positionId,
      principal: tokenAmount(toBig(raw.principal), 'USDC', this.network.decimals),
      claimableYield: tokenAmount(toBig(raw.claimable_yield), 'USDC', this.network.decimals),
      ptAmount: tokenAmount(toBig(raw.pt_amount), 'PT', this.network.decimals),
      ytAmount: tokenAmount(toBig(raw.yt_amount), 'YT', this.network.decimals),
      open: Boolean(raw.open),
      redeemable: Boolean(raw.open) && Date.now() >= maturity * 1000,
    };
  }
}
