import { assertNonNegativeAmount, assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, u32, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';
import { requireV2, signerAddress } from './v2-config';
import { SpieldValidationError } from './errors';

export const DEFAULT_ROUTER_SLIPPAGE_BPS = 100;

const slippageFloor = (quote: bigint, bps: number) => {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
    throw new SpieldValidationError('slippageBps must be an integer between 0 and 10000.');
  }
  return quote - quote * BigInt(bps) / 10_000n;
};

/** One-transaction USDC routes that fit against the deployed Blend-backed stack. */
export class SrRouterClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {}

  private get contract() {
    return requireV2(this.network).contracts.router;
  }

  private async quote(method: string, amount: bigint, symbol: 'PT' | 'YT' | 'USDC'): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, method, [i128(amount)]);
    return tokenAmount(toBig(raw), symbol, this.network.decimals);
  }

  quoteBuyPt(input: { usdcIn: string | number | bigint }) {
    return this.quote(
      'quote_buy_pt_with_usdc',
      assertPositiveAmount(input.usdcIn, this.network.decimals),
      'PT',
    );
  }

  quoteBuyYt(input: { ytOut: string | number | bigint }) {
    return this.quote(
      'quote_buy_yt_with_usdc',
      assertPositiveAmount(input.ytOut, this.network.decimals),
      'USDC',
    );
  }

  quoteSellPt(input: { ptIn: string | number | bigint }) {
    return this.quote(
      'quote_sell_pt_for_usdc',
      assertPositiveAmount(input.ptIn, this.network.decimals),
      'USDC',
    );
  }

  quoteSellYt(input: { ytIn: string | number | bigint }) {
    return this.quote(
      'quote_sell_yt_for_usdc',
      assertPositiveAmount(input.ytIn, this.network.decimals),
      'USDC',
    );
  }

  quoteRedeemPy(input: { amount: string | number | bigint }) {
    return this.quote(
      'quote_redeem_py_for_usdc',
      assertPositiveAmount(input.amount, this.network.decimals),
      'USDC',
    );
  }

  async quoteClaimYield(input: { owner: string }): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, 'quote_claim_yield', [addr(input.owner)]);
    return tokenAmount(toBig(raw), 'USDC', this.network.decimals);
  }

  async buyPt(input: {
    usdcIn: string | number | bigint;
    minPtOut?: string | number | bigint;
    slippageBps?: number;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const usdcIn = assertPositiveAmount(input.usdcIn, this.network.decimals);
    const minOut = input.minPtOut === undefined
      ? slippageFloor((await this.quoteBuyPt({ usdcIn })).raw, input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS)
      : assertNonNegativeAmount(input.minPtOut, this.network.decimals);
    if (minOut <= 0n) throw new Error('No PT quote is available for that size.');
    return this.soroban.write(this.contract, 'buy_pt_with_usdc', [
      addr(owner), i128(usdcIn), i128(minOut), u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  async sellPt(input: {
    ptIn: string | number | bigint;
    minUsdcOut?: string | number | bigint;
    slippageBps?: number;
    deadlineLedger?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const ptIn = assertPositiveAmount(input.ptIn, this.network.decimals);
    const minOut = input.minUsdcOut === undefined
      ? slippageFloor((await this.quoteSellPt({ ptIn })).raw, input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS)
      : assertNonNegativeAmount(input.minUsdcOut, this.network.decimals);
    return this.soroban.write(this.contract, 'sell_pt_for_usdc', [
      addr(owner), i128(ptIn), i128(minOut), u32(input.deadlineLedger ?? 0),
    ], signer);
  }

  async redeemPy(input: {
    amount: string | number | bigint;
    minUsdcOut?: string | number | bigint;
    slippageBps?: number;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const amount = assertPositiveAmount(input.amount, this.network.decimals);
    const minOut = input.minUsdcOut === undefined
      ? slippageFloor((await this.quoteRedeemPy({ amount })).raw, input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS)
      : assertNonNegativeAmount(input.minUsdcOut, this.network.decimals);
    return this.soroban.write(this.contract, 'redeem_py_for_usdc', [addr(owner), i128(amount), i128(minOut)], signer);
  }

  async claimYield(input: {
    minUsdcOut?: string | number | bigint;
    slippageBps?: number;
    signer?: SpieldSigner;
  } = {}): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const minOut = input.minUsdcOut === undefined
      ? slippageFloor((await this.quoteClaimYield({ owner })).raw, input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS)
      : assertNonNegativeAmount(input.minUsdcOut, this.network.decimals);
    return this.soroban.write(this.contract, 'claim_yield_to_usdc', [addr(owner), i128(minOut)], signer);
  }
}
