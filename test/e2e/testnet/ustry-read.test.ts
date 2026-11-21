import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { testnet } from '../../../src/config';

const SERIES_ID = 'testnet-ustry-2';

/** Live, read-only checks against the deployed USTRY Series 2. No transaction is sent. */
describe('Testnet USTRY read', () => {
  const client = new SpieldClient({ network: testnet() });
  const series = client.ustrySeries(SERIES_ID);

  it('reports NAV, info and warnings that agree with the contracts', async () => {
    const [nav, info] = await Promise.all([series.getNav(), series.getInfo()]);
    expect(nav.priceUsd).toBeGreaterThan(0.5);
    expect(nav.priceUsd).toBeLessThan(5);
    expect(nav.updatedAt.getTime()).toBeLessThan(Date.now() + 120_000);
    expect(nav.maxAgeSeconds).toBe(46_800);

    expect(info.source).toBe('ustry');
    expect(info.asset).toBe('USTRY');
    expect(info.expiry).toBe(1_795_899_930);
    expect(info.actions.fixedRateDeposit).toBe(false);
    expect(info.fixedRateVaultPct).toBeNull();
    expect(info.tvl.raw).toBeGreaterThan(0n);
    expect(info.depositCap?.raw).toBe(10_000_000_000n);
    expect(info.depositHeadroom!.raw).toBe(info.depositCap!.raw - info.tvl.raw);
    expect(info.liquidity.raw).toBeGreaterThan(0n);
    expect(info.paused).toBe(false);

    if (info.status === 'live') {
      expect(info.impliedApyPct).not.toBeNull();
      expect(info.impliedApyPct!).toBeGreaterThan(0);
      expect(info.impliedApyPct!).toBeLessThan(100);
      expect(info.ptPrice!).toBeGreaterThan(0.5);
      expect(info.ptPrice!).toBeLessThan(1.5);
      expect(info.actions.buyPt).toBe(true);
      expect(info.actions.sellPt).toBe(true);
      expect(info.actions.sellYt).toBe(true);
      // YT buys mint through the strict-NAV path: closed exactly when the feed is stale.
      if (!nav.fresh) {
        expect(info.actions.buyYt).toBe(false);
        expect(info.warnings.some((w) => /stale|cannot be read/i.test(w))).toBe(true);
      }
    }
  });

  it('reads an empty position for an unfunded address', async () => {
    const owner = Keypair.random().publicKey();
    const position = await series.getPosition({ owner });
    expect(position.seriesId).toBe(SERIES_ID);
    expect(position.asset).toBe('USTRY');
    expect(position.isEmpty).toBe(true);
    expect(position.needsTrustline).toBe(true);
    expect(position.assetBalance.raw).toBe(0n);
    expect(position.pt.raw).toBe(0n);
    expect(position.lp).toBeNull();
    expect(position.fixedRateReceipts).toEqual([]);
    expect(position.redeemable.raw).toBe(0n);
    expect(position.estimatedValue.raw).toBe(0n);
  });

  it('quotes PT and YT trades in USTRY', async () => {
    const info = await series.getInfo();
    if (info.status !== 'live') return; // the market stops quoting at maturity

    const buy = await series.quoteBuyPt({ amount: '1' });
    expect(buy.amountIn.raw).toBe(10_000_000n);
    expect(buy.ptOut.raw).toBeGreaterThan(0n);
    expect(buy.payoutAtMaturity.symbol).toBe('USTRY');
    expect(Number.isFinite(buy.fixedApyPct)).toBe(true);
    expect(buy.fixedApyPct).toBeGreaterThan(-50);
    expect(buy.fixedApyPct).toBeLessThan(500);

    const sell = await series.quoteSellPt({ pt: '1' });
    expect(sell.amountOut.symbol).toBe('USTRY');
    expect(sell.amountOut.raw).toBeGreaterThan(0n);
    // Selling a PT for USTRY cannot beat buying one: the spread and fee are on the pool's side.
    expect(Number(sell.amountOut.raw) * Number(buy.ptOut.raw)).toBeLessThanOrEqual(1e14 * 1.0001);

    const ytCost = await series.quoteBuyYt({ yt: '1' });
    expect(ytCost.amountIn.raw).toBeGreaterThan(0n);
    expect(ytCost.amountOut.raw).toBeGreaterThanOrEqual(10_000_000n);
    const ytSell = await series.quoteSellYt({ yt: '1' });
    expect(ytSell.amountOut.raw).toBeGreaterThan(0n);
    expect(ytSell.amountOut.raw).toBeLessThan(ytCost.amountIn.raw + 1n);
  });

  it('rejects bad input before any network call', async () => {
    await expect(series.quoteBuyPt({ amount: '0' })).rejects.toThrow(/greater than zero/);
    await expect(series.buyPt({ amount: '1', slippageBps: 20_000 })).rejects.toThrow(/slippageBps/);
  });
});
