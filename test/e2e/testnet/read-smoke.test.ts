import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { testnet } from '../../../src/config';

describe('Testnet read smoke', () => {
  it('reads and cross-checks the deployed SR, yield, market, vault, and router contracts', async () => {
    const client = new SpieldClient({ network: testnet() });
    const [sr, engine, market, vault, buyPtQuote, sellPtQuote] = await Promise.all([
      client.v2.sr.getState(),
      client.v2.yield.getState(),
      client.v2.market.getStats(),
      client.v2.vault.getStats(),
      client.v2.router.quoteBuyPt({ usdcIn: '1' }),
      client.v2.router.quoteSellPt({ ptIn: '1' }),
    ]);
    expect(sr.exchangeRate).toBeGreaterThanOrEqual(1_000_000_000_000n);
    expect(sr.totalAssets.raw).toBeGreaterThan(0n);
    expect(engine.solvent).toBe(true);
    expect(engine.held.raw).toBeGreaterThanOrEqual(engine.needed.raw);
    expect(engine.expiry).toBe(market.expiry);
    expect(vault.maturity).toBe(engine.expiry);
    expect(market.ptReserve.raw).toBeGreaterThan(0n);
    expect(market.srReserve.raw).toBeGreaterThan(0n);
    expect(market.assetReserve.raw).toBeGreaterThan(0n);
    expect(market.ptPrice).toBeGreaterThan(0n);
    expect(vault.ptInventory.raw).toBeGreaterThanOrEqual(vault.totalLiability.raw);
    expect(buyPtQuote.raw).toBeGreaterThan(0n);
    expect(sellPtQuote.raw).toBeGreaterThan(0n);
  });
});
