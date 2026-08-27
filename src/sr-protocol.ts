import type { SrMarketClient } from './sr-market';
import type { StandardizedReturnClient } from './sr';
import type { SrVaultClient } from './sr-vault';
import type { YieldEngineClient } from './yield-engine';

export class SrProtocolClient {
  constructor(
    private readonly sr: StandardizedReturnClient,
    private readonly strategy: BlendStrategyClient,
    private readonly yieldEngine: YieldEngineClient,
    private readonly market: SrMarketClient,
    private readonly vault: SrVaultClient,
  ) {}

  async getHealth() {
    const [sr, strategy, yieldEngine, market, vault] = await Promise.all([
      this.sr.getState(),
      this.strategy.getState(),
      this.yieldEngine.getState(),
      this.market.getStats(),
      this.vault.getStats(),
    ]);
    return { sr, strategy, yieldEngine, market, vault };
  }

  getSolvency() {
    return this.yieldEngine.getSolvency();
  }
}
import type { BlendStrategyClient } from './blend-strategy';
