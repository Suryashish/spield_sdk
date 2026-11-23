import { describe, expect, it } from 'vitest';
import { SpieldContractError, SpieldSignerError, SpieldValidationError } from '../../src/errors';
import { createUstrySeries, receiptHeadroomOf } from '../../src/series/ustry';
import { tokenAmount } from '../../src/amount';
import { UstrySeriesClient } from '../../src/ustry/series-client';
import { faceToUstry } from '../../src/ustry/math';
import { FACTOR, OWNER, START, USTRY_CONFIG, lastWrite, setup, type Setup, type World } from '../helpers/fake-ustry';

const C = USTRY_CONFIG.contracts;
const handle = (s: Setup) => createUstrySeries(s.config, s.ctx, s.internals);
const methods = (s: Setup) => s.chain.writes.map((w) => w.method);

describe('USTRY series: NAV and info', () => {
  it('builds against the real Soroban client when nothing is injected', () => {
    const s = setup();
    const series = createUstrySeries(s.config, s.ctx);
    expect(series.id).toBe('testnet-ustry-2');
    expect(series.summary().asset).toBe('USTRY');
  });

  it('reports the NAV as a number with its age limit', async () => {
    const s = setup((w) => { w.status.fresh = false; });
    const nav = await handle(s).getNav();
    expect(nav.priceUsd).toBeCloseTo(1.108276, 6);
    expect(nav.updatedAt).toEqual(new Date((START - 3_600) * 1000));
    expect(nav.fresh).toBe(false);
    expect(nav.maxAgeSeconds).toBe(46_800);
  });

  it('exposes live summary getters that follow the clock', () => {
    const s = setup();
    const series = handle(s);
    expect(series.source).toBe('ustry');
    expect(series.asset).toBe('USTRY');
    expect(series.status).toBe('live');
    expect(series.daysToMaturity).toBe(10);
    s.chain.world.now = USTRY_CONFIG.expiry + 5;
    expect(series.status).toBe('matured');
    expect(series.daysToMaturity).toBe(0);
  });

  it('opens every action on a healthy series and reports pool, backing and cap in USTRY', async () => {
    const s = setup();
    const info = await handle(s).getInfo();
    expect(info.actions).toEqual({
      buyPt: true, sellPt: true, buyYt: true, sellYt: true, redeem: true, claimYield: true, fixedRateDeposit: false,
    });
    expect(info.warnings).toEqual([]);
    expect(info.fixedRateVaultPct).toBeNull();
    expect(info.paused).toBe(false);
    expect(info.impliedApyPct).toBeCloseTo(3.3917647770, 6);
    // PT is USD face, so its USTRY price is the face price times USTRY per face (~0.9023), not ~1.
    expect(info.ptPrice).toBeCloseTo(0.9015347371, 8);
    expect(info.tvl.raw).toBe(387_068_936n + 3_040_977_007n);
    expect(info.tvl.symbol).toBe('USTRY');
    expect(info.depositCap?.raw).toBe(10_000_000_000n);
    expect(info.depositHeadroom?.raw).toBe(10_000_000_000n - info.tvl.raw);
    // Pool depth: the USTRY leg plus the PT leg valued in USTRY at the market price.
    const ptLeg = (2_911_610_017n * FACTOR * 999_149_312_323n) / (10n ** 18n * 10n ** 12n);
    expect(info.liquidity.raw).toBe(3_105_535_290n + ptLeg);
  });

  it('closes only YT buys on a stale NAV and says why', async () => {
    const s = setup((w) => {
      w.status = { ...w.status, fresh: false, entry_open: false };
      w.market.yt_entry_open = false;
      w.state.obsAt = START - 3 * 86_400;
    });
    const info = await handle(s).getInfo();
    expect(info.actions.buyYt).toBe(false);
    expect(info.actions).toMatchObject({ buyPt: true, sellPt: true, sellYt: true, redeem: true, claimYield: true });
    expect(info.warnings).toHaveLength(1);
    expect(info.warnings[0]).toMatch(/stale.*3 days old.*13 hours/);
    expect(info.warnings[0]).toMatch(/PT trades, YT sales, redemptions and claims do not need it/);
  });

  it('explains an unreadable feed, a drawdown and a reached cap', async () => {
    const down = await handle(setup((w) => { w.status = { ...w.status, oracle_ok: false, fresh: false, entry_open: false }; w.market.yt_entry_open = false; })).getInfo();
    expect(down.warnings.join(' ')).toMatch(/cannot be read/);
    const drawdown = await handle(setup((w) => { w.status.entry_open = false; w.market.yt_entry_open = false; w.state.obsPrice = 109_000_000n; })).getInfo();
    expect(drawdown.warnings.join(' ')).toMatch(/below its previous high/);
    expect(drawdown.actions.buyYt).toBe(false);
    const capped = await handle(setup((w) => { w.cfg.cap = w.state.receipts + w.state.backing; w.status.entry_open = false; w.market.yt_entry_open = false; })).getInfo();
    expect(capped.depositHeadroom?.raw).toBe(0n);
    expect(capped.warnings.join(' ')).toMatch(/cap is reached/);
    expect(capped.actions.buyYt).toBe(false);
  });

  describe('caps', () => {
    // The default fixture: receipts 387_068_936, backing 3_040_977_007.
    const RECEIPTS = 387_068_936n;
    const BACKING = 3_040_977_007n;
    const closed = (w: World) => { w.status.entry_open = false; w.market.yt_entry_open = false; };

    it('new shape: a full receipt cap does not close YT buys, and the split cap is what is reported', async () => {
      const s = setup((w) => { w.cfg.cap = RECEIPTS; w.cfg.splitCap = 5_000_000_000n; });
      const info = await handle(s).getInfo();
      expect(info.actions.buyYt).toBe(true);
      expect(info.warnings).toEqual([]);
      expect(info.depositCap?.raw).toBe(5_000_000_000n);
      expect(info.depositHeadroom?.raw).toBe(5_000_000_000n - BACKING);
      await expect(handle(s).buyYt({ yt: '1', maxAmountIn: '1' })).resolves.toBeDefined();
    });

    it('new shape: headroom is exact at the boundary and the split cap closes YT buys with its own reason', async () => {
      const oneLeft = await handle(setup((w) => { w.cfg.splitCap = BACKING + 1n; })).getInfo();
      expect(oneLeft.depositHeadroom?.raw).toBe(1n);
      expect(oneLeft.actions.buyYt).toBe(true);
      const full = await handle(setup((w) => { w.cfg.splitCap = BACKING; closed(w); })).getInfo();
      expect(full.depositHeadroom?.raw).toBe(0n);
      expect(full.actions.buyYt).toBe(false);
      expect(full.warnings.join(' ')).toMatch(/split cap is reached/);
      // Receipts do not count against the split cap, and a lowered split cap never goes negative.
      const over = await handle(setup((w) => { w.cfg.splitCap = BACKING - 5n; closed(w); })).getInfo();
      expect(over.depositHeadroom?.raw).toBe(0n);
    });

    it('new shape: buyYt stops before signing with the split-cap reason and reason cap_reached', async () => {
      const s = setup((w) => { w.cfg.splitCap = BACKING; closed(w); });
      const err = await handle(s).buyYt({ yt: '100' }).catch((e) => e);
      expect(err).toBeInstanceOf(SpieldValidationError);
      expect(err.reason).toBe('cap_reached');
      expect(err.message).toMatch(/split cap is reached/);
      expect(s.chain.writes).toHaveLength(0);
    });

    it('older shape (no split_cap view): one cap over receipts plus backing, exact at the boundary', async () => {
      const oneLeft = await handle(setup((w) => { w.cfg.cap = RECEIPTS + BACKING + 1n; })).getInfo();
      expect(oneLeft.depositCap?.raw).toBe(RECEIPTS + BACKING + 1n);
      expect(oneLeft.depositHeadroom?.raw).toBe(1n);
      expect(oneLeft.actions.buyYt).toBe(true);
      const full = await handle(setup((w) => { w.cfg.cap = RECEIPTS + BACKING; closed(w); })).getInfo();
      expect(full.depositHeadroom?.raw).toBe(0n);
      expect(full.actions.buyYt).toBe(false);
      expect(full.warnings.join(' ')).toMatch(/deposit cap is reached/);
      expect(full.warnings.join(' ')).not.toMatch(/split cap/);
    });

    it('receiptHeadroomOf: receipts alone against the cap on a new series, the combined rule on an older one', async () => {
      const s = setup((w) => { w.cfg.cap = RECEIPTS + 7n; w.cfg.splitCap = 1n; });
      const client = new UstrySeriesClient(USTRY_CONFIG, s.chain as never);
      const [cfg, state] = await Promise.all([client.getConfig(), client.getState()]);
      expect(receiptHeadroomOf(cfg, state)).toBe(7n);
      expect(receiptHeadroomOf({ ...cfg, cap: tokenAmount(RECEIPTS, 'USTRY', 7) }, state)).toBe(0n);
      const older = { ...cfg, splitCap: null, cap: tokenAmount(RECEIPTS + BACKING + 9n, 'USTRY', 7) };
      expect(receiptHeadroomOf(older, state)).toBe(9n);
      expect(receiptHeadroomOf({ ...older, cap: tokenAmount(RECEIPTS, 'USTRY', 7) }, state)).toBe(0n);
    });
  });

  it('flags a clawback shortfall and freezes payouts, but not PT trades', async () => {
    const s = setup((w) => { w.custody -= 500_000n; });
    const info = await handle(s).getInfo();
    expect(info.warnings.join(' ')).toMatch(/holds 0\.05 USTRY less than it owes/);
    expect(info.actions).toMatchObject({ redeem: false, claimYield: false, sellYt: false, buyYt: false, buyPt: true, sellPt: true });
  });

  it('freezes all trading when the pool itself is short', async () => {
    const info = await handle(setup((w) => { w.market.custody_ok = false; })).getInfo();
    expect(info.warnings.join(' ')).toMatch(/pool holds less than its recorded reserves/);
    expect(info.actions).toMatchObject({ buyPt: false, sellPt: false, buyYt: false, sellYt: false });
  });

  it('reports a paused market', async () => {
    const info = await handle(setup((w) => { w.market.paused = true; })).getInfo();
    expect(info.paused).toBe(true);
    expect(info.actions.buyPt).toBe(false);
    expect(info.warnings.join(' ')).toMatch(/market is paused/);
  });

  it('works without a market and says so', async () => {
    const config = { ...USTRY_CONFIG, contracts: { ...USTRY_CONFIG.contracts, market: undefined } };
    const s = setup(undefined, { config });
    const info = await handle(s).getInfo();
    expect(info.warnings.join(' ')).toMatch(/no PT\/USTRY market/);
    expect(info.actions).toMatchObject({ buyPt: false, sellPt: false, buyYt: false, sellYt: false, redeem: true });
    expect(info.impliedApyPct).toBeNull();
    expect(info.ptPrice).toBeNull();
    await expect(handle(s).quoteBuyPt({ amount: '1' })).rejects.toThrow(/no PT\/USTRY market/);
  });

  it('still answers when one read fails', async () => {
    const info = await handle(setup((w) => { w.failing.add('reserves'); })).getInfo();
    expect(info.warnings.join(' ')).toMatch(/Could not read the market reserves/);
    expect(info.actions.buyPt).toBe(false);
    expect(info.tvl.raw).toBeGreaterThan(0n);
  });

  it('reports a matured series awaiting finalization, then finalizable, then finalized', async () => {
    const pending = await handle(setup((w) => { w.now = USTRY_CONFIG.expiry + 60; })).getInfo();
    expect(pending.status).toBe('matured');
    expect(pending.actions).toMatchObject({ buyPt: false, sellPt: false, buyYt: false, sellYt: false, redeem: false });
    expect(pending.impliedApyPct).toBeNull();
    expect(pending.warnings.join(' ')).toMatch(/matured but is not finalized.*2026-12-01/);

    const finalizable = await handle(setup((w) => { w.now = USTRY_CONFIG.expiry + 60; w.status.finalizable = true; })).getInfo();
    expect(finalizable.actions.redeem).toBe(true);
    expect(finalizable.warnings.join(' ')).toMatch(/first redeem\(\) also finalizes/);

    const done = await handle(setup((w) => { w.now = USTRY_CONFIG.expiry + 60; w.state.finalized = true; })).getInfo();
    expect(done.actions.redeem).toBe(true);
  });

  it('warns when published NAV is not folded in yet', async () => {
    const info = await handle(setup((w) => { w.status.synced = false; })).getInfo();
    expect(info.warnings.join(' ')).toMatch(/not folded in yet/);
  });
});

describe('USTRY series: position', () => {
  it('values PT, YT, yield, LP and receipts in USTRY and sizes the default redeem', async () => {
    const s = setup((w) => {
      w.holding = { receipt: 20_000_000n, pt: 100_000_000n, yt: 60_000_000n, factor: FACTOR + 1_000_000_000_000_000n, accrued: 5_000n };
      w.market.lp = [10_000_000n, 1_000_000n, 900_000n];
      w.walletUstry = 77n;
    });
    const p = await handle(s).getPosition({ owner: OWNER });
    expect(p.seriesId).toBe('testnet-ustry-2');
    expect(p.asset).toBe('USTRY');
    expect(p.assetBalance.raw).toBe(77n);
    expect(p.pt.raw).toBe(100_000_000n);
    expect(p.yt.raw).toBe(60_000_000n);
    // accrued + yt * (settled factor - current factor) / scale
    const fresh = (60_000_000n * 1_000_000_000_000_000n) / 10n ** 18n;
    expect(p.claimableYield.raw).toBe(5_000n + fresh);
    // Before maturity only PT + YT pairs combine (60 face), plus the 2 USTRY of receipts.
    expect(p.redeemable.raw).toBe(faceToUstry(60_000_000n, FACTOR) + 20_000_000n);
    expect(p.lp?.shares.raw).toBe(10_000_000n);
    expect(p.lp!.value.raw).toBeGreaterThan(900_000n);
    expect(p.fixedRateReceipts).toEqual([]);
    expect(p.needsTrustline).toBe(false);
    expect(p.isEmpty).toBe(false);
    // PT + YT valued at market are worth no more than their combine value; the rest is yield, LP and receipts.
    const pairValue = faceToUstry(60_000_000n, FACTOR);
    expect(p.estimatedValue.raw).toBeGreaterThan(pairValue);
    expect(p.estimatedValue.raw).toBeLessThan(pairValue + faceToUstry(40_000_000n, FACTOR) + 20_000_000n + p.claimableYield.raw + p.lp!.value.raw + 1n);
  });

  it('reports claimableYieldAfterSync from the status state, and leaves claimableYield on the stored state', async () => {
    const settledAt = FACTOR + 1_000_000_000_000_000n;
    const s = setup((w) => {
      w.status.synced = false;
      w.statusFactor = FACTOR - 2_000_000_000_000_000n; // the feed holds a higher NAV the series has not folded in
      w.holding = { receipt: 0n, pt: 0n, yt: 60_000_000n, factor: settledAt, accrued: 5_000n };
    });
    const p = await handle(s).getPosition({ owner: OWNER });
    expect(p.claimableYield.raw).toBe(5_000n + (60_000_000n * 1_000_000_000_000_000n) / 10n ** 18n);
    expect(p.claimableYieldAfterSync?.raw).toBe(5_000n + (60_000_000n * 3_000_000_000_000_000n) / 10n ** 18n);
    expect(p.claimableYieldAfterSync!.raw).toBeGreaterThan(p.claimableYield.raw);
    expect(p.claimableYieldAfterSync?.symbol).toBe('USTRY');
    // The totals stay on the stored basis, so the new field does not move them.
    const base = setup((w) => { w.holding = { receipt: 0n, pt: 0n, yt: 60_000_000n, factor: settledAt, accrued: 5_000n }; });
    expect((await handle(base).getPosition({ owner: OWNER })).estimatedValue.raw).toBe(p.estimatedValue.raw);
  });

  it('makes the two claimable bases equal when the series is up to date, and omits the field if status is unreadable', async () => {
    const s = setup((w) => { w.holding = { receipt: 0n, pt: 0n, yt: 60_000_000n, factor: FACTOR + 10n ** 15n, accrued: 9n }; });
    const p = await handle(s).getPosition({ owner: OWNER });
    expect(p.claimableYieldAfterSync?.raw).toBe(p.claimableYield.raw);
    const broken = setup((w) => { w.failing.add('status'); w.holding = { receipt: 0n, pt: 0n, yt: 60_000_000n, factor: FACTOR + 10n ** 15n, accrued: 9n }; });
    const q = await handle(broken).getPosition({ owner: OWNER });
    expect(q.claimableYield.raw).toBeGreaterThan(0n);
    expect(q).not.toHaveProperty('claimableYieldAfterSync');
  });

  it('is empty and needs a trustline for an unfunded wallet', async () => {
    const s = setup((w) => { w.walletUstry = null; }, { missingTrustline: true });
    const p = await handle(s).getPosition({ owner: OWNER });
    expect(p.isEmpty).toBe(true);
    expect(p.needsTrustline).toBe(true);
    expect(p.assetBalance.raw).toBe(0n);
    expect(p.lp).toBeNull();
    expect(p.estimatedValue.raw).toBe(0n);
    expect(p.redeemable.raw).toBe(0n);
  });

  it('lets matured PT redeem alone once finalized, and values it at the final factor', async () => {
    const s = setup((w) => {
      w.now = USTRY_CONFIG.expiry + 10;
      w.state.finalized = true;
      w.holding = { receipt: 0n, pt: 50_000_000n, yt: 0n, factor: 0n, accrued: 0n };
    });
    const p = await handle(s).getPosition({ owner: OWNER });
    expect(p.redeemable.raw).toBe(faceToUstry(50_000_000n, FACTOR));
    expect(p.estimatedValue.raw).toBe(faceToUstry(50_000_000n, FACTOR));
  });

  it('reports nothing redeemable while a matured series cannot be finalized yet', async () => {
    const s = setup((w) => {
      w.now = USTRY_CONFIG.expiry + 10;
      w.holding = { receipt: 0n, pt: 50_000_000n, yt: 0n, factor: 0n, accrued: 0n };
    });
    expect((await handle(s).getPosition({ owner: OWNER })).redeemable.raw).toBe(0n);
  });

  it('defaults to the signer and fails clearly without one', async () => {
    const s = setup();
    expect((await handle(s).getPosition()).owner).toBe(OWNER);
    const anon = createUstrySeries(s.config, { ...s.ctx, signer: undefined }, s.internals);
    await expect(anon.getPosition()).rejects.toBeInstanceOf(SpieldSignerError);
  });
});

describe('USTRY series: quotes', () => {
  it('quotes a PT buy with an honest payout and an annualized fixed rate', async () => {
    const s = setup();
    const q = await handle(s).quoteBuyPt({ amount: '100' });
    const ptOut = (1_000_000_000n * 11_091_899n) / 10_000_000n;
    expect(q.amountIn.raw).toBe(1_000_000_000n);
    expect(q.ptOut.raw).toBe(ptOut);
    expect(q.ptOut.symbol).toBe('PT');
    // PT pays USD face: in USTRY at today's NAV that is face * factor, not face.
    expect(q.payoutAtMaturity.raw).toBe(faceToUstry(ptOut, FACTOR));
    expect(q.payoutAtMaturity.symbol).toBe('USTRY');
    const years = 365 * 86_400 / (10 * 86_400);
    expect(q.fixedApyPct).toBeCloseTo((Math.pow(Number(q.payoutAtMaturity.raw) / 1e9, years) - 1) * 100, 6);
    expect(q.fixedApyPct).toBeGreaterThan(2);
    expect(q.fixedApyPct).toBeLessThan(4);
  });

  it('quotes PT sales and YT trades in USTRY', async () => {
    const series = handle(setup());
    const sell = await series.quoteSellPt({ pt: '10' });
    expect(sell.amountIn).toMatchObject({ raw: 100_000_000n, symbol: 'PT' });
    expect(sell.amountOut).toMatchObject({ raw: 90_151_080n, symbol: 'USTRY' });
    const buy = await series.quoteBuyYt({ yt: '1' });
    expect(buy.amountIn).toMatchObject({ raw: 7_916n, symbol: 'USTRY' });
    expect(buy.amountOut).toMatchObject({ raw: 10_000_000n, symbol: 'YT' });
    const sellYt = await series.quoteSellYt({ yt: '1' });
    expect(sellYt.amountOut.raw).toBe(7_436n);
  });

  it('rejects before any network call on bad input, and refuses to quote when the pool cannot fill', async () => {
    const s = setup((w) => { w.quotes.quote_buy_pt = () => 0n; });
    const series = handle(s);
    await expect(series.quoteBuyPt({ amount: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(series.quoteSellPt({ pt: '-1' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(series.quoteBuyYt({ yt: 'abc' })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(s.chain.reads).toHaveLength(0);
    await expect(series.quoteBuyPt({ amount: '1' })).rejects.toThrow(SpieldValidationError);
  });

  it('refuses to quote after maturity and points at redeem', async () => {
    const s = setup((w) => { w.now = USTRY_CONFIG.expiry + 1; });
    await expect(handle(s).quoteBuyPt({ amount: '1' })).rejects.toThrow(/matured.*redeem\(\)/);
    expect(s.chain.reads).toHaveLength(0);
  });
});

describe('USTRY series: buyPt and sellPt', () => {
  it('floors the minimum at the simulated real entry point, not the stored-NAV quote', async () => {
    const s = setup((w) => { w.sims.swap_exact_asset_for_pt = 1_100_000_000n; });
    await handle(s).buyPt({ amount: '100' });
    expect(s.chain.sims[0]).toMatchObject({ contract: C.market, method: 'swap_exact_asset_for_pt', args: [OWNER, 1_000_000_000n, 0n, 0] });
    expect(lastWrite(s.chain)).toMatchObject({
      contract: C.market, method: 'swap_exact_asset_for_pt', args: [OWNER, 1_000_000_000n, 1_089_000_000n, 0],
    });
  });

  it('falls back to the quote when the simulation cannot run, and honours slippageBps', async () => {
    const s = setup();
    await handle(s).buyPt({ amount: '100', slippageBps: 50 });
    const quote = 1_109_189_900n;
    expect(lastWrite(s.chain).args[2]).toBe(quote - (quote * 50n) / 10_000n);
  });

  it('uses an explicit minimum as given, and sends no trustline step for a buy', async () => {
    const s = setup(undefined, { missingTrustline: true });
    const steps: string[] = [];
    const res = await handle(s).buyPt({ amount: '100', minPtOut: '105', onProgress: (n) => steps.push(n) });
    expect(lastWrite(s.chain).args[2]).toBe(1_050_000_000n);
    expect(steps).toEqual(['buy']);
    expect(res.steps).toHaveLength(1);
    expect(s.trustlineCalls.ensure).toBe(0);
  });

  it('validates slippage and amounts before touching the network, and checks the balance', async () => {
    const s = setup();
    const series = handle(s);
    await expect(series.buyPt({ amount: '1', slippageBps: 10_001 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(series.buyPt({ amount: '1', slippageBps: 1.5 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(series.buyPt({ amount: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(s.chain.reads).toHaveLength(0);
    s.chain.world.walletUstry = 5_000_000n;
    await expect(series.buyPt({ amount: '100' })).rejects.toThrow(/wallet, which holds 0\.5/);
    expect(s.chain.writes).toHaveLength(0);
  });

  it('refuses to trade PT after maturity', async () => {
    const s = setup((w) => { w.now = USTRY_CONFIG.expiry + 1; });
    await expect(handle(s).buyPt({ amount: '1' })).rejects.toThrow(/matured/);
    await expect(handle(s).sellPt({ pt: '1' })).rejects.toThrow(/matured/);
    expect(s.chain.writes).toHaveLength(0);
  });

  it('sells PT with a simulated floor and inserts the USTRY trustline first when it is missing', async () => {
    const s = setup((w) => {
      w.holding.pt = 2_000_000_000n;
      w.sims.swap_exact_pt_for_asset = 449_000_000n;
    }, { missingTrustline: true });
    const progress: [string, number, number][] = [];
    const res = await handle(s).sellPt({ pt: '100', onProgress: (n, i, t) => progress.push([n, i, t]) });
    expect(progress).toEqual([['trustline', 1, 2], ['sell', 2, 2]]);
    expect(res.steps).toHaveLength(2);
    expect(s.trustlineCalls.ensure).toBe(1);
    expect(lastWrite(s.chain)).toMatchObject({
      contract: C.market, method: 'swap_exact_pt_for_asset', args: [OWNER, 1_000_000_000n, 444_510_000n, 0],
    });
  });

  it('adds no trustline step when the wallet already has one', async () => {
    const s = setup((w) => { w.holding.pt = 2_000_000_000n; });
    const res = await handle(s).sellPt({ pt: '100' });
    expect(res.steps).toHaveLength(1);
    expect(s.trustlineCalls.ensure).toBe(0);
  });

  it('rejects selling more PT than the wallet holds', async () => {
    const s = setup((w) => { w.holding.pt = 5_000_000n; });
    await expect(handle(s).sellPt({ pt: '1' })).rejects.toThrow(/holds 0\.5 PT/);
    expect(s.chain.writes).toHaveLength(0);
  });
});

describe('USTRY series: buyYt and sellYt', () => {
  it('sizes the ceiling from a simulation of the real entry point', async () => {
    const s = setup((w) => { w.sims.buy_yt_exact_out = 900_000n; });
    await handle(s).buyYt({ yt: '100' });
    // The simulation runs with a generous ceiling (quote + 20%) to learn the true cost.
    expect(s.chain.sims[0]).toMatchObject({ method: 'buy_yt_exact_out', args: [OWNER, 1_000_000_000n, 949_921n, 0] });
    expect(lastWrite(s.chain)).toMatchObject({
      contract: C.market, method: 'buy_yt_exact_out', args: [OWNER, 1_000_000_000n, 909_001n, 0],
    });
  });

  it('clamps the ceiling to the wallet balance when the balance still covers the cost', async () => {
    const s = setup((w) => { w.sims.buy_yt_exact_out = 900_000n; w.walletUstry = 905_000n; });
    await handle(s).buyYt({ yt: '100' });
    expect(lastWrite(s.chain).args[2]).toBe(905_000n);
  });

  it('refuses when the wallet cannot cover even the expected cost', async () => {
    const s = setup((w) => { w.sims.buy_yt_exact_out = 900_000n; w.walletUstry = 800_000n; });
    await expect(handle(s).buyYt({ yt: '100' })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(s.chain.writes).toHaveLength(0);
  });

  it('stops before signing when the NAV is stale and explains it', async () => {
    const s = setup((w) => {
      w.status = { ...w.status, fresh: false, entry_open: false };
      w.market.yt_entry_open = false;
      w.state.obsAt = START - 2 * 86_400;
    });
    const err = await handle(s).buyYt({ yt: '100' }).catch((e) => e);
    expect(err).toBeInstanceOf(SpieldValidationError);
    expect(err.message).toMatch(/NAV is stale.*2 days old/);
    expect(s.chain.writes).toHaveLength(0);
    expect(s.chain.sims).toHaveLength(0);
  });

  it('honours an explicit maxAmountIn', async () => {
    const s = setup();
    await handle(s).buyYt({ yt: '100', maxAmountIn: '1' });
    expect(lastWrite(s.chain).args[2]).toBe(10_000_000n);
  });

  it('sells YT with a simulated floor, a trustline when needed, and no NAV requirement', async () => {
    const s = setup((w) => {
      w.status = { ...w.status, fresh: false, entry_open: false };
      w.holding.yt = 2_000_000_000n;
      w.sims.sell_yt_exact_in = 200_000n;
    }, { missingTrustline: true });
    const res = await handle(s).sellYt({ yt: '100' });
    expect(res.steps).toHaveLength(2);
    expect(lastWrite(s.chain)).toMatchObject({
      contract: C.market, method: 'sell_yt_exact_in', args: [OWNER, 1_000_000_000n, 198_000n, 0],
    });
    await expect(handle(s).sellYt({ yt: '1000' })).rejects.toThrow(/holds 200 YT/);
  });
});

describe('USTRY series: redeem', () => {
  it('combines matching PT and YT before maturity with an exact-factor floor', async () => {
    const s = setup((w) => { w.holding = { receipt: 0n, pt: 100_000_000n, yt: 60_000_000n, factor: 0n, accrued: 0n }; });
    await handle(s).redeem();
    expect(methods(s)).toEqual(['redeem']);
    const expected = faceToUstry(60_000_000n, FACTOR);
    expect(lastWrite(s.chain)).toMatchObject({
      contract: C.series, method: 'redeem', args: [OWNER, 60_000_000n, expected - expected / 100n],
    });
  });

  it('rejects redeeming more PT than there is YT to pair before maturity, and nothing to redeem', async () => {
    const s = setup((w) => { w.holding = { receipt: 0n, pt: 100_000_000n, yt: 60_000_000n, factor: 0n, accrued: 0n }; });
    await expect(handle(s).redeem({ pt: '7' })).rejects.toThrow(/only together with an equal amount of YT/);
    s.chain.world.holding.yt = 0n;
    await expect(handle(s).redeem()).rejects.toThrow(/Nothing to redeem before maturity/);
    expect(s.chain.writes).toHaveLength(0);
  });

  it('finalizes first, then redeems PT alone, reading the factor after finalization', async () => {
    const s = setup((w) => {
      w.now = USTRY_CONFIG.expiry + 100;
      w.status.finalizable = true;
      w.holding = { receipt: 0n, pt: 80_000_000n, yt: 0n, factor: 0n, accrued: 0n };
      // Finalizing folds a late NAV sample and lowers the factor.
      w.onWrite = (method, _a, world) => {
        if (method === 'finalize') { world.state.finalized = true; world.state.factor = (FACTOR * 99n) / 100n; }
      };
    });
    const progress: string[] = [];
    const res = await handle(s).redeem({ onProgress: (n) => progress.push(n) });
    expect(methods(s)).toEqual(['finalize', 'redeem']);
    expect(progress).toEqual(['finalize', 'redeem']);
    expect(res.steps).toHaveLength(2);
    expect(s.chain.writes[0]).toMatchObject({ contract: C.series, method: 'finalize', args: [] });
    const finalFactor = (FACTOR * 99n) / 100n;
    const expected = faceToUstry(80_000_000n, finalFactor);
    expect(s.chain.writes[1].args).toEqual([OWNER, 80_000_000n, expected - expected / 100n]);
  });

  it('withdraws unsplit receipts after maturity even before the series can be finalized', async () => {
    const s = setup((w) => {
      w.now = USTRY_CONFIG.expiry + 100;
      w.status.finalizable = false;
      w.holding = { receipt: 20_000_000n, pt: 0n, yt: 0n, factor: 0n, accrued: 0n };
    });
    await handle(s).redeem();
    expect(methods(s)).toEqual(['withdraw_receipts']);
  });

  describe('sync before finalize', () => {
    const grace = (w: World, synced: boolean) => {
      w.now = USTRY_CONFIG.expiry + Number(w.cfg.grace) + 60; // past the grace period: finalize reads no feed
      w.status.finalizable = true;
      w.status.synced = synced;
      // Behind: folding the feed would lower the factor (yield the stored state has not seen).
      if (!synced) w.statusFactor = FACTOR - FACTOR / 1000n;
      w.holding = { receipt: 0n, pt: 80_000_000n, yt: 0n, factor: 0n, accrued: 0n };
      w.onWrite = (method, _a, world) => { if (method === 'finalize') world.state.finalized = true; };
    };

    it('syncs, finalizes, then redeems when the series is behind its feed', async () => {
      const s = setup((w) => grace(w, false));
      const progress: string[] = [];
      const res = await handle(s).redeem({ onProgress: (n, i, t) => progress.push(`${n} ${i}/${t}`) });
      expect(methods(s)).toEqual(['sync', 'finalize', 'redeem']);
      expect(progress).toEqual(['sync 1/3', 'finalize 2/3', 'redeem 3/3']);
      expect(res.steps).toHaveLength(3);
      expect(s.chain.writes[0]).toMatchObject({ contract: C.series, method: 'sync', args: [] });
    });

    it('does not sync before the grace period ends, where finalize folds the feed itself', async () => {
      const s = setup((w) => {
        grace(w, false);
        w.now = USTRY_CONFIG.expiry + Number(w.cfg.grace) - 2 * 3_600; // post-expiry sample path
      });
      await handle(s).redeem();
      expect(methods(s)).toEqual(['finalize', 'redeem']);
    });

    it('syncs from an hour before the grace boundary, so a transaction landing after it is safe', async () => {
      const s = setup((w) => {
        grace(w, false);
        w.now = USTRY_CONFIG.expiry + Number(w.cfg.grace) - 1_800;
      });
      await handle(s).redeem();
      expect(methods(s)).toEqual(['sync', 'finalize', 'redeem']);
    });

    it('does not sync when the series is behind but folding would not move the factor', async () => {
      const s = setup((w) => { grace(w, false); w.statusFactor = undefined; });
      await handle(s).redeem();
      expect(methods(s)).toEqual(['finalize', 'redeem']);
    });

    it('does not sync a series that is already up to date', async () => {
      const s = setup((w) => grace(w, true));
      await handle(s).redeem();
      expect(methods(s)).toEqual(['finalize', 'redeem']);
    });

    it('does not sync once finalized, even if the status reports unsynced', async () => {
      const s = setup((w) => { grace(w, false); w.state.finalized = true; });
      await handle(s).redeem();
      expect(methods(s)).toEqual(['redeem']);
    });

    it('does not sync for a receipts-only withdrawal', async () => {
      const s = setup((w) => { grace(w, false); w.holding = { receipt: 20_000_000n, pt: 0n, yt: 0n, factor: 0n, accrued: 0n }; });
      await handle(s).redeem();
      expect(methods(s)).toEqual(['withdraw_receipts']);
    });

    it('lists the sync step and three signatures in preview(redeem), and nothing is skipped when synced', async () => {
      const behind = setup((w) => grace(w, false));
      expect(await handle(behind).preview('redeem', undefined, { owner: OWNER })).toMatchObject({
        ok: true, steps: ['sync', 'finalize', 'redeem'], signatures: 3,
      });
      const current = setup((w) => grace(w, true));
      expect(await handle(current).preview('redeem', undefined, { owner: OWNER })).toMatchObject({
        ok: true, steps: ['finalize', 'redeem'], signatures: 2,
      });
    });

    it('puts the trustline first when it is missing', async () => {
      const s = setup((w) => grace(w, false), { missingTrustline: true });
      const progress: string[] = [];
      await handle(s).redeem({ onProgress: (n) => progress.push(n) });
      expect(progress).toEqual(['trustline', 'sync', 'finalize', 'redeem']);
    });
  });

  it('words the not-yet-finalizable refusal without claiming it finalizes by itself', async () => {
    const s = setup((w) => {
      w.now = USTRY_CONFIG.expiry + 100;
      w.holding = { receipt: 0n, pt: 80_000_000n, yt: 0n, factor: 0n, accrued: 0n };
    });
    const err: Error = await handle(s).redeem().then(() => new Error('did not throw'), (e: Error) => e);
    expect(err.message).toMatch(/anyone can finalize it/);
    expect(err.message).not.toMatch(/by itself/);
  });

  it('skips finalize when the series is already finalized', async () => {
    const s = setup((w) => {
      w.now = USTRY_CONFIG.expiry + 100;
      w.state.finalized = true;
      w.holding = { receipt: 0n, pt: 80_000_000n, yt: 0n, factor: 0n, accrued: 0n };
    });
    await handle(s).redeem({ pt: '3' });
    expect(methods(s)).toEqual(['redeem']);
    expect(lastWrite(s.chain).args[1]).toBe(30_000_000n);
  });

  it('refuses with the grace-period date when the series cannot be finalized yet', async () => {
    const s = setup((w) => {
      w.now = USTRY_CONFIG.expiry + 100;
      w.holding = { receipt: 0n, pt: 80_000_000n, yt: 0n, factor: 0n, accrued: 0n };
    });
    await expect(handle(s).redeem()).rejects.toThrow(/cannot be finalized yet.*2026-12-01/);
    expect(s.chain.writes).toHaveLength(0);
  });

  it('withdraws unsplit receipts with a default redeem, after the PT step', async () => {
    const s = setup((w) => { w.holding = { receipt: 20_000_000n, pt: 10_000_000n, yt: 10_000_000n, factor: 0n, accrued: 0n }; });
    await handle(s).redeem();
    expect(methods(s)).toEqual(['redeem', 'withdraw_receipts']);
    expect(lastWrite(s.chain).args).toEqual([OWNER, 20_000_000n]);
    // An explicit PT amount leaves receipts alone.
    const t = setup((w) => { w.holding = { receipt: 20_000_000n, pt: 10_000_000n, yt: 10_000_000n, factor: 0n, accrued: 0n }; });
    await handle(t).redeem({ pt: '1' });
    expect(methods(t)).toEqual(['redeem']);
  });

  it('can withdraw receipts alone, and puts the trustline first', async () => {
    const s = setup((w) => { w.holding = { receipt: 20_000_000n, pt: 0n, yt: 0n, factor: 0n, accrued: 0n }; }, { missingTrustline: true });
    const res = await handle(s).redeem();
    expect(methods(s)).toEqual(['withdraw_receipts']);
    expect(res.steps).toHaveLength(2); // trustline + withdraw
    expect(s.trustlineCalls.ensure).toBe(1);
  });
});

describe('USTRY series: claimYield and trustlines', () => {
  it('claims the credited yield', async () => {
    const s = setup((w) => { w.holding = { receipt: 0n, pt: 0n, yt: 10_000_000n, factor: FACTOR, accrued: 4_000n }; });
    await handle(s).claimYield();
    expect(methods(s)).toEqual(['claim_yield']);
    expect(lastWrite(s.chain)).toMatchObject({ contract: C.series, args: [OWNER] });
  });

  it('says so when there is no yield yet', async () => {
    const s = setup((w) => { w.holding.yt = 10_000_000n; w.holding.factor = FACTOR; });
    await expect(handle(s).claimYield()).rejects.toThrow(/no yield to claim/);
    expect(s.chain.writes).toHaveLength(0);
  });

  it('folds published-but-unfolded NAV first when the holder has YT', async () => {
    const s = setup((w) => {
      w.status.synced = false; w.holding.yt = 10_000_000n; w.holding.factor = FACTOR;
      w.statusFactor = FACTOR - FACTOR / 1000n;
      // The sync folds a higher NAV: the series factor drops below the holder's, so yield accrues.
      w.onWrite = (method, _args, world) => { if (method === 'sync') world.state.factor = FACTOR - FACTOR / 1000n; };
    });
    await handle(s).claimYield();
    expect(methods(s)).toEqual(['sync', 'claim_yield']);
  });

  it('asks for no sync signature when the series is behind but folding would not move the factor', async () => {
    // `synced` is false when only the last observation moved: no payout changes, so nothing to sign.
    const s = setup((w) => { w.status.synced = false; w.holding.yt = 10_000_000n; w.holding.factor = FACTOR; });
    await expect(handle(s).claimYield()).rejects.toMatchObject({ reason: 'nothing_to_claim' });
    expect(methods(s)).toEqual([]);
  });

  it('ensureTrustlines resolves the issuer and reports a no-op as null', async () => {
    const s = setup();
    const res = await handle(s).ensureTrustlines();
    expect(res?.hash).toBe('f'.repeat(64));
  });

  it('reads the issuer from the asset contract when the series config leaves it blank', async () => {
    const config = { ...USTRY_CONFIG, assetTrustline: { code: 'USTRY', issuer: '' } };
    const s = setup(undefined, { config });
    const seen: unknown[] = [];
    s.internals.trustlines!.missing = async (_n, _o, assets) => { seen.push(...assets); return []; };
    await handle(s).getPosition({ owner: OWNER });
    expect(seen[0]).toEqual({ code: 'USTRY', issuer: 'GC3CW7EDYRTWQ635VDIGY6S4ZUF5L6TQ7AA4MWS7LEQDBLUSZXV7UPS4' });
  });
});
