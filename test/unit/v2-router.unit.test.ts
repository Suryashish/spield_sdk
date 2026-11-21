import { scValToNative } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { SpieldValidationError } from '../../src/errors';
import { SrRouterClient } from '../../src/sr-router';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';
import { blend3Deployment } from '../helpers/series';

const owner = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const quotes: Record<string, unknown> = {
  quote_buy_pt_with_usdc: 10_100_000n,
  quote_buy_yt_with_usdc: 150_000n,
  quote_sell_pt_for_usdc: 9_800_000n,
  quote_sell_yt_for_usdc: 140_000n,
  quote_redeem_py_for_usdc: 10_550_000n,
  quote_claim_yield: 25_000n,
};

const setup = () => {
  const rpc = new FakeSoroban((method) => quotes[method]);
  return { rpc, router: new SrRouterClient(blend3Deployment(), rpc as never, testSigner(owner)) };
};

const args = (rpc: FakeSoroban) => rpc.writes.at(-1)?.args.map((arg) => scValToNative(arg as never));

describe('SrRouterClient', () => {
  it('uses deployed router quote methods with the correct units', async () => {
    const { router } = setup();
    expect((await router.quoteBuyPt({ usdcIn: '1' })).raw).toBe(10_100_000n);
    expect((await router.quoteBuyYt({ ytOut: '1' })).symbol).toBe('USDC');
    expect((await router.quoteSellPt({ ptIn: '1' })).raw).toBe(9_800_000n);
    expect((await router.quoteSellYt({ ytIn: '1' })).raw).toBe(140_000n);
    expect((await router.quoteRedeemPy({ amount: '1' })).raw).toBe(10_550_000n);
    expect((await router.quoteClaimYield({ owner })).raw).toBe(25_000n);
  });

  it('builds a buy_pt_with_usdc call with a quote-derived 1% floor', async () => {
    const { router, rpc } = setup();
    await router.buyPt({ usdcIn: '1' });
    expect(rpc.writes.at(-1)?.method).toBe('buy_pt_with_usdc');
    expect(args(rpc)).toEqual([owner, 10_000_000n, 9_999_000n, 0]);
  });

  it('builds sell, redeem, and claim routes with current signatures', async () => {
    const { router, rpc } = setup();
    await router.sellPt({ ptIn: '1', minUsdcOut: 0n });
    await router.redeemPy({ amount: '1', minUsdcOut: 0n });
    await router.claimYield({ minUsdcOut: 0n });
    expect(rpc.writes.map((call) => call.method)).toEqual([
      'sell_pt_for_usdc', 'redeem_py_for_usdc', 'claim_yield_to_usdc',
    ]);
  });

  it('rejects unsafe slippage settings', async () => {
    const { router } = setup();
    await expect(router.buyPt({ usdcIn: '1', slippageBps: 10_001 })).rejects.toBeInstanceOf(SpieldValidationError);
  });
});
