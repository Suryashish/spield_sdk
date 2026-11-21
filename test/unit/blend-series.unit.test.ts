import { describe, expect, it } from 'vitest';
import { SpieldSignerError, SpieldValidationError } from '../../src/errors';
import { toBaseUnits } from '../../src/amount';
import { HASH, NOW, OWNER, healthy, makeSeries, type Scenario } from '../helpers/fake-blend';
import { blend3 } from '../helpers/series';

const usdc = (n: number | string) => toBaseUnits(String(n));
const OTHER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const AFTER_EXPIRY = blend3.expiry + 10;
const RATE = 1_050_000_000_000n;

const without = (keys: string[], over: Scenario = {}): Scenario => {
  const s = { ...healthy(), ...over };
  for (const k of keys) delete s[k];
  return s;
};

describe('summary', () => {
  it('spreads the static summary and recomputes status and days with the clock', () => {
    const h = makeSeries({ now: blend3.expiry - 3 * 86_400 + 1 });
    expect(h.series.id).toBe('testnet-blend-3');
    expect(h.series.source).toBe('blend');
    expect(h.series.asset).toBe('USDC');
    expect(h.series.summary().status).toBe('live');
    expect(h.series.summary().daysToMaturity).toBe(3);
    h.state.now = blend3.expiry;
    expect(h.series.summary()).toMatchObject({ status: 'matured', daysToMaturity: 0 });
  });
});

describe('getInfo', () => {
  it('reports a healthy live series with every action open', async () => {
    const info = await makeSeries().series.getInfo();
    expect(info.impliedApyPct).toBeCloseTo(5, 9);
    expect(info.ptPrice).toBeCloseTo(0.99, 9);
    // 1000 PT at 0.99 plus 997.5 USDC of SR.
    expect(info.liquidity.formatted).toBe('1987.5');
    expect(info.tvl.formatted).toBe('2000');
    expect(info.depositCap?.formatted).toBe('5000');
    expect(info.depositHeadroom?.formatted).toBe('3000');
    expect(info.fixedRateVaultPct).toBe(3);
    expect(info.paused).toBe(false);
    expect(info.actions).toEqual({
      buyPt: true, sellPt: true, buyYt: true, sellYt: true, redeem: true, claimYield: true, fixedRateDeposit: true,
    });
    expect(info.warnings).toEqual([]);
  });

  it('degrades a near-empty market to null rates, closed trades and a warning (blend-3 today)', async () => {
    const info = await makeSeries({
      scenario: { ...healthy(), 'market.reserves': [1033n, 970n], 'market.asset_reserve': 1034n, 'market.pt_price': 997_719_634_876n },
    }).series.getInfo();
    expect(info.impliedApyPct).toBeNull();
    expect(info.ptPrice).toBeNull();
    expect(info.liquidity.raw).toBeLessThan(10_000n);
    expect(info.actions).toMatchObject({ buyPt: false, sellPt: false, buyYt: false, sellYt: false, redeem: true });
    expect(info.warnings.join(' ')).toMatch(/almost no liquidity/);
  });

  it('reads an older binary that lacks rate_snapshot, loss_factor and total_principal', async () => {
    const scenario = without(['sr.rate_snapshot', 'sr.realizable_rate', 'sr.total_principal', 'vault.loss_factor', 'yieldEngine.py_index_current']);
    const info = await makeSeries({ scenario }).series.getInfo();
    expect(info.actions.fixedRateDeposit).toBe(true);
    expect(info.impliedApyPct).not.toBeNull();
    expect(info.warnings).toEqual([]);
  });

  it('clamps a negative headroom to zero and closes deposits when TVL exceeds the cap (blend-2 today)', async () => {
    const scenario = without(['sr.rate_snapshot', 'sr.realizable_rate', 'vault.loss_factor'], {
      'sr.total_assets': e7(3446),
      'sr.deposit_cap': e7(100),
      'sr.deposit_headroom': -e7(3346),
    });
    const info = await makeSeries({ scenario }).series.getInfo();
    expect(info.tvl.formatted).toBe('3446');
    expect(info.depositCap?.formatted).toBe('100');
    expect(info.depositHeadroom?.raw).toBe(0n);
    expect(info.actions).toMatchObject({ buyPt: false, buyYt: false, fixedRateDeposit: false, sellPt: true, sellYt: true });
    expect(info.warnings.join(' ')).toMatch(/deposit cap is reached/);
  });

  it('treats an uncapped SR (cap 0) as no cap', async () => {
    const info = await makeSeries({
      scenario: { ...healthy(), 'sr.deposit_cap': 0n, 'sr.deposit_headroom': (1n << 127n) - 1n },
    }).series.getInfo();
    expect(info.depositCap).toBeNull();
    expect(info.depositHeadroom).toBeNull();
    expect(info.actions.buyPt).toBe(true);
  });

  it('closes fixed-rate deposits and warns when the vault has recognized a loss', async () => {
    const info = await makeSeries({ scenario: { ...healthy(), 'vault.loss_factor': 950_000_000_000n } }).series.getInfo();
    expect(info.actions.fixedRateDeposit).toBe(false);
    expect(info.actions.buyPt).toBe(true);
    expect(info.warnings.join(' ')).toMatch(/recognized a venue loss/);
  });

  it('closes fixed-rate deposits while the venue sits below the high-water rate beyond SR dust', async () => {
    const info = await makeSeries({
      scenario: { ...healthy(), 'sr.rate_snapshot': [1_050_000_000_000n, 1_000_000_000_000n] },
    }).series.getInfo();
    expect(info.actions.fixedRateDeposit).toBe(false);
    expect(info.warnings.join(' ')).toMatch(/below its high-water rate/);
    // A gap inside SR's 1000-unit dust band is not a loss.
    const dust = await makeSeries({
      scenario: { ...healthy(), 'sr.rate_snapshot': [1_050_000_000_000n, 1_050_000_000_000n - 999n] },
    }).series.getInfo();
    expect(dust.actions.fixedRateDeposit).toBe(true);
  });

  it('falls back to realizable_rate versus exchange_rate where rate_snapshot is missing', async () => {
    const scenario = without(['sr.rate_snapshot'], { 'sr.realizable_rate': 1_000_000_000_000n });
    const info = await makeSeries({ scenario }).series.getInfo();
    expect(info.actions.fixedRateDeposit).toBe(false);
    expect(info.warnings.join(' ')).toMatch(/high-water/);
  });

  it('closes trading after maturity and says so', async () => {
    const info = await makeSeries({ now: AFTER_EXPIRY }).series.getInfo();
    expect(info.status).toBe('matured');
    expect(info.impliedApyPct).toBeNull();
    expect(info.ptPrice).toBeNull();
    expect(info.actions).toEqual({
      buyPt: false, sellPt: false, buyYt: false, sellYt: false, redeem: true, claimYield: true, fixedRateDeposit: false,
    });
    expect(info.warnings.join(' ')).toMatch(/matured on 2026-12-17/);
  });

  it('survives a failed read: reports what it has, closes what it cannot verify, and says what failed', async () => {
    const scenario = { ...healthy(), 'market.reserves': new Error('market.reserves failed: boom'), 'market.pt_price': new Error('boom') };
    const info = await makeSeries({ scenario }).series.getInfo();
    expect(info.tvl.formatted).toBe('2000');
    expect(info.liquidity.raw).toBe(0n);
    expect(info.impliedApyPct).toBeNull();
    expect(info.actions.buyPt).toBe(false);
    expect(info.warnings.join(' ')).toMatch(/Could not read the market reserves/);
  });

  it('reports paused when any component is paused', async () => {
    const info = await makeSeries({ scenario: { ...healthy(), 'router.is_paused': true } }).series.getInfo();
    expect(info.paused).toBe(true);
    expect(info.actions.buyPt).toBe(false);
    expect(info.warnings.join(' ')).toMatch(/paused/);
  });

  it('flags a vault with no spare coupon capacity', async () => {
    const stats = { ...(healthy()['vault.stats'] as object), coupon_capacity: 0n };
    const info = await makeSeries({ scenario: { ...healthy(), 'vault.stats': stats } }).series.getInfo();
    expect(info.actions.fixedRateDeposit).toBe(false);
    expect(info.warnings.join(' ')).toMatch(/no spare capacity/);
  });
});

const e7 = (n: number) => BigInt(n) * 10_000_000n;

const positionScenario = (over: Scenario = {}): Scenario => ({
  ...healthy(),
  'usdc.balance': usdc(500),
  'pt.balance': usdc(100),
  'yieldEngine.balance': usdc(60),
  'router.quote_claim_yield': usdc('0.25'),
  'market.lp_position': [usdc(10), usdc(5), usdc('4.2')],
  'vault.get_receipt': (a: unknown[]) => {
    const id = Number(a[0]);
    if (id === 0) return { owner: OWNER, principal: usdc(100), payout: usdc(103), rate_bps: 300, maturity: BigInt(blend3.expiry), open: true, collected: 0n };
    if (id === 1) return { owner: OTHER, principal: usdc(9), payout: usdc(9), rate_bps: 300, maturity: BigInt(blend3.expiry), open: true, collected: 0n };
    if (id === 2) return { owner: OWNER, principal: usdc(1), payout: usdc(1), rate_bps: 300, maturity: BigInt(blend3.expiry), open: false, collected: 0n };
    throw new Error('get_receipt failed: HostError: Error(Contract, #60)');
  },
  'vault.redeem_remaining': (a: unknown[]) => (Number(a[0]) === 0 ? usdc(103) : 0n),
  ...over,
});

describe('getPosition', () => {
  it('defaults the owner to the signer and fails without either', async () => {
    const h = makeSeries();
    expect((await h.series.getPosition()).owner).toBe(OWNER);
    await expect(makeSeries({ signer: null }).series.getPosition()).rejects.toBeInstanceOf(SpieldSignerError);
  });

  it('values a live position in USDC', async () => {
    const p = await makeSeries({ scenario: positionScenario() }).series.getPosition({ owner: OWNER });
    expect(p.assetBalance.formatted).toBe('500');
    expect(p.pt.formatted).toBe('100');
    expect(p.yt.formatted).toBe('60');
    expect(p.claimableYield.formatted).toBe('0.25');
    // Before maturity only matched PT + YT redeem: min(100, 60) at the 1.05 index.
    expect(p.redeemable.formatted).toBe('63');
    expect(p.lp?.shares.formatted).toBe('10');
    // 5 PT at 0.99 + 4.2 SR at 1.05.
    expect(p.lp?.value.formatted).toBe('9.36');
    expect(p.fixedRateReceipts).toHaveLength(1);
    expect(p.fixedRateReceipts[0]).toMatchObject({ receiptId: 0, open: true, redeemable: false });
    expect(p.fixedRateReceipts[0].remaining.formatted).toBe('103');
    // 100 PT at 0.99, the YT sale quote, claimable, LP, and the receipt's remaining payout.
    expect(p.estimatedValue.formatted).toBe('211.6255');
    expect(p.needsTrustline).toBe(false);
    expect(p.isEmpty).toBe(false);
  });

  it('after maturity redeems all PT at face, drops YT value, and marks receipts redeemable', async () => {
    const p = await makeSeries({ scenario: positionScenario(), now: AFTER_EXPIRY }).series.getPosition({ owner: OWNER });
    expect(p.redeemable.formatted).toBe('105');
    expect(p.fixedRateReceipts[0].redeemable).toBe(true);
    // 105 (PT) + 0 (YT) + 0.25 + LP (5 PT at par + 4.41) + 103.
    expect(p.estimatedValue.formatted).toBe('217.66');
  });

  it('reports an empty wallet, including a USDC SAC with no trustline (error #13)', async () => {
    const scenario = {
      ...healthy(),
      'usdc.balance': new Error('balance failed: HostError: Error(Contract, #13)'),
      'pt.balance': new Error('balance failed: HostError: Error(Contract, #13)'),
      'vault.get_receipt': new Error('get_receipt failed: HostError: Error(Contract, #60)'),
    };
    const p = await makeSeries({ scenario, needsTrustline: true }).series.getPosition({ owner: OWNER });
    expect(p.isEmpty).toBe(true);
    expect(p.assetBalance.raw).toBe(0n);
    expect(p.pt.raw).toBe(0n);
    expect(p.estimatedValue.raw).toBe(0n);
    expect(p.needsTrustline).toBe(true);
  });

  it('does not hide an RPC failure behind an empty wallet', async () => {
    const scenario = { ...healthy(), 'pt.balance': new Error('balance failed: connection reset') };
    await expect(makeSeries({ scenario }).series.getPosition({ owner: OWNER })).rejects.toThrow(/connection reset/);
  });

  it('computes claimable yield from the engine when the router quote fails', async () => {
    const scenario = {
      ...healthy(),
      'router.quote_claim_yield': new Error('nope'),
      'yieldEngine.claimable_interest': usdc(1),
    };
    const p = await makeSeries({ scenario }).series.getPosition({ owner: OWNER });
    // 1 SR gross, 5% fee, at the 1.05 rate.
    expect(p.claimableYield.formatted).toBe('0.9975');
    expect(p.isEmpty).toBe(false);
  });

  it('values YT at zero when the sale quote is unavailable rather than failing', async () => {
    const scenario = positionScenario({ 'router.quote_sell_yt_for_usdc': new Error('no quote') });
    const p = await makeSeries({ scenario }).series.getPosition({ owner: OWNER });
    expect(p.estimatedValue.formatted).toBe('211.61');
  });

  it('shows only open receipts owned by the wallet', async () => {
    const p = await makeSeries({ scenario: positionScenario() }).series.getPosition({ owner: OTHER });
    expect(p.fixedRateReceipts.map((r) => r.receiptId)).toEqual([1]);
  });
});

describe('ensureTrustlines', () => {
  it('adds the PT trustline for the signer, or reports null when present', async () => {
    const h = makeSeries();
    const result = await h.series.ensureTrustlines();
    expect(h.ensure).toHaveBeenCalledWith(OWNER, [blend3.ptAsset], expect.anything());
    expect(result?.hash).toBe(HASH('f'));
    await expect(makeSeries({ signer: null }).series.ensureTrustlines()).rejects.toBeInstanceOf(SpieldSignerError);
  });
});

describe('quotes', () => {
  it('quoteBuyPt prices PT with Pendle-style compounding to maturity', async () => {
    const h = makeSeries();
    const q = await h.series.quoteBuyPt({ amount: '100' });
    expect(q.amountIn.formatted).toBe('100');
    expect(q.ptOut.formatted).toBe('101');
    expect(q.payoutAtMaturity.formatted).toBe('101');
    const years = (blend3.expiry - NOW) / (365 * 86_400);
    expect(q.fixedApyPct).toBeCloseTo((Math.pow(1.01, 1 / years) - 1) * 100, 8);
    expect(h.soroban.reads.at(-1)).toMatchObject({ role: 'router', method: 'quote_buy_pt_with_usdc' });
  });

  it('turns an empty quote into a clear validation error', async () => {
    const h = makeSeries({ scenario: { ...healthy(), 'router.quote_buy_pt_with_usdc': 0n } });
    await expect(h.series.quoteBuyPt({ amount: '1' })).rejects.toThrow(/no liquidity/);
    await expect(h.series.quoteBuyPt({ amount: '1' })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('rejects trading quotes after maturity, naming redeem()', async () => {
    const h = makeSeries({ now: AFTER_EXPIRY });
    await expect(h.series.quoteBuyPt({ amount: '1' })).rejects.toThrow(/redeem\(\)/);
    await expect(h.series.quoteSellPt({ pt: '1' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.quoteBuyYt({ yt: '1' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.quoteSellYt({ yt: '1' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.fixedRate.quote({ amount: '1' })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('validates amounts before touching the network', async () => {
    const h = makeSeries();
    await expect(h.series.quoteBuyPt({ amount: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.quoteSellPt({ pt: 'abc' })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(h.soroban.reads).toHaveLength(0);
  });

  it('quotes PT sales, YT all-in cost and YT sales in USDC', async () => {
    const h = makeSeries();
    expect((await h.series.quoteSellPt({ pt: '10' })).amountOut.formatted).toBe('9.8');
    const buyYt = await h.series.quoteBuyYt({ yt: '1' });
    expect(buyYt.amountIn.formatted).toBe('0.021');
    expect(buyYt.amountOut.formatted).toBe('1');
    expect((await h.series.quoteSellYt({ yt: '1' })).amountOut.formatted).toBe('0.0155');
  });

  it('quotes the fixed-rate vault', async () => {
    const q = await makeSeries().series.fixedRate.quote({ amount: '10' });
    expect(q).toMatchObject({ ratePct: 3 });
    expect(q.payout.formatted).toBe('10.1');
  });
});

describe('buyPt', () => {
  it('buys with a 1% default floor, no trustline step when one exists', async () => {
    const h = makeSeries();
    const result = await h.series.buyPt({ amount: '10' });
    expect(h.ensure).not.toHaveBeenCalled();
    expect(h.soroban.writes).toHaveLength(1);
    const call = h.soroban.writes[0];
    expect(call).toMatchObject({ role: 'router', method: 'buy_pt_with_usdc' });
    // 10 USDC quotes 10.1 PT; the floor is quote - 1%.
    expect(call.args).toEqual([OWNER, usdc(10), usdc('10.1') - usdc('10.1') / 100n, 0]);
    expect(result.steps).toHaveLength(1);
    expect(result.hash).toBe(result.steps[0].hash);
  });

  it('refuses before any signature, trustline included, when the wallet lacks this USDC', async () => {
    // The wallet seen on Testnet: no trustline to this issuer's USDC (Circle's USDC does not count).
    const noUsdc = { ...healthy(), 'usdc.balance': new Error('balance failed: HostError: Error(Contract, #13)') };
    const h = makeSeries({ scenario: noUsdc, needsTrustline: true });
    const steps: string[] = [];
    await expect(h.series.buyPt({ amount: '0.1', onProgress: (s) => steps.push(s) })).rejects.toThrow(
      /needs 0\.1 USDC and the wallet holds 0\. This series uses USDC issued by GATALTGT/,
    );
    await expect(h.series.buyYt({ yt: '1' })).rejects.toThrow(/Cannot buy YT/);
    await expect(h.series.fixedRate.deposit({ amount: '0.1' })).rejects.toThrow(/Cannot open a fixed-rate receipt/);
    expect(h.ensure).not.toHaveBeenCalled();
    expect(h.soroban.writes).toHaveLength(0);
    expect(steps).toEqual([]);
  });

  it('honours slippageBps and an explicit minPtOut', async () => {
    const h = makeSeries();
    await h.series.buyPt({ amount: '10', slippageBps: 50 });
    expect(h.soroban.writes[0].args[2]).toBe(usdc('10.1') - (usdc('10.1') * 50n) / 10_000n);
    await h.series.buyPt({ amount: '10', slippageBps: 0 });
    expect(h.soroban.writes[1].args[2]).toBe(usdc('10.1'));
    await h.series.buyPt({ amount: '10', minPtOut: '10.05' });
    expect(h.soroban.writes[2].args[2]).toBe(usdc('10.05'));
  });

  it('bases the floor on the executable simulation when one is available', async () => {
    const h = makeSeries();
    h.soroban.simulations['router.buy_pt_with_usdc'] = usdc('10.08');
    await h.series.buyPt({ amount: '10' });
    expect(h.soroban.writes[0].args[2]).toBe(usdc('10.08') - usdc('10.08') / 100n);
  });

  it('adds the PT trustline first, reports progress, and returns both steps', async () => {
    const h = makeSeries({ needsTrustline: true });
    const progress: [string, number, number][] = [];
    const result = await h.series.buyPt({ amount: '10', onProgress: (s, i, n) => progress.push([s, i, n]) });
    expect(h.soroban.log).toEqual(['trustline', 'router.buy_pt_with_usdc']);
    expect(progress).toEqual([['trustline', 1, 2], ['buy', 2, 2]]);
    expect(result.steps.map((s) => s.hash)).toEqual([HASH('f'), result.hash]);
  });

  it('validates before any network call and before needing a signer to be reachable', async () => {
    const h = makeSeries();
    await expect(h.series.buyPt({ amount: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.buyPt({ amount: '1', slippageBps: 10_001 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.buyPt({ amount: '1', slippageBps: -1 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.buyPt({ amount: '1', slippageBps: 1.5 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.buyPt({ amount: '1', minPtOut: '-1' })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(h.soroban.reads).toHaveLength(0);
    expect(h.missing).not.toHaveBeenCalled();
  });

  it('requires a signer, and accepts one per call', async () => {
    await expect(makeSeries({ signer: null }).series.buyPt({ amount: '1' })).rejects.toBeInstanceOf(SpieldSignerError);
    const h = makeSeries({ signer: null });
    await expect(h.series.buyPt({ amount: '1', signer: { getAddress: async () => OTHER, signTransaction: async (x) => ({ signedTxXdr: x }) } }))
      .resolves.toBeTruthy();
    expect(h.soroban.writes[0].args[0]).toBe(OTHER);
  });

  it('refuses after maturity and when the deposit cap leaves no room, without signing', async () => {
    await expect(makeSeries({ now: AFTER_EXPIRY }).series.buyPt({ amount: '1' })).rejects.toThrow(/matured/);
    const h = makeSeries({ scenario: { ...healthy(), 'sr.deposit_headroom': 0n } });
    await expect(h.series.buyPt({ amount: '1' })).rejects.toThrow(/deposit cap is reached/);
    const small = makeSeries({ scenario: { ...healthy(), 'sr.deposit_headroom': usdc(5) } });
    await expect(small.series.buyPt({ amount: '10' })).rejects.toThrow(/room for 5 USDC/);
    expect(h.soroban.writes).toHaveLength(0);
    expect(small.soroban.writes).toHaveLength(0);
  });

  it('refuses a purchase the market quotes at zero', async () => {
    const h = makeSeries({ scenario: { ...healthy(), 'router.quote_buy_pt_with_usdc': 0n } });
    await expect(h.series.buyPt({ amount: '1' })).rejects.toThrow(/cannot fill that PT purchase/);
    expect(h.soroban.writes).toHaveLength(0);
    expect(h.ensure).not.toHaveBeenCalled(); // refused before the trustline step, not after it
  });
});

describe('sellPt', () => {
  it('sells with a quote-derived floor and honours slippage and minAmountOut', async () => {
    const h = makeSeries({ scenario: { ...healthy(), 'pt.balance': usdc(100) } });
    await h.series.sellPt({ pt: '10' });
    expect(h.soroban.writes[0]).toMatchObject({ role: 'router', method: 'sell_pt_for_usdc' });
    expect(h.soroban.writes[0].args).toEqual([OWNER, usdc(10), usdc('9.8') - usdc('9.8') / 100n, 0]);
    await h.series.sellPt({ pt: '10', slippageBps: 300 });
    expect(h.soroban.writes[1].args[2]).toBe(usdc('9.8') - (usdc('9.8') * 300n) / 10_000n);
    await h.series.sellPt({ pt: '10', minAmountOut: '9.5' });
    expect(h.soroban.writes[2].args[2]).toBe(usdc('9.5'));
    expect(h.ensure).not.toHaveBeenCalled();
  });

  it('refuses to sell more PT or YT than the wallet holds, before anything is signed', async () => {
    const h = makeSeries();
    const steps: string[] = [];
    await expect(h.series.sellPt({ pt: '1', onProgress: (s) => steps.push(s) })).rejects.toThrow('The wallet holds 0 PT, less than the 1 PT to sell.');
    await expect(h.series.sellYt({ yt: '1', onProgress: (s) => steps.push(s) })).rejects.toThrow('The wallet holds 0 YT, less than the 1 YT to sell.');
    expect(steps).toEqual([]);
    expect(h.soroban.writes).toHaveLength(0);
  });

  it('validates and refuses after maturity', async () => {
    const h = makeSeries();
    await expect(h.series.sellPt({ pt: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.sellPt({ pt: '1', slippageBps: 20_000 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(makeSeries({ now: AFTER_EXPIRY }).series.sellPt({ pt: '1' })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(h.soroban.reads).toHaveLength(0);
  });
});

/** A series whose SR balance follows the wrap and the sale, as the chain would. */
const stateful = (over: Scenario = {}) => {
  const bal = { sr: 0n };
  const h = makeSeries({ scenario: { ...healthy(), 'sr.balance': () => bal.sr, 'yieldEngine.balance': usdc(100), ...over } });
  h.soroban.onWrite['sr.deposit'] = (a) => {
    bal.sr += ((a[2] as bigint) * 10n ** 12n) / RATE;
  };
  h.soroban.onWrite['market.sell_yt_exact_in'] = () => {
    bal.sr += 149_000n;
  };
  return { ...h, bal };
};

describe('buyYt', () => {
  it('wraps the missing USDC, then buys the YT with a slippage-sized SR budget', async () => {
    const h = stateful();
    const progress: [string, number, number][] = [];
    const result = await h.series.buyYt({ yt: '1', onProgress: (s, i, n) => progress.push([s, i, n]) });
    expect(h.soroban.log).toEqual(['sr.deposit', 'market.buy_yt_exact_out']);
    expect(progress).toEqual([['wrap', 1, 2], ['buy', 2, 2]]);
    const budget = 200_000n + 2_000n + 1n;
    const wrap = (budget * RATE + 10n ** 12n - 1n) / 10n ** 12n + 1n;
    expect(h.soroban.writes[0].args).toEqual([OWNER, OWNER, wrap, 0n]);
    expect(h.soroban.writes[1].args).toEqual([OWNER, usdc(1), budget, 0]);
    expect(result.steps).toHaveLength(2);
  });

  it('applies slippageBps to the SR budget (the old code used a fixed 3% pad)', async () => {
    const h = stateful();
    await h.series.buyYt({ yt: '1', slippageBps: 500 });
    expect(h.soroban.writes[1].args[2]).toBe(200_000n + 10_000n + 1n);
    const tight = stateful();
    await tight.series.buyYt({ yt: '1', slippageBps: 0 });
    expect(tight.soroban.writes[1].args[2]).toBe(200_001n);
  });

  it('skips the wrap when the wallet already holds enough SR', async () => {
    const h = stateful();
    h.bal.sr = 1_000_000n;
    const result = await h.series.buyYt({ yt: '1' });
    expect(h.soroban.log).toEqual(['market.buy_yt_exact_out']);
    expect(result.steps).toHaveLength(1);
  });

  it('wraps only the shortfall when the wallet holds part of the SR', async () => {
    const h = stateful();
    h.bal.sr = 100_000n;
    await h.series.buyYt({ yt: '1' });
    const wrap = ((202_001n - 100_000n) * RATE + 10n ** 12n - 1n) / 10n ** 12n + 1n;
    expect(h.soroban.writes[0].args[2]).toBe(wrap);
  });

  it('uses the live synced index when it is ahead of the stored rate', async () => {
    const h = stateful({ 'yieldEngine.py_index_current': 1_100_000_000_000n });
    await h.series.buyYt({ yt: '1' });
    expect(h.soroban.writes[0].args[2]).toBe((202_001n * 1_100_000_000_000n + 10n ** 12n - 1n) / 10n ** 12n + 1n);
  });

  it('honours maxAmountIn as the cap on what is wrapped, and refuses one below the price', async () => {
    const h = stateful();
    await h.series.buyYt({ yt: '1', maxAmountIn: '0.0215' });
    // 0.0215 USDC = 215_000 base units; the wrap never exceeds it.
    expect(h.soroban.writes[0].args[2]).toBeLessThanOrEqual(215_000n);
    const low = stateful();
    await expect(low.series.buyYt({ yt: '1', maxAmountIn: '0.001' })).rejects.toThrow(/below the current price/);
    expect(low.soroban.writes).toHaveLength(0);
  });

  it('fails cleanly, before signing anything, on bad input, an empty pool or a full cap', async () => {
    const h = stateful();
    await expect(h.series.buyYt({ yt: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.buyYt({ yt: '1', slippageBps: 10_001 })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(h.soroban.reads).toHaveLength(0);
    const empty = stateful({ 'market.quote_buy_yt': 0n });
    await expect(empty.series.buyYt({ yt: '1' })).rejects.toThrow(/no liquidity/);
    const capped = stateful({ 'sr.deposit_headroom': 0n });
    await expect(capped.series.buyYt({ yt: '1' })).rejects.toThrow(/deposit cap is reached/);
    expect(empty.soroban.writes.concat(capped.soroban.writes)).toHaveLength(0);
  });

  it('reports which earlier step confirmed when the buy fails after the wrap', async () => {
    const h = stateful();
    h.soroban.onWrite['market.buy_yt_exact_out'] = () => {
      throw new Error('market reverted');
    };
    await expect(h.series.buyYt({ yt: '1' })).rejects.toThrow(/Step "buy" failed after 1 earlier step\(s\) confirmed/);
  });
});

describe('sellYt', () => {
  it('sells YT for SR with a slippage floor, then unwraps exactly the proceeds', async () => {
    const h = stateful();
    h.bal.sr = 1_000_000n;
    const progress: [string, number, number][] = [];
    const result = await h.series.sellYt({ yt: '1', onProgress: (s, i, n) => progress.push([s, i, n]) });
    expect(h.soroban.log).toEqual(['market.sell_yt_exact_in', 'sr.redeem']);
    expect(progress).toEqual([['sell', 1, 2], ['unwrap', 2, 2]]);
    expect(h.soroban.writes[0].args).toEqual([OWNER, usdc(1), 150_000n - 1_500n, 0]);
    // 149_000 SR of proceeds at the 1.05 rate, floored 1% below the preview.
    const expected = (149_000n * RATE) / 10n ** 12n;
    expect(h.soroban.writes[1].args).toEqual([OWNER, OWNER, 149_000n, expected - expected / 100n]);
    expect(result.steps).toHaveLength(2);
  });

  it('uses minAmountOut as the USDC floor and bounds the SR leg with it', async () => {
    const h = stateful();
    await h.series.sellYt({ yt: '1', minAmountOut: 150_000n });
    expect(h.soroban.writes[0].args[2]).toBe((150_000n * 10n ** 12n + RATE - 1n) / RATE);
    expect(h.soroban.writes[1].args[3]).toBe(150_000n);
  });

  it('refuses a floor above what the market pays, before signing', async () => {
    const h = stateful();
    await expect(h.series.sellYt({ yt: '1', minAmountOut: '0.02' })).rejects.toThrow(/above what the market currently pays/);
    expect(h.soroban.writes).toHaveLength(0);
  });

  it('refuses an unfillable sale and validates inputs', async () => {
    const empty = stateful({ 'market.quote_sell_yt': 0n });
    await expect(empty.series.sellYt({ yt: '1' })).rejects.toThrow(/no liquidity/);
    const h = stateful();
    await expect(h.series.sellYt({ yt: '-1' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.sellYt({ yt: '1', slippageBps: 10_001 })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(h.soroban.reads).toHaveLength(0);
  });
});

describe('redeem', () => {
  const holder = (over: Scenario = {}, now = NOW) =>
    makeSeries({ scenario: { ...healthy(), 'pt.balance': usdc(100), 'yieldEngine.balance': usdc(60), ...over }, now });

  it('before maturity defaults to the matched PT + YT pairs', async () => {
    const h = holder();
    await h.series.redeem();
    expect(h.soroban.writes[0]).toMatchObject({ role: 'router', method: 'redeem_py_for_usdc' });
    // 60 pairs quote 63 USDC; the floor is 1% below.
    expect(h.soroban.writes[0].args).toEqual([OWNER, usdc(60), usdc(63) - usdc(63) / 100n]);
  });

  it('after maturity defaults to all PT and ignores YT', async () => {
    const h = holder({}, AFTER_EXPIRY);
    await h.series.redeem({ slippageBps: 0 });
    expect(h.soroban.writes[0].args).toEqual([OWNER, usdc(100), usdc(105)]);
  });

  it('without an amount also unwraps loose SR (the refunded pad of a YT buy), and values it in the position', async () => {
    const h = holder({ 'sr.balance': usdc(2), 'sr.preview_redeem': usdc(2) + usdc(2) / 20n });
    const pos = await h.series.getPosition({ owner: OWNER });
    expect(pos.isEmpty).toBe(false);
    const steps: string[] = [];
    const res = await h.series.redeem({ onProgress: (n) => steps.push(n) });
    expect(steps).toEqual(['redeem', 'unwrap']);
    expect(res.steps).toHaveLength(2);
    expect(h.soroban.writes.map((w) => `${w.role}.${w.method}`)).toEqual(['router.redeem_py_for_usdc', 'sr.redeem']);
    expect(h.soroban.writes[1].args.slice(2)).toEqual([usdc(2), usdc(2.1) - usdc(2.1) / 100n]);
  });

  it('unwraps loose SR alone when there is nothing else to redeem, and never with an explicit amount', async () => {
    const onlySr = holder({ 'pt.balance': 0n, 'yieldEngine.balance': 0n, 'sr.balance': usdc(1), 'sr.preview_redeem': usdc(1) });
    await onlySr.series.redeem();
    expect(onlySr.soroban.writes.map((w) => w.method)).toEqual(['redeem']);
    expect(onlySr.soroban.writes[0].role).toBe('sr');
    const explicit = holder({ 'sr.balance': usdc(1), 'sr.preview_redeem': usdc(1) });
    await explicit.series.redeem({ pt: '5' });
    expect(explicit.soroban.writes.map((w) => w.method)).toEqual(['redeem_py_for_usdc']);
  });

  it('redeems an explicit amount up to what is redeemable', async () => {
    const h = holder();
    await h.series.redeem({ pt: '25' });
    expect(h.soroban.writes[0].args[1]).toBe(usdc(25));
    await expect(h.series.redeem({ pt: '61' })).rejects.toThrow(/at most 60 PT/);
  });

  it('says why nothing is redeemable', async () => {
    const noYt = holder({ 'yieldEngine.balance': 0n });
    await expect(noYt.series.redeem()).rejects.toThrow(/together with an equal amount of YT/);
    const none = holder({ 'pt.balance': 0n }, AFTER_EXPIRY);
    await expect(none.series.redeem()).rejects.toThrow(/holds no PT/);
    expect(noYt.soroban.writes.concat(none.soroban.writes)).toHaveLength(0);
  });

  it('validates the amount and slippage before any read', async () => {
    const h = holder();
    await expect(h.series.redeem({ pt: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(h.series.redeem({ slippageBps: 10_001 })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(h.soroban.reads).toHaveLength(0);
  });
});

describe('claimYield', () => {
  it('claims with a floor below the quote', async () => {
    const h = makeSeries({ scenario: { ...healthy(), 'router.quote_claim_yield': usdc('0.25') } });
    await h.series.claimYield();
    expect(h.soroban.writes[0]).toMatchObject({ role: 'router', method: 'claim_yield_to_usdc' });
    expect(h.soroban.writes[0].args).toEqual([OWNER, usdc('0.25') - usdc('0.25') / 100n]);
    await h.series.claimYield({ slippageBps: 500 });
    expect(h.soroban.writes[1].args[1]).toBe(usdc('0.25') - (usdc('0.25') * 500n) / 10_000n);
  });

  it('says so when there is nothing to claim, without signing', async () => {
    const h = makeSeries();
    await expect(h.series.claimYield()).rejects.toThrow(/no yield to claim/);
    await expect(h.series.claimYield({ slippageBps: -5 })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(h.soroban.writes).toHaveLength(0);
  });
});

describe('fixedRate', () => {
  it('deposits after checking the series is open', async () => {
    const h = makeSeries();
    const result = await h.series.fixedRate.deposit({ amount: '100' });
    expect(h.soroban.writes[0]).toMatchObject({ role: 'vault', method: 'deposit', args: [OWNER, usdc(100)] });
    expect(result.steps).toHaveLength(1);
    expect(h.ensure).not.toHaveBeenCalled();
  });

  it('refuses, with a clear reason, after maturity, after a loss, at the cap, or beyond coupon capacity', async () => {
    await expect(makeSeries({ now: AFTER_EXPIRY }).series.fixedRate.deposit({ amount: '1' })).rejects.toThrow(/matured/);
    const loss = makeSeries({ scenario: { ...healthy(), 'vault.loss_factor': 900_000_000_000n } });
    await expect(loss.series.fixedRate.deposit({ amount: '1' })).rejects.toThrow(/recognized a venue loss/);
    const dip = makeSeries({ scenario: { ...healthy(), 'sr.rate_snapshot': [1_050_000_000_000n, 900_000_000_000n] } });
    await expect(dip.series.fixedRate.deposit({ amount: '1' })).rejects.toThrow(/high-water/);
    const capped = makeSeries({ scenario: { ...healthy(), 'sr.deposit_headroom': 0n } });
    await expect(capped.series.fixedRate.deposit({ amount: '1' })).rejects.toThrow(/deposit cap is reached/);
    const partial = makeSeries({ scenario: { ...healthy(), 'sr.deposit_headroom': usdc(5) } });
    await expect(partial.series.fixedRate.deposit({ amount: '10' })).rejects.toThrow(/room for 5 USDC/);
    const stats = { ...(healthy()['vault.stats'] as object), coupon_capacity: usdc('0.05') };
    const full = makeSeries({ scenario: { ...healthy(), 'vault.stats': stats } });
    await expect(full.series.fixedRate.deposit({ amount: '10' })).rejects.toThrow(/can back about 0.05 USDC/);
    const paused = makeSeries({ scenario: { ...healthy(), 'vault.is_paused': true } });
    await expect(paused.series.fixedRate.deposit({ amount: '1' })).rejects.toThrow(/paused/);
    for (const h of [loss, dip, capped, partial, full, paused]) expect(h.soroban.writes).toHaveLength(0);
  });

  it('still deposits on an older binary that cannot report loss state', async () => {
    const h = makeSeries({ scenario: without(['sr.rate_snapshot', 'sr.realizable_rate', 'vault.loss_factor']) });
    await expect(h.series.fixedRate.deposit({ amount: '1' })).resolves.toBeTruthy();
  });

  it('validates amount and signer first', async () => {
    const h = makeSeries();
    await expect(h.series.fixedRate.deposit({ amount: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(makeSeries({ signer: null }).series.fixedRate.deposit({ amount: '1' })).rejects.toBeInstanceOf(SpieldSignerError);
    expect(h.soroban.reads).toHaveLength(0);
  });

  const receipt = (over: Record<string, unknown> = {}) => ({
    owner: OWNER, principal: usdc(100), payout: usdc(103), rate_bps: 300,
    maturity: BigInt(blend3.expiry), open: true, collected: 0n, ...over,
  });

  it('redeems a matured receipt the wallet owns', async () => {
    const h = makeSeries({ scenario: { ...healthy(), 'vault.get_receipt': receipt(), 'vault.redeem_remaining': usdc(103) }, now: AFTER_EXPIRY });
    const result = await h.series.fixedRate.redeem({ receiptId: 7 });
    expect(h.soroban.writes[0]).toMatchObject({ role: 'vault', method: 'redeem', args: [7n] });
    expect(result.steps).toHaveLength(1);
  });

  it('refuses a missing, foreign, closed or immature receipt before signing', async () => {
    const missing = makeSeries({ scenario: { ...healthy(), 'vault.get_receipt': new Error('get_receipt failed: HostError: Error(Contract, #60)') }, now: AFTER_EXPIRY });
    await expect(missing.series.fixedRate.redeem({ receiptId: 9 })).rejects.toThrow(/does not exist/);
    const foreign = makeSeries({ scenario: { ...healthy(), 'vault.get_receipt': receipt({ owner: OTHER }), 'vault.redeem_remaining': usdc(103) }, now: AFTER_EXPIRY });
    await expect(foreign.series.fixedRate.redeem({ receiptId: 0 })).rejects.toThrow(/belongs to another wallet/);
    const closed = makeSeries({ scenario: { ...healthy(), 'vault.get_receipt': receipt({ open: false }) }, now: AFTER_EXPIRY });
    await expect(closed.series.fixedRate.redeem({ receiptId: 0 })).rejects.toThrow(/already fully redeemed/);
    const early = makeSeries({ scenario: { ...healthy(), 'vault.get_receipt': receipt(), 'vault.redeem_remaining': usdc(103) } });
    await expect(early.series.fixedRate.redeem({ receiptId: 0 })).rejects.toThrow(/matures on 2026-12-17/);
    await expect(early.series.fixedRate.redeem({ receiptId: -1 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(early.series.fixedRate.redeem({ receiptId: 1.5 })).rejects.toBeInstanceOf(SpieldValidationError);
    for (const h of [missing, foreign, closed, early]) expect(h.soroban.writes).toHaveLength(0);
  });

  it('lets a partly redeemed receipt be redeemed again, and shows what is still owed', async () => {
    // payout 103, 60 already paid by earlier legs: the vault reports 43 remaining.
    const scenario = {
      ...positionScenario({ 'vault.redeem_remaining': usdc(43) }),
    };
    const h = makeSeries({ scenario, now: AFTER_EXPIRY });
    const p = await h.series.getPosition({ owner: OWNER });
    expect(p.fixedRateReceipts[0].remaining.formatted).toBe('43');
    expect(p.fixedRateReceipts[0].payout.formatted).toBe('103');
    await h.series.fixedRate.redeem({ receiptId: 0 });
    expect(h.soroban.writes[0].method).toBe('redeem');
  });
});
