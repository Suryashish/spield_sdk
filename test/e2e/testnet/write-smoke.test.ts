/**
 * Live Testnet write flows through the curated series API.
 *
 * Runs only with `SPIELD_E2E_SECRET` set to a DISPOSABLE funded Testnet account. Blend flows need a
 * few USDC (Blend Testnet USDC, GATAL...) and pool liquidity on the chosen series; USTRY flows need
 * a little Testnet USTRY. Each flow checks `getInfo().actions` first and skips (with a note) when the
 * series cannot do it right now, so an empty pool or a stale NAV is reported, not failed.
 *
 *   SPIELD_E2E_SECRET=S... pnpm run test:e2e:testnet
 *   SPIELD_E2E_BLEND_SERIES=testnet-blend-3 SPIELD_E2E_USTRY_SERIES=testnet-ustry-2
 */
import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { KeypairSigner } from '../../../src/signer';
import type { SeriesInfo, SpieldSeries } from '../../../src/series/types';

const secret = process.env.SPIELD_E2E_SECRET;
const blendId = process.env.SPIELD_E2E_BLEND_SERIES ?? 'testnet-blend-3';
const ustryId = process.env.SPIELD_E2E_USTRY_SERIES ?? 'testnet-ustry-2';
const TIMEOUT = 300_000;

const skip = (flow: string, info: SeriesInfo, reason?: string) =>
  console.warn(`[write-e2e] ${info.id}: skipped ${flow}. ${reason ?? (info.warnings.join(' ') || 'action unavailable')}`);

const hashOk = (h: string) => expect(h).toMatch(/^[a-f0-9]{64}$/i);

describe.skipIf(!secret)('Testnet write flows', () => {
  const signer = secret ? new KeypairSigner(secret) : undefined;
  const spield = new SpieldClient({ signer });

  const run = (id: string, asset: 'USDC' | 'USTRY', size: string) => {
    let series: SpieldSeries;
    let owner: string;
    // The suite leaves the market's PT reserve where it found it, so repeated runs do not drain a thin
    // testnet pool: each trade reverses what this run bought, except `keptPt` PT and YT, which the
    // redeem step burns as a pair (burning does not touch the pool).
    let boughtPt = 0n;
    let boughtYt = 0n;
    let keptPt = 0n;

    it(`${id}: trustlines`, async () => {
      series = spield.series(id);
      owner = await signer!.getAddress();
      const result = await series.ensureTrustlines();
      if (result) hashOk(result.hash);
      const pos = await series.getPosition();
      expect(pos.needsTrustline).toBe(false);
      expect(pos.asset).toBe(asset);
    }, TIMEOUT);

    it(`${id}: buy PT at the quoted fixed rate`, async () => {
      const info = await series.getInfo();
      if (!info.actions.buyPt) return skip('buyPt', info);
      const before = await series.getPosition({ owner });
      const quote = await series.quoteBuyPt({ amount: size });
      expect(quote.ptOut.raw).toBeGreaterThan(0n);
      expect(quote.fixedApyPct).toBeGreaterThan(-100);
      const result = await series.buyPt({ amount: size });
      hashOk(result.hash);
      const after = await series.getPosition({ owner });
      const got = after.pt.raw - before.pt.raw;
      boughtPt = got;
      expect(got).toBeGreaterThanOrEqual((quote.ptOut.raw * 98n) / 100n);
      expect(before.assetBalance.raw - after.assetBalance.raw).toBeLessThanOrEqual(quote.amountIn.raw);
    }, TIMEOUT);

    it(`${id}: sell the PT just bought, keeping a quarter`, async () => {
      const info = await series.getInfo();
      const pos = await series.getPosition({ owner });
      if (!info.actions.sellPt) return skip('sellPt', info);
      if (pos.pt.raw === 0n) return skip('sellPt', info, 'the wallet holds no PT');
      keptPt = boughtPt / 4n;
      // Without a buy this run, selling some held PT only adds PT to the pool, which is harmless.
      const pt = boughtPt > 0n ? boughtPt - keptPt : pos.pt.raw / 3n;
      const quote = await series.quoteSellPt({ pt });
      const result = await series.sellPt({ pt });
      hashOk(result.hash);
      const after = await series.getPosition({ owner });
      expect(pos.pt.raw - after.pt.raw).toBe(pt);
      expect(after.assetBalance.raw - pos.assetBalance.raw).toBeGreaterThanOrEqual((quote.amountOut.raw * 98n) / 100n);
    }, TIMEOUT);

    it(`${id}: buy YT with progress reporting`, async () => {
      const info = await series.getInfo();
      if (!info.actions.buyYt) return skip('buyYt', info);
      const before = await series.getPosition({ owner });
      const yt = '0.5';
      const quote = await series.quoteBuyYt({ yt });
      expect(quote.amountIn.raw).toBeGreaterThan(0n);
      const progress: string[] = [];
      const result = await series.buyYt({ yt, onProgress: (step, i, n) => progress.push(`${step} ${i}/${n}`) });
      expect(result.steps.length).toBeGreaterThanOrEqual(1);
      expect(progress.length).toBeGreaterThanOrEqual(result.steps.length);
      const after = await series.getPosition({ owner });
      boughtYt = after.yt.raw - before.yt.raw;
      expect(boughtYt).toBeGreaterThanOrEqual(5_000_000n - 10n);
    }, TIMEOUT);

    it(`${id}: sell the YT just bought, keeping the redeem pair`, async () => {
      const info = await series.getInfo();
      const pos = await series.getPosition({ owner });
      if (!info.actions.sellYt) return skip('sellYt', info);
      if (pos.yt.raw === 0n) return skip('sellYt', info, 'the wallet holds no YT');
      // Selling YT buys PT out of the pool, so sell what this run put in (less the kept pair), or a
      // capped 0.1 YT when the buy was skipped.
      const fallback = pos.yt.raw / 2n < 1_000_000n ? pos.yt.raw / 2n : 1_000_000n;
      const yt = boughtYt > keptPt ? boughtYt - keptPt : fallback;
      await series.quoteSellYt({ yt });
      const result = await series.sellYt({ yt });
      hashOk(result.hash);
      const after = await series.getPosition({ owner });
      expect(pos.yt.raw - after.yt.raw).toBe(yt);
    }, TIMEOUT);

    it(`${id}: redeem a PT+YT pair before maturity`, async () => {
      const info = await series.getInfo();
      const pos = await series.getPosition({ owner });
      if (!info.actions.redeem) return skip('redeem', info);
      if (pos.redeemable.raw === 0n) return skip('redeem', info, 'nothing redeemable (needs PT and YT before maturity)');
      const min = (...xs: bigint[]) => xs.reduce((a, b) => (a < b ? a : b));
      const pair = keptPt > 0n ? min(keptPt, pos.pt.raw, pos.yt.raw) : min(pos.pt.raw, pos.yt.raw) / 2n;
      if (pair === 0n) return skip('redeem', info, 'no PT+YT pair');
      const result = await series.redeem({ pt: pair });
      hashOk(result.hash);
      const after = await series.getPosition({ owner });
      expect(pos.pt.raw - after.pt.raw).toBe(pair);
      expect(after.assetBalance.raw).toBeGreaterThan(pos.assetBalance.raw);
    }, TIMEOUT);

    it(`${id}: claim yield when any has accrued`, async () => {
      const info = await series.getInfo();
      const pos = await series.getPosition({ owner });
      if (!info.actions.claimYield) return skip('claimYield', info);
      if (pos.claimableYield.raw === 0n) return skip('claimYield', info, 'no yield has accrued');
      const result = await series.claimYield();
      hashOk(result.hash);
    }, TIMEOUT);
  };

  describe('Blend series', () => {
    run(blendId, 'USDC', '1');

    it(`${blendId}: fixed-rate vault deposit opens a receipt`, async () => {
      const series = spield.series(blendId);
      if (series.source !== 'blend') throw new Error('expected a Blend series');
      const info = await series.getInfo();
      if (!info.actions.fixedRateDeposit) return skip('fixedRate.deposit', info);
      const quote = await series.fixedRate.quote({ amount: '1' });
      expect(quote.payout.raw).toBeGreaterThan(quote.amountIn.raw);
      const before = (await series.getPosition()).fixedRateReceipts.length;
      const result = await series.fixedRate.deposit({ amount: '1' });
      hashOk(result.hash);
      const receipts = (await series.getPosition()).fixedRateReceipts;
      expect(receipts.length).toBe(before + 1);
      expect(receipts.at(-1)!.payout.raw).toBe(quote.payout.raw);
    }, TIMEOUT);
  });

  describe('USTRY series', () => {
    run(ustryId, 'USTRY', '0.2');
  });

  it('portfolio lists the touched series', async () => {
    const portfolio = await spield.getPortfolio();
    expect(portfolio.errors).toEqual([]);
    expect(portfolio.positions.map((p) => p.seriesId)).toContain(blendId);
  }, TIMEOUT);
});
