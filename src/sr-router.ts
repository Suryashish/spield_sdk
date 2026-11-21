import { assertNonNegativeAmount, assertPositiveAmount, tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import type { SpieldSigner } from './signer';
import { addr, i128, toBig, u32, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';
import { signerAddress } from './internal';
import { SpieldValidationError } from './errors';

export const DEFAULT_ROUTER_SLIPPAGE_BPS = 100;

/**
 * Validate a slippage setting. Called BEFORE any network work so a bad argument fails immediately
 * rather than after a simulation round trip — and so the error is the validation error a caller
 * expects, not whatever the network path happened to throw first.
 */
export const assertSlippageBps = (bps: number) => {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
    throw new SpieldValidationError('slippageBps must be an integer between 0 and 10000.');
  }
  return bps;
};

const slippageFloor = (quote: bigint, bps: number) => {
  assertSlippageBps(bps);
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
    return this.network.contracts.router;
  }

  /**
   * The basis for `minOut`: what the REAL entry point would pay, falling back to the quote.
   *
   * `FINAL_CHECK.md` V2-01 — the market synchronizes SR on every value-moving call, but `quote_*`
   * is a view and cannot. A quote therefore lags, and for a sale it reports MORE than the trade
   * will pay; sizing `minOut` from it can revert the trade on its own slippage bound.
   *
   * Simulation runs the same synchronized code path the submission runs, so its answer is the one
   * that executes. It legitimately returns `null` (unaffordable size, unfillable route, older
   * deployment) — in which case the quote is used exactly as before.
   */
  private async executableBasis(
    owner: string,
    method: string,
    args: Parameters<SorobanClient['simulateAs']>[3],
    quoted: bigint,
  ): Promise<bigint> {
    // A consumer may inject their own client (the test suite does). Treat `simulateAs` as optional
    // rather than assuming it: the quote is a correct, if slightly stale, fallback.
    if (typeof this.soroban.simulateAs !== 'function') return quoted;
    const simulated = await this.soroban.simulateAs(owner, this.contract, method, args);
    return simulated !== null && simulated > 0n ? simulated : quoted;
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
    assertSlippageBps(input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS);
    let minOut: bigint;
    if (input.minPtOut === undefined) {
      const basis = await this.executableBasis(
        owner,
        'buy_pt_with_usdc',
        [addr(owner), i128(usdcIn), i128(0n), u32(input.deadlineLedger ?? 0)],
        (await this.quoteBuyPt({ usdcIn })).raw,
      );
      // Only a zero quote means "cannot fill"; a zero floor from 100% slippage is the caller's choice.
      if (basis <= 0n) throw new SpieldValidationError('No PT quote is available for that size.', undefined, 'no_liquidity');
      minOut = slippageFloor(basis, input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS);
    } else {
      minOut = assertNonNegativeAmount(input.minPtOut, this.network.decimals); // 0 means no floor
    }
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
    assertSlippageBps(input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS);
    const minOut = input.minUsdcOut === undefined
      ? slippageFloor(
          await this.executableBasis(
            owner,
            'sell_pt_for_usdc',
            [addr(owner), i128(ptIn), i128(0n), u32(input.deadlineLedger ?? 0)],
            (await this.quoteSellPt({ ptIn })).raw,
          ),
          input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS,
        )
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
    assertSlippageBps(input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS);
    const minOut = input.minUsdcOut === undefined
      ? slippageFloor(
          await this.executableBasis(
            owner,
            'redeem_py_for_usdc',
            [addr(owner), i128(amount), i128(0n)],
            (await this.quoteRedeemPy({ amount })).raw,
          ),
          input.slippageBps ?? DEFAULT_ROUTER_SLIPPAGE_BPS,
        )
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
