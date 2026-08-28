import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { testnet } from '../../../src/config';

describe('Testnet read smoke', () => {
  it('reads and cross-checks the deployed SR, yield, market, vault, and router contracts', async () => {
    const client = new SpieldClient({ network: testnet() });
    const [sr, strategy, engine, market, vault, receipt, buyPtQuote, sellPtQuote] = await Promise.all([
      client.v2.sr.getState(),
      client.v2.strategy.getState(),
      client.v2.yield.getState(),
      client.v2.market.getStats(),
      client.v2.vault.getStats(),
      client.v2.vault.getReceipt({ receiptId: 0 }),
      client.v2.router.quoteBuyPt({ usdcIn: '1' }),
      client.v2.router.quoteSellPt({ ptIn: '1' }),
    ]);
    expect(sr.exchangeRate).toBeGreaterThanOrEqual(1_000_000_000_000n);
    expect(sr.totalAssets.raw).toBeGreaterThan(0n);
    // The cap itself is a deployment constant; headroom moves with every deposit, so assert the
    // invariant that ties them together rather than pinning a value that drifts under us.
    expect(sr.depositCap?.raw).toBe(1_000_000_000n);
    expect(sr.depositHeadroom!.raw).toBeGreaterThanOrEqual(0n);
    expect(sr.depositHeadroom!.raw).toBeLessThanOrEqual(sr.depositCap!.raw);
    expect(sr.depositCapReached).toBe(sr.depositHeadroom!.raw === 0n);
    expect(strategy.currentRate).toBeGreaterThanOrEqual(sr.exchangeRate);
    expect(strategy.availableLiquidity.raw).toBeGreaterThanOrEqual(0n);
    expect(strategy.underlying).toBe(testnet().v2?.contracts.usdc);
    expect(engine.solvent).toBe(true);
    expect(engine.held.raw).toBeGreaterThanOrEqual(engine.needed.raw);
    expect(engine.expiry).toBe(market.expiry);
    expect(vault.maturity).toBe(engine.expiry);
    expect(market.ptReserve.raw).toBeGreaterThan(0n);
    expect(market.srReserve.raw).toBeGreaterThan(0n);
    expect(market.assetReserve.raw).toBeGreaterThan(0n);
    expect(market.ptPrice).toBeGreaterThan(0n);
    expect(vault.ptInventory.raw + vault.totalCollected.raw).toBeGreaterThanOrEqual(vault.totalLiability.raw);
    if (receipt) {
      const remaining = await client.v2.vault.getRedeemRemaining({ receiptId: receipt.receiptId });
      expect(remaining.raw).toBe(receipt.remaining.raw);
    }
    expect(buyPtQuote.raw).toBeGreaterThan(0n);
    expect(sellPtQuote.raw).toBeGreaterThan(0n);
  });
});
