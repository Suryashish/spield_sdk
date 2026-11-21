/**
 * The whole life of a USTRY series on Testnet, through the SDK: every trade, preview, receipts,
 * yield, a paused series, a full cap, a series without a market, maturity, finalization and
 * settlement. It needs a short-lived fixture series (one that matures in minutes, with its own NAV
 * oracle), so it runs only when these are set:
 *
 *   SPIELD_E2E_USTRY_FIXTURE     path to the fixture manifest ({ series: <UstrySeriesConfig> })
 *   SPIELD_E2E_SECRET            the trader (holds USTRY and the market seed)
 *   SPIELD_E2E_ADMIN_SECRET      the fixture series admin (pause and cap)
 *   SPIELD_E2E_PUBLISHER_SECRET  the fixture oracle publisher (NAV samples)
 *
 * The run waits for the fixture to mature, so give it the time left to maturity plus a few minutes.
 * Make a fixture with the Spield contracts repository's
 * `contract/spield/scripts/ustry_sdk_fixture.mjs 25 manifest.json` (it matures 25 minutes later).
 */
import { readFileSync } from 'node:fs';
import { xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { KeypairSigner, SpieldClient, SpieldSdkError, defineSeries, testnet, type UstrySeriesConfig } from '../../../src';
import { SorobanClient } from '../../../src/advanced';
import { addr, i128, u64 } from '../../../src/soroban';

const env = process.env;
const enabled = !!(env.SPIELD_E2E_USTRY_FIXTURE && env.SPIELD_E2E_SECRET && env.SPIELD_E2E_ADMIN_SECRET && env.SPIELD_E2E_PUBLISHER_SECRET);
const STEP = 180_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);
const reasonOf = (p: Promise<unknown>) => p.then(() => 'no error', (e) => (e instanceof SpieldSdkError ? e.reason : `raw: ${String(e)}`));

describe.skipIf(!enabled)('USTRY series lifecycle on a Testnet fixture', () => {
  const config = enabled ? defineSeries(JSON.parse(readFileSync(env.SPIELD_E2E_USTRY_FIXTURE!, 'utf8')).series as UstrySeriesConfig) : ({} as UstrySeriesConfig);
  const trader = new KeypairSigner(env.SPIELD_E2E_SECRET ?? 'S');
  const admin = enabled ? new KeypairSigner(env.SPIELD_E2E_ADMIN_SECRET!) : trader;
  const publisher = enabled ? new KeypairSigner(env.SPIELD_E2E_PUBLISHER_SECRET!) : trader;
  const spield = new SpieldClient({ signer: trader, series: [config], registry: false });
  const series = () => spield.ustrySeries(config.id);
  // Direct contract calls the series API deliberately does not offer (a receipts-only deposit, oracle
  // samples, admin pause and cap), through the /advanced client.
  const raw = (signer: KeypairSigner) => new SorobanClient({ network: testnet(), simulationSource: 'GBNFA2ZXVNTWC6MJNVTLPC2PR6OC6WRSJKDQ6N7CP3SLGADI66X3TJYT', signer });
  let owner = '';
  const position = () => series().getPosition({ owner });

  /** Publish a NAV sample `bps` above the current one (the fixture oracle accepts one a minute). */
  const publishNav = async (bps: bigint, notBefore = 0) => {
    const nav = await series().getNav();
    const at = Math.max(Math.floor(nav.updatedAt.getTime() / 1000) + 65, notBefore);
    while (now() - 10 < at) await sleep(5_000);
    const price = (BigInt(Math.round(nav.priceUsd * 1e8)) * (10_000n + bps)) / 10_000n;
    await raw(publisher).write(config.contracts.oracle, 'publish', [i128(price), u64(now() - 10)]);
  };

  it('a live series: market data, NAV, trustlines and an exact preview', async () => {
    owner = await trader.getAddress();
    const info = await series().getInfo();
    expect(info).toMatchObject({ status: 'live', paused: false });
    expect(info.actions).toMatchObject({ buyPt: true, sellPt: true, buyYt: true, sellYt: true, redeem: true });
    expect((await series().getNav()).fresh).toBe(true);
    expect(await series().ensureTrustlines()).toBeNull();
    expect(await series().preview('buyPt', { amount: '1' })).toEqual({ ok: true, steps: ['buy'], signatures: 1, simulated: true });
  }, STEP);

  it('buys PT at the quote and sells part of it back', async () => {
    const before = await position();
    const quote = await series().quoteBuyPt({ amount: '1' });
    await series().buyPt({ amount: '1' });
    const after = await position();
    expect(after.pt.raw - before.pt.raw).toBeGreaterThanOrEqual((quote.ptOut.raw * 98n) / 100n);
    const sold = (after.pt.raw - before.pt.raw) / 2n;
    await series().sellPt({ pt: sold });
    expect((await position()).pt.raw).toBe(after.pt.raw - sold);
  }, STEP);

  it('buys YT and sells part of it', async () => {
    const before = await position();
    await series().buyYt({ yt: '2' });
    const mid = await position();
    expect(mid.yt.raw - before.yt.raw).toBeGreaterThanOrEqual(19_900_000n);
    await series().sellYt({ yt: '0.5' });
    expect(mid.yt.raw - (await position()).yt.raw).toBe(5_000_000n);
  }, STEP);

  it('redeems a PT+YT pair before maturity', async () => {
    const before = await position();
    await series().redeem({ pt: '0.2' });
    const after = await position();
    expect(before.pt.raw - after.pt.raw).toBe(2_000_000n);
    expect(before.yt.raw - after.yt.raw).toBe(2_000_000n);
    expect(after.assetBalance.raw).toBeGreaterThan(before.assetBalance.raw);
  }, STEP);

  it('holds unsplit receipts, counted in what redeem() would pay', async () => {
    const before = await position();
    await raw(trader).write(config.contracts.series, 'deposit', [addr(owner), i128(5_000_000n)]);
    const holding = await spield.ustrySeries(config.id).getPosition({ owner });
    expect(holding.redeemable.raw).toBeGreaterThan(before.redeemable.raw);
  }, STEP);

  it('accrues and claims YT yield after the NAV rises (sync, then claim)', async () => {
    await publishNav(30n); // +0.30%
    const accrued = await series().preview('claimYield');
    expect(accrued).toMatchObject({ ok: true, steps: ['sync', 'claim'] });
    const before = await position();
    const result = await series().claimYield();
    expect(result.steps.length).toBeGreaterThanOrEqual(1);
    expect((await position()).assetBalance.raw).toBeGreaterThan(before.assetBalance.raw);
  }, STEP);

  it('a paused series refuses new YT with reason "paused", while exits still work', async () => {
    await raw(admin).write(config.contracts.series, 'set_paused', [xdr.ScVal.scvBool(true)]);
    try {
      const info = await series().getInfo();
      expect(info.actions.buyYt).toBe(false);
      expect(info.warnings.join(' ')).toMatch(/paused/i);
      expect(await series().preview('buyYt', { yt: '1' })).toMatchObject({ ok: false, reason: 'paused' });
      expect(await series().preview('sellPt', { pt: '0.01' })).toMatchObject({ ok: true });
    } finally {
      await raw(admin).write(config.contracts.series, 'set_paused', [xdr.ScVal.scvBool(false)]);
    }
  }, STEP);

  it('a full deposit cap refuses new YT with reason "cap_reached"', async () => {
    await raw(admin).write(config.contracts.series, 'set_cap', [i128(1n)]);
    try {
      expect(await series().preview('buyYt', { yt: '1' })).toMatchObject({ ok: false, reason: 'cap_reached' });
      expect((await series().getInfo()).warnings.join(' ')).toMatch(/cap/i);
    } finally {
      await raw(admin).write(config.contracts.series, 'set_cap', [i128(10_000n * 10_000_000n)]);
    }
  }, STEP);

  it('a series configured without a market still reads, and refuses trades with "bad_config"', async () => {
    const { market: _market, ...rest } = config.contracts;
    const noMarket = defineSeries({ ...config, id: 'testnet-ustry-fixture-no-market', contracts: rest });
    const s = new SpieldClient({ signer: trader, series: [noMarket], registry: false }).ustrySeries(noMarket.id);
    expect((await s.getInfo()).actions.buyPt).toBe(false);
    expect((await s.getPosition({ owner })).pt.raw).toBeGreaterThan(0n);
    expect(await reasonOf(s.quoteBuyPt({ amount: '1' }))).toBe('bad_config');
  }, STEP);

  it('refuses impossible requests up front with the right reason', async () => {
    expect(await reasonOf(series().sellPt({ pt: '100000' }))).toBe('insufficient_balance');
    expect(await reasonOf(series().buyPt({ amount: '100000' }))).toBe('insufficient_balance');
    expect(await reasonOf(series().buyPt({ amount: '0' }))).toBe('invalid_input');
    expect((await spield.getAllInfo()).series.map((s) => s.id)).toEqual([config.id]);
    expect((await spield.getPortfolio()).positions.map((p) => p.seriesId)).toEqual([config.id]);
  }, STEP);

  it('waits for maturity', async () => {
    while (now() < config.expiry + 20) await sleep(10_000);
  }, 40 * 60_000);

  it('after maturity: trading is closed, and redeeming waits for finalization', async () => {
    const info = await series().getInfo();
    expect(info.status).toBe('matured');
    expect(info.actions).toMatchObject({ buyPt: false, sellPt: false, buyYt: false, sellYt: false });
    expect(await reasonOf(series().sellPt({ pt: '0.01' }))).toBe('series_matured');
    expect(await series().preview('redeem')).toMatchObject({ ok: false, reason: 'not_finalized' });
  }, STEP);

  it('a NAV sample after maturity makes it finalizable; redeemMatured settles everything', async () => {
    await publishNav(0n, config.expiry + 1);
    expect(await series().preview('redeem')).toMatchObject({ ok: true, steps: ['finalize', 'redeem', 'withdraw'] });
    const before = await position();
    expect(before.pt.raw).toBeGreaterThan(0n);
    const result = await spield.redeemMatured();
    expect(result.stoppedBy).toBeUndefined();
    expect(result.steps.filter((s) => !s.ok)).toEqual([]);
    expect(result.steps.map((s) => s.action)).toContain('redeem');
    const after = await position();
    expect(after.pt.raw).toBe(0n);
    expect(after.redeemable.raw).toBe(0n);
    expect(after.assetBalance.raw).toBeGreaterThan(before.assetBalance.raw);
  }, STEP);

  it('nothing is left to settle', async () => {
    expect(await reasonOf(series().redeem())).toBe('nothing_to_redeem');
    expect((await spield.redeemMatured()).steps).toEqual([]);
  }, STEP);
});
