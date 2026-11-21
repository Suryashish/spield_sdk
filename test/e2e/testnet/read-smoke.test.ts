import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { blendDeployment, testnet, type BlendSeriesConfig } from '../../../src/config';
import { SpieldClient } from '../../../src/client';
import { SpieldValidationError } from '../../../src/errors';
import { DEFAULT_SIMULATION_SOURCE, SorobanClient, toNum } from '../../../src/soroban';
import type { BlendSeries } from '../../../src/series/types';
import { TESTNET_SERIES } from '../../../src/config';

/**
 * Curated reads against every Blend series on Testnet.
 *
 * The three deployments are deliberately different (an expired one, an older binary whose deposit
 * cap is exceeded, a current one with an almost empty market), so nothing here pins a number that
 * drifts under us. Each assertion is either an invariant or is conditioned on what `getInfo()`
 * itself reports for that series.
 */
const client = new SpieldClient({ network: testnet() });
const blendConfigs = TESTNET_SERIES.filter((s): s is BlendSeriesConfig => s.source === 'blend');

describe('Testnet curated read smoke (Blend series)', () => {
  it('registers the Blend series this smoke test expects', () => {
    expect(blendConfigs.map((s) => s.id)).toEqual(
      expect.arrayContaining(['testnet-blend-1', 'testnet-blend-2', 'testnet-blend-3']),
    );
  });

  for (const config of blendConfigs) {
    describe(config.id, () => {
      const series = client.blendSeries(config.id) as BlendSeries;

      it('agrees on expiry across the engine, market, router and vault', async () => {
        const soroban = new SorobanClient({
          network: blendDeployment(testnet(), config),
          simulationSource: DEFAULT_SIMULATION_SOURCE,
        });
        const c = config.contracts;
        const [engine, market, router, vault] = await Promise.all([
          soroban.read(c.yieldEngine, 'expiry'),
          soroban.read(c.market, 'expiry'),
          soroban.read(c.router, 'expiry'),
          soroban.read(c.vault, 'maturity'),
        ]);
        expect([toNum(engine), toNum(market), toNum(router), toNum(vault)]).toEqual(Array(4).fill(config.expiry));
      });

      it('reports coherent info and never throws on a degraded deployment', async () => {
        const info = await series.getInfo();
        expect(info.id).toBe(config.id);
        expect(info.source).toBe('blend');
        expect(info.expiry).toBe(config.expiry);
        expect(info.status).toBe(Date.now() / 1000 >= config.expiry ? 'matured' : 'live');
        expect(info.tvl.raw).toBeGreaterThan(0n);
        expect(info.liquidity.raw).toBeGreaterThanOrEqual(0n);
        if (info.depositHeadroom) {
          expect(info.depositHeadroom.raw).toBeGreaterThanOrEqual(0n);
          expect(info.depositCap).not.toBeNull();
        }
        expect(info.fixedRateVaultPct).not.toBeNull();
        expect(typeof info.paused).toBe('boolean');
        expect(Array.isArray(info.warnings)).toBe(true);

        if (info.status === 'matured') {
          expect(info.actions).toMatchObject({
            buyPt: false, sellPt: false, buyYt: false, sellYt: false, fixedRateDeposit: false, redeem: true,
          });
          expect(info.impliedApyPct).toBeNull();
          expect(info.warnings.join(' ')).toMatch(/matured/);
        }
        const atCap = info.depositHeadroom !== null && info.depositHeadroom.raw === 0n;
        if (atCap && info.status === 'live') {
          expect(info.actions.buyPt).toBe(false);
          expect(info.warnings.join(' ')).toMatch(/deposit cap/);
        }
        if (info.status === 'live' && !info.actions.sellPt) {
          // Either an empty market or a paused one: say so, and show no rate.
          expect(info.warnings.length).toBeGreaterThan(0);
        }
        if (info.impliedApyPct !== null) {
          expect(info.impliedApyPct).toBeGreaterThan(-100);
          expect(info.impliedApyPct).toBeLessThan(1000);
          expect(info.ptPrice).not.toBeNull();
          expect(info.ptPrice!).toBeGreaterThan(0);
        }
      });

      it('reads an empty position for a stranger', async () => {
        const owner = Keypair.random().publicKey();
        const position = await series.getPosition({ owner });
        expect(position.owner).toBe(owner);
        expect(position.seriesId).toBe(config.id);
        expect(position.isEmpty).toBe(true);
        expect(position.assetBalance.raw).toBe(0n);
        expect(position.pt.raw).toBe(0n);
        expect(position.yt.raw).toBe(0n);
        expect(position.lp).toBeNull();
        expect(position.fixedRateReceipts).toEqual([]);
        expect(position.estimatedValue.raw).toBe(0n);
        expect(position.needsTrustline).toBe(true);
      });

      it('quotes where the market has liquidity and explains why where it does not', async () => {
        const info = await series.getInfo();
        if (info.actions.buyPt) {
          const buy = await series.quoteBuyPt({ amount: '0.1' });
          expect(buy.ptOut.raw).toBeGreaterThan(0n);
          expect(Number.isFinite(buy.fixedApyPct)).toBe(true);
          expect(buy.payoutAtMaturity.raw).toBe(buy.ptOut.raw);
        } else if (info.status === 'live') {
          // Empty pool or capped deposits: the quote either works or fails with a clear validation error.
          await series.quoteBuyPt({ amount: '0.1' }).then(
            (q) => expect(q.ptOut.raw).toBeGreaterThan(0n),
            (err) => expect(err).toBeInstanceOf(SpieldValidationError),
          );
        } else {
          await expect(series.quoteBuyPt({ amount: '0.1' })).rejects.toBeInstanceOf(SpieldValidationError);
        }
        if (info.actions.sellPt) {
          const sell = await series.quoteSellPt({ pt: '0.1' });
          expect(sell.amountOut.raw).toBeGreaterThan(0n);
        }
        if (info.actions.buyYt) {
          const yt = await series.quoteBuyYt({ yt: '0.1' });
          expect(yt.amountIn.raw).toBeGreaterThan(0n);
        }
        if (info.actions.fixedRateDeposit) {
          const q = await series.fixedRate.quote({ amount: '10' });
          expect(q.payout.raw).toBeGreaterThanOrEqual(q.amountIn.raw);
          expect(q.ratePct).toBeGreaterThan(0);
        }
      });
    });
  }

  it('lists the stranger in no portfolio', async () => {
    const portfolio = await client.getPortfolio({ owner: Keypair.random().publicKey(), series: blendConfigs.map((s) => s.id) });
    expect(portfolio.positions).toEqual([]);
    expect(portfolio.errors).toEqual([]);
  });
});
