import { assertPositiveAmount, fromBaseUnits, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, toNum, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';

const SCALE_12 = 10n ** 12n;

export type MarketStats = {
  ptReserve: TokenAmount;
  usdcReserve: TokenAmount;
  totalShares: TokenAmount;
  ptPrice: bigint;
  ptPriceNumber: number;
  impliedApy: bigint;
  impliedApyPct: number;
  feeBps: number;
  maturity: number;
  maturityDate: Date;
};

export type LpPosition = {
  shares: TokenAmount;
  ptClaim: TokenAmount;
  usdcClaim: TokenAmount;
};

export type SwapQuote = {
  input: TokenAmount;
  output: TokenAmount;
};

export type YtRoutePreview = {
  ytAmount: TokenAmount;
  usdcRecovered: TokenAmount;
  netCost: TokenAmount;
};

export class MarketClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  async getStats(): Promise<MarketStats> {
    const [reserves, ptPrice, impliedApy, feeBps, maturity, totalShares] = await Promise.all([
      this.soroban.read<unknown[]>(this.network.contracts.market, 'reserves'),
      this.soroban.read<unknown>(this.network.contracts.market, 'pt_price').catch(() => 0n),
      this.soroban.read<unknown>(this.network.contracts.market, 'implied_apy').catch(() => 0n),
      this.soroban.read<unknown>(this.network.contracts.market, 'fee_bps'),
      this.soroban.read<unknown>(this.network.contracts.market, 'maturity'),
      this.soroban.read<unknown>(this.network.contracts.market, 'total_shares'),
    ]);
    const [pt, usdc] = reserves ?? [];
    const maturityNum = toNum(maturity);
    return {
      ptReserve: tokenAmount(toBig(pt), 'PT', this.network.decimals),
      usdcReserve: tokenAmount(toBig(usdc), 'USDC', this.network.decimals),
      totalShares: tokenAmount(toBig(totalShares), 'LP', this.network.decimals),
      ptPrice: toBig(ptPrice),
      ptPriceNumber: fromScalar12(toBig(ptPrice)),
      impliedApy: toBig(impliedApy),
      impliedApyPct: fromScalar12(toBig(impliedApy)) * 100,
      feeBps: toNum(feeBps),
      maturity: maturityNum,
      maturityDate: new Date(maturityNum * 1000),
    };
  }

  async quoteBuyPt(input: { usdcIn: string | number }): Promise<SwapQuote> {
    const raw = assertPositiveAmount(input.usdcIn, this.network.decimals);
    const out = await this.soroban.read<unknown>(this.network.contracts.market, 'quote_usdc_for_pt', [i128(raw)]);
    return {
      input: tokenAmount(raw, 'USDC', this.network.decimals),
      output: tokenAmount(toBig(out), 'PT', this.network.decimals),
    };
  }

  async quoteSellPt(input: { ptIn: string | number }): Promise<SwapQuote> {
    const raw = assertPositiveAmount(input.ptIn, this.network.decimals);
    const out = await this.soroban.read<unknown>(this.network.contracts.market, 'quote_pt_for_usdc', [i128(raw)]);
    return {
      input: tokenAmount(raw, 'PT', this.network.decimals),
      output: tokenAmount(toBig(out), 'USDC', this.network.decimals),
    };
  }

  async previewBuyYt(input: { usdcIn: string | number }): Promise<YtRoutePreview> {
    const raw = assertPositiveAmount(input.usdcIn, this.network.decimals);
    const recovered = (await this.quoteSellPt({ ptIn: fromBaseUnits(raw, this.network.decimals) })).output.raw;
    return {
      ytAmount: tokenAmount(raw, 'YT', this.network.decimals),
      usdcRecovered: tokenAmount(recovered, 'USDC', this.network.decimals),
      netCost: tokenAmount(raw - recovered, 'USDC', this.network.decimals),
    };
  }

  async getLpPosition(input: { owner: string }): Promise<LpPosition | null> {
    try {
      const tuple = await this.soroban.read<unknown[]>(this.network.contracts.market, 'lp_position', [addr(input.owner)]);
      const [shares, ptClaim, usdcClaim] = tuple ?? [];
      return {
        shares: tokenAmount(toBig(shares), 'LP', this.network.decimals),
        ptClaim: tokenAmount(toBig(ptClaim), 'PT', this.network.decimals),
        usdcClaim: tokenAmount(toBig(usdcClaim), 'USDC', this.network.decimals),
      };
    } catch {
      return null;
    }
  }

  async buyPt(input: { usdcIn: string | number; minPtOut: string | number; signer?: SpieldSigner }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const wallet = await signer?.getAddress();
    if (!wallet) throw new Error('A signer is required to buy PT.');
    return this.soroban.write(
      this.network.contracts.market,
      'swap_exact_usdc_for_pt',
      [
        addr(wallet),
        i128(assertPositiveAmount(input.usdcIn, this.network.decimals)),
        i128(assertPositiveAmount(input.minPtOut, this.network.decimals)),
      ],
      signer,
    );
  }

  async sellPt(input: { ptIn: string | number; minUsdcOut: string | number; signer?: SpieldSigner }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const wallet = await signer?.getAddress();
    if (!wallet) throw new Error('A signer is required to sell PT.');
    return this.soroban.write(
      this.network.contracts.market,
      'swap_exact_pt_for_usdc',
      [
        addr(wallet),
        i128(assertPositiveAmount(input.ptIn, this.network.decimals)),
        i128(assertPositiveAmount(input.minUsdcOut, this.network.decimals)),
      ],
      signer,
    );
  }
}

export const fromScalar12 = (v: bigint): number => Number(v) / Number(SCALE_12);
