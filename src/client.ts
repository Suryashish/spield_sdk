import { assertPositiveAmount, tokenAmount } from './amount';
import { BlendStrategyClient } from './blend-strategy';
import { testnet, type SpieldNetworkConfig } from './config';
import { HorizonClient } from './horizon';
import type { SpieldSigner } from './signer';
import { DEFAULT_SIMULATION_SOURCE, SorobanClient } from './soroban';
import { SrMarketClient, YT_MAX_IN_PAD_BPS } from './sr-market';
import { SrPortfolioClient } from './sr-portfolio';
import { SrProtocolClient } from './sr-protocol';
import { SrRouterClient } from './sr-router';
import { SCALAR_12, StandardizedReturnClient } from './sr';
import { SrTokensClient } from './sr-tokens';
import { SrVaultClient } from './sr-vault';
import type { SpieldClientOptions, TransactionResult } from './types';
import { YieldEngineClient } from './yield-engine';

export type TwoStepTransactionResult = {
  first?: TransactionResult;
  second: TransactionResult;
};

/**
 * The Spield protocol client. Every namespace targets the SR-based contracts:
 * USDC wraps into SR, SR splits into PT + YT, and PT trades against SR on the market.
 */
export class SpieldClient {
  readonly network: SpieldNetworkConfig;
  /** Wrap USDC into yield-bearing SR shares, and unwrap fully or partially. */
  readonly sr: StandardizedReturnClient;
  /** Blend rate guard, position value, and currently withdrawable liquidity. */
  readonly strategy: BlendStrategyClient;
  /** Mint/redeem PT + YT, read and claim interest, transfer YT. */
  readonly yield: YieldEngineClient;
  /** PT/SR quotes, PT and YT trades, liquidity. */
  readonly market: SrMarketClient;
  /** Fixed-rate quotes, receipts, deposit, redeem, harvest. */
  readonly vault: SrVaultClient;
  /** One-transaction USDC routes for PT, redemption, and yield claims. */
  readonly router: SrRouterClient;
  /** USDC/SR/PT/YT balances and the single required PT trustline. */
  readonly tokens: SrTokensClient;
  /** Wallet-wide balances, interest, LP position, and vault receipts. */
  readonly portfolio: SrPortfolioClient;
  /** Cross-contract health and yield-engine solvency. */
  readonly protocol: SrProtocolClient;

  private readonly signer?: SpieldSigner;

  constructor(options: SpieldClientOptions = {}) {
    const network = options.network ?? testnet();
    this.network = network;
    this.signer = options.signer;

    const soroban = new SorobanClient({
      network,
      signer: options.signer,
      simulationSource: options.simulationSource ?? DEFAULT_SIMULATION_SOURCE,
      confirmationTimeoutMs: options.confirmationTimeoutMs,
      confirmationPollIntervalMs: options.confirmationPollIntervalMs,
    });
    const horizon = new HorizonClient(network);

    this.sr = new StandardizedReturnClient(network, soroban, options.signer);
    this.strategy = new BlendStrategyClient(network, soroban);
    this.yield = new YieldEngineClient(network, soroban, options.signer);
    this.market = new SrMarketClient(network, soroban, options.signer);
    this.vault = new SrVaultClient(network, soroban, options.signer);
    this.router = new SrRouterClient(network, soroban, options.signer);
    this.tokens = new SrTokensClient(network, soroban, horizon, options.signer);
    this.portfolio = new SrPortfolioClient(
      this.tokens, this.sr, this.yield, this.market, this.vault, network.decimals,
    );
    this.protocol = new SrProtocolClient(this.sr, this.strategy, this.yield, this.market, this.vault);
  }

  /** All-in USDC cost for an exact YT face amount, using the deployed two-step route. */
  async quoteBuyYtFromUsdc(input: { ytOut: string | number | bigint }) {
    const quote = await this.market.quoteBuyYt(input);
    if (!quote.available) return tokenAmount(0n, 'USDC', this.network.decimals);
    const rate = await this.sr.getExchangeRate();
    return tokenAmount(this.sr.srToUnderlying(quote.output.raw, rate), 'USDC', this.network.decimals);
  }

  /**
   * Live-safe YT purchase: wrap only the missing SR, then buy YT. The one-call router version exceeds
   * the deployed Blend pool's Soroban budget, so this deliberately uses up to two signatures.
   */
  async buyYtFromUsdc(input: {
    ytOut: string | number | bigint;
    signer?: SpieldSigner;
    onProgress?: (step: 'wrap' | 'buy', index: number, total: number) => void;
  }): Promise<TwoStepTransactionResult> {
    const signer = input.signer ?? this.signer;
    const ytOut = assertPositiveAmount(input.ytOut, this.network.decimals);
    const quote = await this.market.quoteBuyYt({ ytOut });
    if (!quote.available) throw new Error('No YT quote is available for that size.');
    const budget = quote.output.raw + quote.output.raw * YT_MAX_IN_PAD_BPS / 10_000n + 1n;
    const owner = await signer?.getAddress();
    if (!owner) throw new Error('A signer is required for this transaction.');
    const held = (await this.tokens.getBalance({ token: 'SR', owner })).raw;
    let first: TransactionResult | undefined;
    const needsWrap = held < budget;
    const total = needsWrap ? 2 : 1;
    if (needsWrap) {
      const rate = await this.sr.getExchangeRate();
      const missing = budget - held;
      const usdc = (missing * rate + SCALAR_12 - 1n) / SCALAR_12 + 1n;
      input.onProgress?.('wrap', 1, total);
      first = await this.sr.deposit({ amount: usdc, signer });
    }
    input.onProgress?.('buy', total, total);
    const second = await this.market.buyYt({ ytOut, maxSrIn: budget, signer });
    return { first, second };
  }

  /**
   * Live-safe YT exit: sell to SR, then unwrap the actual proceeds. The combined router route no
   * longer fits the deployed Blend-backed stack after the SR partial-exit/cap upgrade.
   */
  async sellYtToUsdc(input: {
    ytIn: string | number | bigint;
    signer?: SpieldSigner;
    onProgress?: (step: 'sell' | 'unwrap', index: number, total: number) => void;
  }): Promise<TwoStepTransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signer?.getAddress();
    if (!owner) throw new Error('A signer is required for this transaction.');
    const quote = await this.market.quoteSellYt(input);
    if (!quote.available) throw new Error('No YT sale quote is available for that size.');
    const before = (await this.tokens.getBalance({ token: 'SR', owner })).raw;
    input.onProgress?.('sell', 1, 2);
    const first = await this.market.sellYt({ ytIn: input.ytIn, minSrOut: quote.output.raw * 99n / 100n, signer });
    const after = (await this.tokens.getBalance({ token: 'SR', owner })).raw;
    const proceeds = after - before;
    if (proceeds <= 0n) throw new Error('The YT sale completed but produced no SR to unwrap.');
    input.onProgress?.('unwrap', 2, 2);
    const second = await this.sr.redeem({ shares: proceeds, signer });
    return { first, second };
  }
}
