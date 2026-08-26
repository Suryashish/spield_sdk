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

  /**
   * The `b_rate` pinned at maturity, which caps all YT yield — or `null` while the term is still
   * running (or if nothing has touched the wrapper since maturity, so it is not pinned yet).
   *
   * YT earns for the term and no longer: once this is set, a matured YT generates no new yield.
   */
  async getMaturityRate(): Promise<bigint | null> {
    const raw = await this.soroban.read<unknown>(this.network.contracts.wrapper, 'maturity_rate');
    return raw === null || raw === undefined ? null : toBig(raw);
  }

  /**
   * **Permissionless upkeep.** Pin the `b_rate` that caps YT yield, at/after maturity.
   *
   * Blend keeps no rate history, so the rate at maturity has to be observed on-chain. Any
   * interaction at/after maturity pins it automatically, but until something does, a later first
   * call pins a slightly-too-high rate and pays out a little post-maturity growth. Running this
   * once, as close to maturity as possible, removes that drift.
   *
   * Needs no special authority — it can only ever reduce what YT can claim — and is idempotent:
   * calling it again returns the already-pinned rate and changes nothing. Reverts `NotMatured`
   * (#22) before maturity.
   */
  async stampMaturityRate(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    return this.soroban.write(
      this.network.contracts.wrapper,
      'stamp_maturity_rate',
      [],
      input.signer ?? this.signer,
    );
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

  /**
   * Redeem PT **by token balance**, with no position required — the exit for PT bought on the AMM.
   *
   * At/after maturity this burns `amount` PT from `holder` and pays them `amount` USDC 1:1. Use
   * this whenever the holder did not mint the PT themselves; {@link redeemPt} is position-gated and
   * reverts `PositionNotFound` (#20) for a market buyer.
   *
   * Reverts `NotMatured` (#22) before maturity — PT only redeems at par once the term is over —
   * and `InsufficientBalance` (#23) if `amount` exceeds the principal outstanding protocol-wide.
   */
  async redeemPtBearer(input: {
    holder: string;
    amount: string | number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    return this.soroban.write(
      this.network.contracts.wrapper,
      'redeem_pt_bearer',
      [addr(input.holder), i128(assertPositiveAmount(input.amount, this.network.decimals))],
      input.signer ?? this.signer,
    );
  }

  /**
   * Cumulative PT burned through {@link redeemPtBearer}. PT conservation is
   * `Σ position.ptAmount === PT total supply + bearerRedeemed` — a bearer redeem burns supply
   * without touching any position record, so a monitor needs this term to balance the books.
   */
  async getBearerRedeemed(): Promise<TokenAmount> {
    const raw = await this.soroban.read<unknown>(this.network.contracts.wrapper, 'bearer_redeemed');
    return tokenAmount(toBig(raw), 'PT', this.network.decimals);
  }

  /**
   * Carve `amount` of principal out of a position into a **new position with the same owner**.
   * This is how you sell or hand over *part* of a holding.
   *
   * Pair it with {@link transferPosition}: the split moves no tokens (you still hold every PT and
   * YT), then the transfer moves the slice's legs and reassigns ownership.
   *
   * ```ts
   * // hold 50 PT + 50 YT as position 3; sell half on day 15 of a 30-day term
   * await wrapper.splitPosition({ positionId: 3, amount: '25' }); // -> new position id
   * await wrapper.transferPosition({ positionId: newId, to: buyer });
   * ```
   *
   * The split **settles first**, so the yield earned up to this instant is paid to you and the new
   * position earns strictly from here forward — the buyer never receives your past yield.
   *
   * The slice is proportional across the whole position (PT, YT and backing together); there is no
   * PT-only or YT-only split. Reverts `InvalidAmount` (#9) unless `0 < amount < principal` — moving
   * the whole position is {@link transferPosition} — and `SplitTooSmall` (#27) if the slice is too
   * small to carry a whole Blend share.
   */
  async splitPosition(input: {
    positionId: number;
    amount: string | number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    return this.soroban.write(
      this.network.contracts.wrapper,
      'split_position',
      [u64(input.positionId), i128(assertPositiveAmount(input.amount, this.network.decimals))],
      input.signer ?? this.signer,
    );
  }

  /**
   * Hand an entire position — its PT, its YT and its yield claim — to `to`. Use
   * {@link splitPosition} first to hand over only part of one.
   *
   * Note this does NOT settle first: any yield accrued since your last claim travels with the
   * position. Claim (or split, which settles) before transferring if you want to keep it.
   */
  async transferPosition(input: {
    positionId: number;
    to: string;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    return this.soroban.write(
      this.network.contracts.wrapper,
      'transfer_position',
      [u64(input.positionId), addr(input.to)],
      input.signer ?? this.signer,
    );
  }

  /**
   * How many positions are currently open. This is the basis of the wrapper's solvency dust band
   * (`open_positions + 4`), so a monitor can reproduce the exact tolerance the contract enforces.
   */
  async getOpenPositions(): Promise<number> {
    return toNum(await this.soroban.read<unknown>(this.network.contracts.wrapper, 'open_positions'));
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
