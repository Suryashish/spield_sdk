/**
 * Unit tests for MarketClient using FakeSoroban.
 * Covers: getStats, quoteBuyPt, quoteSellPt, previewBuyYt,
 *         getLpPosition, buyPt, sellPt — all branches.
 */
import { describe, expect, it } from 'vitest';
import { SpieldValidationError } from '../../src/errors';
import { MarketClient } from '../../src/market';
import { testnet } from '../../src/config';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';

const network = testnet();
const OWNER = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const MATURITY_TS = 2_000_000_000;

const baseResponses: Record<string, unknown> = {
  reserves: [100_000_000n, 200_000_000n],    // pt, usdc
  pt_price: 900_000_000_000n,                // 0.9 in scalar-12
  implied_apy: 50_000_000_000n,              // 0.05 → 5%
  fee_bps: 30n,
  maturity: BigInt(MATURITY_TS),
  total_shares: 10_000_000n,
  quote_usdc_for_pt: 9_100_000n,             // PT out for 1 USDC in
  quote_pt_for_usdc: 8_900_000n,             // USDC out for 1 PT in
  lp_position: [1_000_000n, 2_000_000n, 3_000_000n], // shares, ptClaim, usdcClaim
};

const makeMarket = (overrides: Record<string, unknown> = {}) => {
  const responses = { ...baseResponses, ...overrides };
  const rpc = new FakeSoroban((method) => responses[method]);
  const market = new MarketClient(network, rpc as never, testSigner(OWNER));
  return { market, rpc };
};

// ─── getStats ────────────────────────────────────────────────────────────────

describe('MarketClient.getStats', () => {
  it('maps all stats fields correctly', async () => {
    const { market } = makeMarket();
    const stats = await market.getStats();
    expect(stats.ptReserve.raw).toBe(100_000_000n);
    expect(stats.ptReserve.symbol).toBe('PT');
    expect(stats.usdcReserve.raw).toBe(200_000_000n);
    expect(stats.usdcReserve.symbol).toBe('USDC');
    expect(stats.totalShares.raw).toBe(10_000_000n);
    expect(stats.totalShares.symbol).toBe('LP');
    expect(stats.feeBps).toBe(30);
    expect(stats.maturity).toBe(MATURITY_TS);
    expect(stats.maturityDate).toBeInstanceOf(Date);
    expect(stats.maturityDate.getTime()).toBe(MATURITY_TS * 1000);
  });

  it('calculates ptPriceNumber from scalar-12', async () => {
    const { market } = makeMarket();
    const stats = await market.getStats();
    expect(stats.ptPriceNumber).toBeCloseTo(0.9);
  });

  it('calculates impliedApyPct', async () => {
    const { market } = makeMarket();
    const stats = await market.getStats();
    expect(stats.impliedApyPct).toBeCloseTo(5);
  });

  it('falls back to 0n when pt_price fails', async () => {
    const rpc = new FakeSoroban((method) => {
      if (method === 'pt_price') throw new Error('not found');
      return baseResponses[method];
    });
    const market = new MarketClient(network, rpc as never, testSigner(OWNER));
    const stats = await market.getStats();
    expect(stats.ptPrice).toBe(0n);
    expect(stats.ptPriceNumber).toBe(0);
  });

  it('falls back to 0n when implied_apy fails', async () => {
    const rpc = new FakeSoroban((method) => {
      if (method === 'implied_apy') throw new Error('not found');
      return baseResponses[method];
    });
    const market = new MarketClient(network, rpc as never, testSigner(OWNER));
    const stats = await market.getStats();
    expect(stats.impliedApy).toBe(0n);
    expect(stats.impliedApyPct).toBeCloseTo(0);
  });
});

// ─── quoteBuyPt ───────────────────────────────────────────────────────────────

describe('MarketClient.quoteBuyPt', () => {
  it('returns correct input/output token amounts', async () => {
    const { market } = makeMarket();
    const q = await market.quoteBuyPt({ usdcIn: '1' });
    expect(q.input.raw).toBe(10_000_000n);
    expect(q.input.symbol).toBe('USDC');
    expect(q.output.raw).toBe(9_100_000n);
    expect(q.output.symbol).toBe('PT');
  });

  it('throws SpieldValidationError for zero input', async () => {
    const { market } = makeMarket();
    await expect(market.quoteBuyPt({ usdcIn: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('throws SpieldValidationError for negative input', async () => {
    const { market } = makeMarket();
    await expect(market.quoteBuyPt({ usdcIn: -1 })).rejects.toBeInstanceOf(SpieldValidationError);
  });
});

// ─── quoteSellPt ─────────────────────────────────────────────────────────────

describe('MarketClient.quoteSellPt', () => {
  it('returns correct input/output token amounts', async () => {
    const { market } = makeMarket();
    const q = await market.quoteSellPt({ ptIn: '1' });
    expect(q.input.raw).toBe(10_000_000n);
    expect(q.input.symbol).toBe('PT');
    expect(q.output.raw).toBe(8_900_000n);
    expect(q.output.symbol).toBe('USDC');
  });

  it('throws SpieldValidationError for zero input', async () => {
    const { market } = makeMarket();
    await expect(market.quoteSellPt({ ptIn: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
  });
});

// ─── previewBuyYt ────────────────────────────────────────────────────────────

describe('MarketClient.previewBuyYt', () => {
  it('returns ytAmount, usdcRecovered, and netCost', async () => {
    const { market } = makeMarket();
    // usdcIn=1 → raw=10_000_000n
    // quoteSellPt(formatted('1') = '1') → quote_pt_for_usdc = 8_900_000n recovered
    // netCost = 10_000_000 - 8_900_000 = 1_100_000n
    const p = await market.previewBuyYt({ usdcIn: '1' });
    expect(p.ytAmount.raw).toBe(10_000_000n);
    expect(p.ytAmount.symbol).toBe('YT');
    expect(p.usdcRecovered.raw).toBe(8_900_000n);
    expect(p.netCost.raw).toBe(1_100_000n);
  });

  it('throws SpieldValidationError for zero input', async () => {
    const { market } = makeMarket();
    await expect(market.previewBuyYt({ usdcIn: 0 })).rejects.toBeInstanceOf(SpieldValidationError);
  });
});

// ─── getLpPosition ────────────────────────────────────────────────────────────

describe('MarketClient.getLpPosition', () => {
  it('returns the LP position mapped correctly', async () => {
    const { market } = makeMarket();
    const pos = await market.getLpPosition({ owner: OWNER });
    expect(pos).not.toBeNull();
    expect(pos!.shares.raw).toBe(1_000_000n);
    expect(pos!.shares.symbol).toBe('LP');
    expect(pos!.ptClaim.raw).toBe(2_000_000n);
    expect(pos!.ptClaim.symbol).toBe('PT');
    expect(pos!.usdcClaim.raw).toBe(3_000_000n);
    expect(pos!.usdcClaim.symbol).toBe('USDC');
  });

  it('returns null when the contract throws', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('no position'); });
    const market = new MarketClient(network, rpc as never, testSigner(OWNER));
    expect(await market.getLpPosition({ owner: OWNER })).toBeNull();
  });
});

// ─── buyPt ────────────────────────────────────────────────────────────────────

describe('MarketClient.buyPt', () => {
  it('calls write with method=swap_exact_usdc_for_pt', async () => {
    const { market, rpc } = makeMarket();
    await market.buyPt({ usdcIn: '1', minPtOut: '0.9' });
    expect(rpc.writes.at(-1)?.method).toBe('swap_exact_usdc_for_pt');
  });

  it('throws when no signer is provided', async () => {
    const rpc = new FakeSoroban(() => undefined);
    const market = new MarketClient(network, rpc as never); // no signer
    await expect(market.buyPt({ usdcIn: '1', minPtOut: '0.9' })).rejects.toThrow('A signer is required to buy PT.');
  });

  it('throws SpieldValidationError for invalid usdcIn', async () => {
    const { market } = makeMarket();
    await expect(market.buyPt({ usdcIn: '0', minPtOut: '0.9' })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('throws SpieldValidationError for invalid minPtOut', async () => {
    const { market } = makeMarket();
    await expect(market.buyPt({ usdcIn: '1', minPtOut: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('uses per-call signer override', async () => {
    const rpc = new FakeSoroban(() => undefined);
    const market = new MarketClient(network, rpc as never); // no global signer
    await market.buyPt({ usdcIn: '1', minPtOut: '0.9', signer: testSigner(OWNER) });
    expect(rpc.writes.at(-1)?.method).toBe('swap_exact_usdc_for_pt');
  });
});

// ─── sellPt ───────────────────────────────────────────────────────────────────

describe('MarketClient.sellPt', () => {
  it('calls write with method=swap_exact_pt_for_usdc', async () => {
    const { market, rpc } = makeMarket();
    await market.sellPt({ ptIn: '1', minUsdcOut: '0.8' });
    expect(rpc.writes.at(-1)?.method).toBe('swap_exact_pt_for_usdc');
  });

  it('throws when no signer is provided', async () => {
    const rpc = new FakeSoroban(() => undefined);
    const market = new MarketClient(network, rpc as never);
    await expect(market.sellPt({ ptIn: '1', minUsdcOut: '0.8' })).rejects.toThrow('A signer is required to sell PT.');
  });

  it('throws SpieldValidationError for zero ptIn', async () => {
    const { market } = makeMarket();
    await expect(market.sellPt({ ptIn: '0', minUsdcOut: '0.8' })).rejects.toBeInstanceOf(SpieldValidationError);
  });
});

// ─── seedPtForApy (opening the pool at the advertised rate) ──────────────────

describe('MarketClient.seedPtForApy', () => {
  it('reads seed_pt_for_apy with (usdcIn, targetApyBps)', async () => {
    const rpc = new FakeSoroban(() => 6_958_200_000n);
    const market = new MarketClient(network, rpc as never);
    const pt = await market.seedPtForApy({ usdcIn: '100', targetApyBps: 500 });
    const call = rpc.reads.at(-1);
    expect(call?.method).toBe('seed_pt_for_apy');
    expect(call?.args).toHaveLength(2);
    expect(pt.raw).toBe(6_958_200_000n);
  });

  it('surfaces 0 when the target is uncalibratable (caller must NOT seed 1:1)', async () => {
    const rpc = new FakeSoroban(() => 0n);
    const market = new MarketClient(network, rpc as never);
    expect((await market.seedPtForApy({ usdcIn: '100', targetApyBps: 50_000 })).raw).toBe(0n);
  });
});
