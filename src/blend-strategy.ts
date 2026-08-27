import { assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import { addr, i128, toBig, toNum, type SorobanClient } from './soroban';
import type { TokenAmount } from './types';
import { requireV2 } from './v2-config';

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
    return requireV2(this.network).contracts.strategy;
  }

  async getAvailableLiquidity(): Promise<TokenAmount> {
    const value = await this.soroban.read(this.contract, 'available_liquidity');
    return tokenAmount(toBig(value), 'USDC', this.network.decimals);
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
