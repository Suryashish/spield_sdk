import { scValToNative } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { mainnetPreview, testnet } from '../../src/config';
import { BlendStrategyClient } from '../../src/blend-strategy';
import { SpieldConfigurationError, SpieldValidationError } from '../../src/errors';
import { SrMarketClient, YT_MAX_IN_PAD_BPS } from '../../src/sr-market';
import { StandardizedReturnClient } from '../../src/sr';
import { SrVaultClient } from '../../src/sr-vault';
import { YieldEngineClient } from '../../src/yield-engine';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';

const network = testnet();
const owner = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const expiry = 2_000_000_000n;
const responses: Record<string, unknown> = {
  exchange_rate: 1_055_000_000_000n,
  total_supply: 100_000_000n,
  total_assets: 105_500_000n,
  max_redeemable: (1n << 127n) - 1n,
  deposit_cap: 1_000_000_000n,
  deposit_headroom: 900_000_000n,
  preview_deposit: 9_478_672n,
  preview_redeem: 10_550_000n,
  balance: 10_000_000n,
  assets_of: 10_550_000n,
  current_rate: 1_055_000_000_000n,
  available_liquidity: 383_689_264_799n,
  rate_bound: [1_054_000_000_000n, 1_787_700_000n, 1_000n],
  position_value: 10_550_000n,
  underlying: 'CUSDC',
  pool: 'CBLEND',
  is_paused: false,
  solvency: [600_000_000n, 590_000_000n, 10_000_000n],
  total_py: 500_000_000n,
  total_accrued: 1_000_000n,
  py_index: 1_055_000_000_000n,
  yield_fee_bps: 500n,
  expiry,
  is_expired: false,
  claimable_interest: 500_000n,
  interest_of: { index: 1_050_000_000_000n, accrued: 500_000n, withdrawn: 100_000n },
  reserves: [1_164_293_419n, 1_102_655_005n],
  asset_reserve: 1_163_300_030n,
  total_shares: 2_000_000_000n,
  pt_price: 988_046_611_190n,
  implied_apy: 50_000_007_931n,
  treasury_earned: 907_943n,
  treasury_fee_share_bps: 2_000n,
  quote_buy_pt: 10_100_000n,
  quote_sell_pt: 9_800_000n,
  quote_buy_yt: 150_000n,
  quote_sell_yt: 140_000n,
  lp_position: [10_000_000n, 5_000_000n, 6_000_000n],
  quote: [101_231_770n, 1_231_770n, 500n],
  stats: {
    pt_inventory: 600_000_000n,
    yt_inventory: 600_000_000n,
    total_liability: 101_231_770n,
    coupon_capacity: 498_768_228n,
    rate_bps: 500n,
    maturity: expiry,
    open_receipts: 1n,
    total_collected: 20_000_000n,
  },
  get_receipt: { owner, principal: 100_000_000n, payout: 101_231_770n, rate_bps: 500n, maturity: expiry, open: true, collected: 20_000_000n },
  redeem_remaining: 81_231_770n,
  surplus: [10_000_000n, 20_000_000n, 30_000_000n],
};

const makeRpc = (overrides: Record<string, unknown> = {}) => {
  const values = { ...responses, ...overrides };
  return new FakeSoroban((method) => values[method]);
};

const nativeArgs = (rpc: FakeSoroban) => rpc.writes.at(-1)?.args.map((arg) => scValToNative(arg as never));

describe('StandardizedReturnClient', () => {
  it('maps SR state and represents an unbounded redemption as null', async () => {
    const sr = new StandardizedReturnClient(network, makeRpc() as never);
    const state = await sr.getState();
    expect(state.exchangeRateNumber).toBeCloseTo(1.055);
    expect(state.totalAssets.formatted).toBe('10.55');
    expect(state.maxRedeemable).toBeNull();
    expect(state.depositCap?.formatted).toBe('100');
    expect(state.depositHeadroom?.formatted).toBe('90');
    expect(state.depositCapReached).toBe(false);
  });

  it('distinguishes a reached deposit cap from an uncapped deployment', async () => {
    const capped = new StandardizedReturnClient(
      network,
      makeRpc({ deposit_cap: 1_000_000_000n, deposit_headroom: 0n }) as never,
    );
    const uncapped = new StandardizedReturnClient(
      network,
      makeRpc({ deposit_cap: 0n, deposit_headroom: (1n << 127n) - 1n }) as never,
    );

    const [cappedState, uncappedState] = await Promise.all([capped.getState(), uncapped.getState()]);
    expect(cappedState.depositCapReached).toBe(true);
    expect(cappedState.depositHeadroom?.raw).toBe(0n);
    expect(uncappedState.depositCapReached).toBe(false);
    expect(uncappedState.depositCap).toBeNull();
    expect(uncappedState.depositHeadroom).toBeNull();
  });

  it('writes the exact v2 deposit and partial-redeem signatures and accepts zero floors', async () => {
    const rpc = makeRpc();
    const sr = new StandardizedReturnClient(network, rpc as never, testSigner(owner));
    await sr.deposit({ amount: '1', minSharesOut: 0n });
    expect(rpc.writes.at(-1)?.method).toBe('deposit');
    expect(nativeArgs(rpc)).toEqual([owner, owner, 10_000_000n, 0n]);
    await sr.redeemPartial({ shares: '0.5', minUnderlyingOut: 0n });
    expect(rpc.writes.at(-1)?.method).toBe('redeem_partial');
    expect(nativeArgs(rpc)).toEqual([owner, owner, 5_000_000n, 0n]);
    await sr.bumpHolder({ owner });
    expect(rpc.writes.at(-1)?.method).toBe('bump_holder');
  });

  it('fails clearly when v2 is not configured', async () => {
    const sr = new StandardizedReturnClient(mainnetPreview(), makeRpc() as never);
    await expect(sr.getExchangeRate()).rejects.toBeInstanceOf(SpieldConfigurationError);
  });
});

describe('BlendStrategyClient', () => {
  it('maps the live Blend liquidity ceiling and rate guard', async () => {
    const strategy = new BlendStrategyClient(network, makeRpc() as never);
    const state = await strategy.getState();
    expect(state.availableLiquidity.raw).toBe(383_689_264_799n);
    expect(state.rateBound.maxAprBps).toBe(1_000);
    expect(state.underlying).toBe('CUSDC');
  });
});

describe('YieldEngineClient', () => {
  it('maps solvency and holder interest from the engine that is also YT', async () => {
    const engine = new YieldEngineClient(network, makeRpc() as never);
    const [state, interest, yt] = await Promise.all([
      engine.getState(), engine.getInterest({ owner }), engine.getYtBalance({ owner }),
    ]);
    expect(state.solvent).toBe(true);
    expect(state.yieldFeePct).toBe(5);
    expect(state.totalPy.raw).toBe(500_000_000n);
    expect(interest.accrued.raw).toBe(500_000n);
    expect(yt.symbol).toBe('YT');
  });

  it('uses mint_py, redeem_py, transfer and redeem_due_interest ABI shapes', async () => {
    const rpc = makeRpc();
    const engine = new YieldEngineClient(network, rpc as never, testSigner(owner));
    await engine.mintPy({ srIn: '1' });
    await engine.redeemPy({ amount: '1' });
    await engine.transferYt({ to: owner, amount: '0.5' });
    await engine.claimYield();
    await engine.bumpHolder({ owner });
    expect(rpc.writes.map((call) => call.method)).toEqual([
      'mint_py', 'redeem_py', 'transfer', 'redeem_due_interest', 'bump_holder',
    ]);
  });
});

describe('SrMarketClient', () => {
  it('maps PT/SR reserves, asset reserve, live price, APY, and treasury state', async () => {
    const market = new SrMarketClient(network, makeRpc() as never);
    const stats = await market.getStats();
    expect(stats.srReserve.symbol).toBe('SR');
    expect(stats.assetReserve.symbol).toBe('USDC');
    expect(stats.ptPriceNumber).toBeCloseTo(0.98804661119);
    expect(stats.impliedApyPct).toBeCloseTo(5.0000007931);
    expect(stats.treasuryFeeShareBps).toBe(2_000);
  });

  it('uses the current quote names and treats zero as unavailable', async () => {
    const market = new SrMarketClient(network, makeRpc({ quote_sell_yt: 0n }) as never);
    expect((await market.quoteBuyPt({ srIn: '1' })).output.raw).toBe(10_100_000n);
    expect((await market.quoteSellYt({ ytIn: '1' })).available).toBe(false);
  });

  it('pads buy_yt_exact_out max SR so live authorization amounts remain stable', async () => {
    const rpc = makeRpc();
    const market = new SrMarketClient(network, rpc as never, testSigner(owner));
    await market.buyYt({ ytOut: '1' });
    const expected = 150_000n + 150_000n * YT_MAX_IN_PAD_BPS / 10_000n + 1n;
    expect(rpc.writes.at(-1)?.method).toBe('buy_yt_exact_out');
    expect(nativeArgs(rpc)).toEqual([owner, 10_000_000n, expected, 0]);
  });

  it('accepts zero slippage floors but rejects zero trade amounts', async () => {
    const market = new SrMarketClient(network, makeRpc() as never, testSigner(owner));
    await expect(market.buyPt({ srIn: '1', minPtOut: 0n })).resolves.toBeTruthy();
    await expect(market.buyPt({ srIn: 0n })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('uses min_shares on the latest liquidity ABI and exposes LP keep-alive', async () => {
    const rpc = makeRpc();
    const market = new SrMarketClient(network, rpc as never, testSigner(owner));
    await market.addLiquidity({ ptIn: '1', srIn: '1', minShares: '0.9' });
    expect(nativeArgs(rpc)).toEqual([owner, 10_000_000n, 10_000_000n, 9_000_000n]);
    await market.bumpLp({ owner });
    expect(rpc.writes.at(-1)?.method).toBe('bump_lp');
  });

  it('falls back to the deployed old liquidity ABI only when minShares is zero', async () => {
    const rpc = makeRpc({ bump_lp: new Error('unknown function') });
    const originalRead = rpc.read.bind(rpc);
    rpc.read = async <T>(contract: string, method: string, args: unknown[] = []) => {
      if (method === 'bump_lp') throw new Error('unknown function');
      return originalRead<T>(contract, method, args);
    };
    const market = new SrMarketClient(network, rpc as never, testSigner(owner));
    await market.addLiquidity({ ptIn: '1', srIn: '1' });
    expect(nativeArgs(rpc)).toEqual([owner, 10_000_000n, 10_000_000n]);
    const second = new SrMarketClient(network, rpc as never, testSigner(owner));
    await expect(second.addLiquidity({ ptIn: '1', srIn: '1', minShares: '0.9' }))
      .rejects.toBeInstanceOf(SpieldConfigurationError);
  });
});

describe('SrVaultClient', () => {
  it('maps the v2 stats including open receipts and fixed quote', async () => {
    const vault = new SrVaultClient(network, makeRpc() as never);
    const [stats, quote] = await Promise.all([vault.getStats(), vault.quoteFixedRate({ amount: '10' })]);
    expect(stats.openReceipts).toBe(1);
    expect(stats.totalCollected.raw).toBe(20_000_000n);
    expect(stats.couponCapacity.raw).toBe(498_768_228n);
    expect(quote.ratePct).toBe(5);
  });

  it('maps resumable receipt progress, surplus, and keep-alive methods', async () => {
    const rpc = makeRpc();
    const vault = new SrVaultClient(network, rpc as never, testSigner(owner));
    const [receipt, remaining, surplus] = await Promise.all([
      vault.getReceipt({ receiptId: 0 }),
      vault.getRedeemRemaining({ receiptId: 0 }),
      vault.getSurplus(),
    ]);
    expect(receipt?.collected.raw).toBe(20_000_000n);
    expect(receipt?.remaining.raw).toBe(81_231_770n);
    expect(remaining.raw).toBe(81_231_770n);
    expect(surplus?.usdc.raw).toBe(30_000_000n);
    await vault.bumpReceipt({ receiptId: 0 });
    expect(rpc.writes.at(-1)?.method).toBe('bump_receipt');
  });

  it('derives remaining receipt value when the deployed vault lacks redeem_remaining', async () => {
    const rpc = makeRpc();
    const originalRead = rpc.read.bind(rpc);
    rpc.read = async <T>(contract: string, method: string, args: unknown[] = []) => {
      if (method === 'redeem_remaining') throw new Error('unknown function');
      return originalRead<T>(contract, method, args);
    };
    const vault = new SrVaultClient(network, rpc as never);
    expect((await vault.getRedeemRemaining({ receiptId: 0 })).raw).toBe(81_231_770n);
  });

  it('calls harvest with no arguments, matching srvault', async () => {
    const rpc = makeRpc();
    const vault = new SrVaultClient(network, rpc as never, testSigner(owner));
    await vault.harvest();
    expect(rpc.writes.at(-1)).toMatchObject({ method: 'harvest', args: [] });
  });
});
