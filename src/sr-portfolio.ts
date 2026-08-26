import { tokenAmount } from './amount';
import type { SrMarketClient, SrLpPosition } from './sr-market';
import type { StandardizedReturnClient } from './sr';
import type { SrTokensClient } from './sr-tokens';
import type { SrVaultClient, SrVaultReceipt } from './sr-vault';
import type { UserInterest, YieldEngineClient } from './yield-engine';

export type SrPortfolio = {
  owner: string;
  balances: Awaited<ReturnType<SrTokensClient['getBalances']>>;
  srAsUsdc: ReturnType<typeof tokenAmount>;
  claimableYield: ReturnType<typeof tokenAmount>;
  claimableYieldAsUsdc: ReturnType<typeof tokenAmount>;
  interest: UserInterest;
  lpPosition: SrLpPosition;
  fixedReceipts: SrVaultReceipt[];
  hasPtTrustline: boolean;
};

export class SrPortfolioClient {
  constructor(
    private readonly tokens: SrTokensClient,
    private readonly sr: StandardizedReturnClient,
    private readonly yieldEngine: YieldEngineClient,
    private readonly market: SrMarketClient,
    private readonly vault: SrVaultClient,
    private readonly decimals: number,
  ) {}

  async getPortfolio(input: { owner: string; maxReceiptScan?: number }): Promise<SrPortfolio> {
    const [balances, rate, claimableYield, interest, lpPosition, fixedReceipts, trustline] = await Promise.all([
      this.tokens.getBalances({ owner: input.owner }),
      this.sr.getExchangeRate(),
      this.yieldEngine.getClaimableInterest({ owner: input.owner }),
      this.yieldEngine.getInterest({ owner: input.owner }),
      this.market.getLpPosition({ owner: input.owner }),
      this.vault.getOwnerReceipts({ owner: input.owner, maxScan: input.maxReceiptScan }),
      this.tokens.getPtTrustline({ owner: input.owner }),
    ]);
    return {
      owner: input.owner,
      balances,
      srAsUsdc: tokenAmount(this.sr.srToUnderlying(balances.sr.raw, rate), 'USDC', this.decimals),
      claimableYield,
      claimableYieldAsUsdc: tokenAmount(this.sr.srToUnderlying(claimableYield.raw, rate), 'USDC', this.decimals),
      interest,
      lpPosition,
      fixedReceipts,
      hasPtTrustline: trustline.ready,
    };
  }
}
