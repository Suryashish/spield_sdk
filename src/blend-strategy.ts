import { assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import { addr, i128, toBig, toNum, type SorobanClient } from './soroban';
import type { TokenAmount } from './types';

export type BlendStrategyRateBound = {
  lastRate: bigint;
  lastTimestamp: number;
  maxAprBps: number;
};

export type BlendStrategyState = {
  currentRate: bigint;
  totalShares: TokenAmount;
  availableLiquidity: TokenAmount;
  underlying: string;
  pool: string;
  rateBound: BlendStrategyRateBound;
};

/** Read client for the Blend adapter behind SR. */
export class BlendStrategyClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
  ) {}

  private get contract() {
    return this.network.contracts.strategy;
  }

  async getAvailableLiquidity(): Promise<TokenAmount> {
    const value = await this.soroban.read(this.contract, 'available_liquidity');
    return tokenAmount(toBig(value), 'USDC', this.network.decimals);
  }

  /**
   * **BLND accrued to the protocol and not yet claimed.**
   *
   * Measured on mainnet 2026-08-30: Blend allocates emissions to XLM *suppliers* and USDC
   * *borrowers*, not USDC suppliers — which is the side Spield is on — so this reads `0` and has
   * never been anything else. Allocations carry an expiration and rotate each cycle, so it will not
   * necessarily stay zero.
   *
   * Claiming is permissionless and pays a destination fixed in contract storage, so an integrator
   * can trigger it but can never redirect it.
   */
  async getClaimableEmissions(): Promise<TokenAmount> {
    try {
      const value = await this.soroban.read(this.contract, 'claimable_emissions');
      return tokenAmount(toBig(value), 'BLND', this.network.decimals);
    } catch {
      return tokenAmount(0n, 'BLND', this.network.decimals);
    }
  }

  /**
   * **What the whole Blend position is really worth**, live rate, no monotonicity guard, no write.
   * Unlike {@link getPositionValue} this keeps answering while a rate decrease has exits frozen.
   */
  async getPositionValueUnguarded(): Promise<TokenAmount | null> {
    try {
      const value = await this.soroban.read(this.contract, 'position_value_unguarded');
      return tokenAmount(toBig(value), 'USDC', this.network.decimals);
    } catch {
      return null;
    }
  }

  async getRateBound(): Promise<BlendStrategyRateBound> {
    const tuple = await this.soroban.read<unknown[]>(this.contract, 'rate_bound');
    const [lastRate, lastTimestamp, maxAprBps] = tuple ?? [];
    return {
      lastRate: toBig(lastRate),
      lastTimestamp: toNum(lastTimestamp),
      maxAprBps: toNum(maxAprBps),
    };
  }

  async getPositionValue(input: { shares: string | number | bigint }): Promise<TokenAmount> {
    const shares = assertPositiveAmount(input.shares, this.network.decimals);
    const value = await this.soroban.read(this.contract, 'position_value', [i128(shares)]);
    return tokenAmount(toBig(value), 'USDC', this.network.decimals);
  }

  async getState(): Promise<BlendStrategyState> {
    const [currentRate, shares, liquidity, underlying, pool, rateBound] = await Promise.all([
      this.soroban.read(this.contract, 'current_rate'),
      this.soroban.read(this.contract, 'total_shares'),
      this.getAvailableLiquidity(),
      this.soroban.read(this.contract, 'underlying'),
      this.soroban.read(this.contract, 'pool'),
      this.getRateBound(),
    ]);
    return {
      currentRate: toBig(currentRate),
      totalShares: tokenAmount(toBig(shares), 'STRATEGY_SHARES', this.network.decimals),
      availableLiquidity: liquidity,
      underlying: String(underlying),
      pool: String(pool),
      rateBound,
    };
  }
}
