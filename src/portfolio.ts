import { tokenAmount } from './amount';
import type { LpPosition, MarketClient } from './market';
import type { TokensClient } from './tokens';
import type { FixedReceipt, VaultClient } from './vault';
import type { PositionValue, WrapperClient } from './wrapper';

export type Portfolio = {
  owner: string;
  balances: Awaited<ReturnType<TokensClient['getBalances']>>;
  wrapperPositions: PositionValue[];
  fixedReceipts: FixedReceipt[];
  lpPosition: LpPosition | null;
  totals: {
    principal: ReturnType<typeof tokenAmount>;
    claimableYield: ReturnType<typeof tokenAmount>;
    fixedPayout: ReturnType<typeof tokenAmount>;
  };
};

export class PortfolioClient {
  constructor(
    private readonly tokens: TokensClient,
    private readonly wrapper: WrapperClient,
    private readonly vault: VaultClient,
    private readonly market: MarketClient,
    private readonly decimals: number,
  ) {}

  async getPortfolio(input: {
    owner: string;
    maxPositionScan?: number;
    maxReceiptScan?: number;
  }): Promise<Portfolio> {
    const [balances, wrapperPositions, fixedReceipts, lpPosition] = await Promise.all([
      this.tokens.getBalances({ owner: input.owner }),
      this.wrapper.getPositions({ owner: input.owner, maxScan: input.maxPositionScan }),
      this.vault.getOwnerReceipts({ owner: input.owner, maxScan: input.maxReceiptScan }),
      this.market.getLpPosition({ owner: input.owner }),
    ]);

    const principal = wrapperPositions.reduce((sum, pos) => sum + pos.principal.raw, 0n);
    const claimableYield = wrapperPositions.reduce((sum, pos) => sum + pos.claimableYield.raw, 0n);
    const fixedPayout = fixedReceipts.reduce((sum, receipt) => sum + receipt.payout.raw, 0n);

    return {
      owner: input.owner,
      balances,
      wrapperPositions,
      fixedReceipts,
      lpPosition,
      totals: {
        principal: tokenAmount(principal, 'USDC', this.decimals),
        claimableYield: tokenAmount(claimableYield, 'USDC', this.decimals),
        fixedPayout: tokenAmount(fixedPayout, 'USDC', this.decimals),
      },
    };
  }

  async getPtReceipts(input: { owner: string; maxPositionScan?: number }) {
    return this.wrapper.getPositions({ owner: input.owner, maxScan: input.maxPositionScan });
  }

  async getYtReceipts(input: { owner: string; maxPositionScan?: number }) {
    return this.wrapper.getPositions({ owner: input.owner, maxScan: input.maxPositionScan });
  }
}
