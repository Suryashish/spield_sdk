import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { ManualSigner, SpieldClient, SpieldValidationError, mainnet } from '../../../src';
import { MAINNET_SERIES, STELLAR_NETWORK_PASSPHRASES, blendDeployment, type BlendSeriesConfig, type UstrySeriesConfig } from '../../../src/config';
import { DEFAULT_SIMULATION_SOURCE, MIN_INCLUSION_FEE, SorobanClient, toNum } from '../../../src/soroban';
import { SrMarketClient } from '../../../src/sr-market';
import { SpieldSignerError } from '../../../src/errors';
import type { BlendSeries } from '../../../src/series/types';

/**
 * Stellar mainnet, read-only. NOTHING here is signed or sent: reads are simulations, and the one
 * write path that runs stops at a signer that records the transaction and refuses to sign it.
 *
 *   pnpm run test:e2e:mainnet
 *   SPIELD_MAINNET_RPC_URL=https://your-provider pnpm run test:e2e:mainnet
 *
 * Blend Series 1 and 2 have matured; Blend Series 3 and USTRY Series 1 and 2 are live (launched
 * 2026-11-27). Every check is either an invariant (wiring, maturity, which actions are open) chosen by
 * the series' expiry against the clock, or conditioned on what the chain reports, never a pinned
 * balance, so the suite keeps passing after each series matures.
 */
const TIMEOUT = 180_000;
const network = mainnet(process.env.SPIELD_MAINNET_RPC_URL ? { rpcUrl: process.env.SPIELD_MAINNET_RPC_URL } : {});
const spield = new SpieldClient({ network });
const blendConfigs = MAINNET_SERIES.filter((s): s is BlendSeriesConfig => s.source === 'blend');
const ustryConfigs = MAINNET_SERIES.filter((s): s is UstrySeriesConfig => s.source === 'ustry');
const isLive = (expiry: number) => expiry > Math.floor(Date.now() / 1000) + 3600;
/** Etherfuse's mainnet USTRY, as its SAC names it. */
const MAINNET_USTRY = 'USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC';

/** Circle's USDC on mainnet, the asset every mainnet Blend series settles in. */
const CIRCLE_USDC = 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
/** The Blend pool both mainnet strategies supply to (deploy_mainnet_v2.state, deploy_mainnet_series2.state). */
const BLEND_POOL = 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD';
/**
 * Accounts that held mainnet positions on 2026-11-22 (PT trustline holders on Horizon). They may
 * exit at any time, so tests that need a position look for one and say so when none is left.
 */
const KNOWN_HOLDERS = [
  'GB573DB2J3GJU4FB7HEAGUOTQUYISR3G2DT2TKUDHUVLUI74QPFDRDJJ',
  'GDVY6VGSUSGE4MYQJ5FAU6NGZUEGU5AAIYB57IK4MAU7GTQOIZAS6MNM',
  // The deploy key: seeded (LP + YT) Blend Series 3 and both USTRY series on 2026-11-28.
  'GBUPDAQJPIYQWTJGVPYSBAK5BOHC3DP7ED3AKDAEZ7FJD7NOX56Z7YDF',
];

/** Records the transaction it is asked to sign, then refuses, so nothing can be submitted. */
const recordingSigner = (address: string, seen: string[]) =>
  new ManualSigner(address, async (xdr) => {
    seen.push(xdr);
    throw new Error('User declined: read-only test, nothing is signed');
  });

describe('Mainnet: configuration', () => {
  it('uses the public network and its own series list', () => {
    expect(spield.network.key).toBe('mainnet');
    expect(spield.network.networkPassphrase).toBe(STELLAR_NETWORK_PASSPHRASES.PUBLIC);
    expect(spield.listSeries().map((s) => s.id)).toEqual(
      expect.arrayContaining(['mainnet-blend-4', 'mainnet-ustry-2', 'mainnet-ustry-1', 'mainnet-blend-3', 'mainnet-blend-2', 'mainnet-blend-1']),
    );
    expect(spield.listSeries().every((s) => s.id.startsWith('mainnet-'))).toBe(true);
  });

  it('the RPC really is mainnet', async () => {
    const soroban = new SorobanClient({ network, simulationSource: DEFAULT_SIMULATION_SOURCE });
    const info = await soroban.server.getNetwork();
    expect(info.passphrase).toBe(STELLAR_NETWORK_PASSPHRASES.PUBLIC);
  }, TIMEOUT);
});

describe('Mainnet: series wiring and state', () => {
  for (const config of blendConfigs) {
    describe(config.id, () => {
      const soroban = new SorobanClient({ network: blendDeployment(network, config), simulationSource: DEFAULT_SIMULATION_SOURCE });
      const c = config.contracts;

      it('every contract points at the others in this config', async () => {
        const [
          enginePt, engineSr, marketPt, marketSr, marketYield, vaultPt, vaultSr, vaultYield, vaultUsdc,
          routerMarket, routerPt, routerSr, routerYield, routerUsdc, srStrategy, srUsdc, strategyUsdc, strategyPool,
        ] = await Promise.all([
          soroban.read(c.yieldEngine, 'pt_token'), soroban.read(c.yieldEngine, 'sr_token'),
          soroban.read(c.market, 'pt_token'), soroban.read(c.market, 'sr_token'), soroban.read(c.market, 'yield_contract'),
          soroban.read(c.vault, 'pt_token'), soroban.read(c.vault, 'sr_token'), soroban.read(c.vault, 'yield_contract'), soroban.read(c.vault, 'underlying'),
          soroban.read(c.router, 'market'), soroban.read(c.router, 'pt_token'), soroban.read(c.router, 'sr_token'),
          soroban.read(c.router, 'yield_contract'), soroban.read(c.router, 'underlying'),
          soroban.read(c.sr, 'strategy'), soroban.read(c.sr, 'underlying'),
          soroban.read(c.strategy, 'underlying'), soroban.read(c.strategy, 'pool'),
        ]);
        expect({ enginePt, marketPt, vaultPt, routerPt }).toEqual({ enginePt: c.pt, marketPt: c.pt, vaultPt: c.pt, routerPt: c.pt });
        expect({ engineSr, marketSr, vaultSr, routerSr }).toEqual({ engineSr: c.sr, marketSr: c.sr, vaultSr: c.sr, routerSr: c.sr });
        expect({ marketYield, vaultYield, routerYield }).toEqual({ marketYield: c.yieldEngine, vaultYield: c.yieldEngine, routerYield: c.yieldEngine });
        expect(routerMarket).toBe(c.market);
        expect({ vaultUsdc, routerUsdc, srUsdc, strategyUsdc }).toEqual({ vaultUsdc: c.usdc, routerUsdc: c.usdc, srUsdc: c.usdc, strategyUsdc: c.usdc });
        expect(srStrategy).toBe(c.strategy);
        expect(strategyPool).toBe(BLEND_POOL);
      }, TIMEOUT);

      it('the PT and USDC contracts are the classic assets the config names', async () => {
        const [ptName, usdcName] = await Promise.all([soroban.read(c.pt, 'name'), soroban.read(c.usdc, 'name')]);
        expect(ptName).toBe(`${config.ptAsset.code}:${config.ptAsset.issuer}`);
        expect(usdcName).toBe(CIRCLE_USDC);
      }, TIMEOUT);

      it('agrees on expiry across the engine, market, router and vault', async () => {
        const [engine, market, router, vault] = await Promise.all([
          soroban.read(c.yieldEngine, 'expiry'),
          soroban.read(c.market, 'expiry'),
          soroban.read(c.router, 'expiry'),
          soroban.read(c.vault, 'maturity'),
        ]);
        expect([toNum(engine), toNum(market), toNum(router), toNum(vault)]).toEqual(Array(4).fill(config.expiry));
      }, TIMEOUT);

      if (isLive(config.expiry)) {
        it('reports a live series that trades, with a quoted fixed rate and a seeded pool', async () => {
          const series = spield.blendSeries(config.id) as BlendSeries;
          const info = await series.getInfo();
          expect(info).toMatchObject({ id: config.id, source: 'blend', expiry: config.expiry, status: 'live', paused: false });
          expect(info.actions).toMatchObject({ buyPt: true, sellPt: true });
          expect(info.impliedApyPct).toBeGreaterThan(0);
          expect(info.liquidity.raw).toBeGreaterThan(0n);
          expect(info.depositCap?.raw).toBeGreaterThan(0n);
          const quote = await series.quoteBuyPt({ amount: '0.5' });
          // PT trades below par before maturity, so 0.5 USDC buys a little more than 0.5 PT.
          expect(quote.ptOut.raw).toBeGreaterThan(5_000_000n);
          expect(quote.ptOut.raw).toBeLessThan(5_100_000n);
        }, TIMEOUT);
      } else {
        it('reports a matured series with exits open and trading closed', async () => {
          const series = spield.blendSeries(config.id) as BlendSeries;
          const info = await series.getInfo();
          expect(info).toMatchObject({ id: config.id, source: 'blend', expiry: config.expiry, status: 'matured', paused: false });
          expect(info.actions).toMatchObject({ buyPt: false, sellPt: false, buyYt: false, sellYt: false, fixedRateDeposit: false, redeem: true });
          expect(info.impliedApyPct).toBeNull();
          expect(info.warnings.join(' ')).toMatch(/matured/);
          expect(info.tvl.raw).toBeGreaterThanOrEqual(0n);
          await expect(series.quoteBuyPt({ amount: '1' })).rejects.toBeInstanceOf(SpieldValidationError);
        }, TIMEOUT);
      }

      it('reads an empty position for a stranger', async () => {
        const owner = Keypair.random().publicKey();
        const position = await spield.series(config.id).getPosition({ owner });
        expect(position).toMatchObject({ owner, seriesId: config.id, isEmpty: true, lp: null, fixedRateReceipts: [], needsTrustline: true });
        expect(position.estimatedValue.raw).toBe(0n);
      }, TIMEOUT);
    });
  }

  for (const config of ustryConfigs) {
    describe(config.id, () => {
      const soroban = new SorobanClient({ network, simulationSource: DEFAULT_SIMULATION_SOURCE });
      const c = config.contracts;

      it('the series, its claim tokens and its market point at each other', async () => {
        const [cfg, marketSeries, marketPt, marketYt, marketAsset, assetName] = await Promise.all([
          soroban.read(c.series, 'config'),
          soroban.read(c.market!, 'series'), soroban.read(c.market!, 'pt_token'),
          soroban.read(c.market!, 'yt_token'), soroban.read(c.market!, 'asset_token'),
          soroban.read(c.asset, 'name'),
        ]);
        const k = cfg as { tokens: string[]; asset: string; oracle: string; expiry: unknown };
        expect(k.tokens).toEqual([c.receipt, c.pt, c.yt]);
        expect({ asset: k.asset, oracle: k.oracle, expiry: toNum(k.expiry as never) }).toEqual({ asset: c.asset, oracle: c.oracle, expiry: config.expiry });
        expect({ marketSeries, marketPt, marketYt, marketAsset }).toEqual({ marketSeries: c.series, marketPt: c.pt, marketYt: c.yt, marketAsset: c.asset });
        expect(assetName).toBe(MAINNET_USTRY);
        expect(`${config.assetTrustline.code}:${config.assetTrustline.issuer}`).toBe(MAINNET_USTRY);
      }, TIMEOUT);

      if (isLive(config.expiry)) {
        it('reports a live series that trades against a fresh RedStone NAV', async () => {
          const series = spield.ustrySeries(config.id);
          const [info, nav] = await Promise.all([series.getInfo(), series.getNav()]);
          expect(info).toMatchObject({ id: config.id, source: 'ustry', expiry: config.expiry, status: 'live', paused: false });
          expect(info.actions).toMatchObject({ buyPt: true, sellPt: true });
          expect(info.impliedApyPct).toBeGreaterThan(0);
          expect(info.liquidity.raw).toBeGreaterThan(0n);
          expect(nav.priceUsd).toBeGreaterThan(1);
          expect(nav.priceUsd).toBeLessThan(1.2);
          expect(nav.fresh).toBe(true);
          // USTRY PT is $1 of USD face, so 0.1 USTRY (about $0.108) buys a little more than 0.108 PT.
          const quote = await series.quoteBuyPt({ amount: '0.1' });
          expect(quote.ptOut.raw).toBeGreaterThan(1_000_000n);
          expect(quote.ptOut.raw).toBeLessThan(1_200_000n);
        }, TIMEOUT);
      }

      it('reads an empty position for a stranger', async () => {
        const owner = Keypair.random().publicKey();
        const position = await spield.series(config.id).getPosition({ owner });
        expect(position).toMatchObject({ owner, seriesId: config.id, isEmpty: true });
        expect(position.estimatedValue.raw).toBe(0n);
      }, TIMEOUT);
    });
  }

  it('getAllInfo reads every mainnet series in one call', async () => {
    const { series, errors } = await spield.getAllInfo();
    expect(errors).toEqual([]);
    expect(series.map((s) => s.id)).toEqual(spield.listSeries().map((s) => s.id));
  }, TIMEOUT);
});

describe('Mainnet: exits for real holders (simulated, never sent)', () => {
  it('reads holder portfolios without errors', async () => {
    for (const owner of KNOWN_HOLDERS) {
      const portfolio = await spield.getPortfolio({ owner });
      expect(portfolio.errors).toEqual([]);
      for (const p of portfolio.positions) {
        expect(p.seriesId.startsWith('mainnet-')).toBe(true);
        expect(p.estimatedValue.raw).toBeGreaterThan(0n);
        expect(p.needsTrustline).toBe(false);
      }
    }
  }, TIMEOUT);

  it('previews redeem and claim against the real contracts', async () => {
    let previewed = 0;
    for (const owner of KNOWN_HOLDERS) {
      for (const p of (await spield.getPortfolio({ owner })).positions) {
        const s = spield.series(p.seriesId);
        if (p.redeemable.raw > 0n) {
          const r = await s.preview('redeem', {}, { owner });
          expect(r).toMatchObject({ ok: true, simulated: true });
          previewed += 1;
        }
        const claim = await s.preview('claimYield', {}, { owner });
        // A USTRY series behind its NAV feed syncs first, so its claim can be two steps.
        const steps = s.source === 'ustry' ? [['claim'], ['sync', 'claim']] : [['claim']];
        if (p.claimableYield.raw > 0n) {
          expect(claim).toMatchObject({ ok: true, simulated: true });
          expect(steps).toContainEqual((claim as { steps: string[] }).steps);
        }
        else expect(claim).toMatchObject({ ok: false, reason: 'nothing_to_claim' });
      }
    }
    if (previewed === 0) console.warn('No known mainnet holder has anything left to redeem; the redeem preview was not exercised.');
  }, TIMEOUT);

  it('builds a mainnet transaction with a market-rate fee and stops at the signer', async () => {
    // redeemMatured only acts on matured series, so only a matured position qualifies a holder.
    const matured = new Set(spield.listSeries({ status: 'matured' }).map((s) => s.id));
    let holder: string | undefined;
    for (const owner of KNOWN_HOLDERS) {
      if ((await spield.getPortfolio({ owner })).positions.some((p) => matured.has(p.seriesId) && (p.redeemable.raw > 0n || p.claimableYield.raw > 0n))) {
        holder = owner;
        break;
      }
    }
    if (!holder) {
      console.warn('No known mainnet holder has anything matured left; the signing path was not exercised.');
      return;
    }
    const seen: string[] = [];
    const result = await spield.redeemMatured({ signer: recordingSigner(holder, seen) });
    // The signer refused: the run stops at the first transaction, which was never submitted.
    expect(result.stoppedBy?.reason).toBe('wallet_rejected');
    expect(result.steps.filter((s) => s.ok)).toEqual([]);
    expect(seen).toHaveLength(1);

    const tx = TransactionBuilder.fromXDR(seen[0], STELLAR_NETWORK_PASSPHRASES.PUBLIC);
    expect('source' in tx && tx.source).toBe(holder);
    expect(tx.networkPassphrase).toBe(STELLAR_NETWORK_PASSPHRASES.PUBLIC);
    const envelope = tx.toEnvelope().v1().tx();
    const resourceFee = BigInt(envelope.ext().sorobanData().resourceFee().toString());
    const inclusion = BigInt(tx.fee) - resourceFee;
    expect(resourceFee).toBeGreaterThan(0n);
    expect(inclusion).toBeGreaterThanOrEqual(BigInt(MIN_INCLUSION_FEE));
    // The automatic fee follows the network (200 stroops on 2026-11-22) and never exceeds 0.1 XLM.
    expect(inclusion).toBeLessThanOrEqual(1_000_000n);
  }, TIMEOUT);

  it('LP withdrawal (advanced API) simulates for a real LP and stops at the signer', async () => {
    const config = blendConfigs.find((s) => s.id === 'mainnet-blend-2')!;
    const deployment = blendDeployment(network, config);
    const soroban = new SorobanClient({ network: deployment, simulationSource: DEFAULT_SIMULATION_SOURCE });
    for (const owner of KNOWN_HOLDERS) {
      const lp = await new SrMarketClient(deployment, soroban).getLpPosition({ owner });
      if (lp.shares.raw === 0n) continue;
      const seen: string[] = [];
      const market = new SrMarketClient(deployment, soroban, recordingSigner(owner, seen));
      // Simulation passing is what reaches the signer; a contract refusal would throw SpieldContractError first.
      await expect(market.removeLiquidity({ shares: lp.shares.raw })).rejects.toBeInstanceOf(SpieldSignerError);
      expect(seen).toHaveLength(1);
      return;
    }
    console.warn('No known mainnet holder still has LP in Series 2; LP withdrawal was not exercised.');
  }, TIMEOUT);
});
