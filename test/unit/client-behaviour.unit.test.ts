import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../src/client';
import { TESTNET_SERIES, defineSeries, type BlendSeriesConfig, type SeriesConfig } from '../../src/config';
import { SpieldConfigurationError, SpieldPartialActionError, SpieldSignerError } from '../../src/errors';
import { runSteps } from '../../src/series/actions';
import { signWith } from '../../src/soroban';
import { tokenAmount } from '../../src/amount';
import { KeypairSigner } from '../../src/signer';

const tx = (n: number) => ({ hash: String(n).repeat(64), status: 'success' as const, explorerUrl: `https://x/${n}` });
const blend = TESTNET_SERIES.find((s) => s.source === 'blend') as BlendSeriesConfig;
const ustry = TESTNET_SERIES.find((s) => s.source === 'ustry')!;
const now = Math.floor(Date.now() / 1000);

describe('runSteps', () => {
  it('drops skipped steps and returns the last hash with every step', async () => {
    const seen: string[] = [];
    const r = await runSteps(
      [{ name: 'trustline', run: async () => null }, { name: 'wrap', run: async () => tx(1) }, { name: 'buy', run: async () => tx(2) }],
      (step, i, n) => seen.push(`${step} ${i}/${n}`),
    );
    expect(seen).toEqual(['trustline 1/3', 'wrap 2/3', 'buy 3/3']);
    expect(r.hash).toBe(tx(2).hash);
    expect(r.steps.map((s) => s.hash)).toEqual([tx(1).hash, tx(2).hash]);
  });

  it('a failure after a confirmed step is a SpieldPartialActionError carrying the confirmed steps', async () => {
    const boom = new Error('slippage');
    const err = await runSteps([
      { name: 'wrap', run: async () => tx(1) },
      { name: 'buy', run: async () => { throw boom; } },
    ]).catch((e) => e);
    expect(err).toBeInstanceOf(SpieldPartialActionError);
    expect(err.failedStep).toBe('buy');
    expect(err.completedSteps).toEqual([{ hash: tx(1).hash, explorerUrl: tx(1).explorerUrl }]);
    expect(err.cause).toBe(boom);
  });

  it('a failure on the first step is rethrown unchanged', async () => {
    const boom = new SpieldSignerError('nope');
    await expect(runSteps([{ name: 'buy', run: async () => { throw boom; } }])).rejects.toBe(boom);
  });
});

describe('signWith', () => {
  it('turns a wallet rejection into a SpieldSignerError', async () => {
    const signer = { getAddress: async () => 'G', signTransaction: async () => { throw new Error('User declined'); } };
    await expect(signWith(signer, 'AAAA', { networkPassphrase: 'p', address: 'G' })).rejects.toBeInstanceOf(SpieldSignerError);
  });
});

describe('SpieldClient series selection', () => {
  const live = (id: string, src: SeriesConfig = blend, days = 10) => defineSeries({ ...src, id, expiry: now + days * 86_400 });
  const dead = (id: string, src: SeriesConfig = blend) => defineSeries({ ...src, id, expiry: now - 86_400 });

  it('defaults to the newest live Blend series', () => {
    const c = new SpieldClient({ series: [live('a', blend, 5), live('b', blend, 20), dead('c')] });
    expect(c.series().id).toBe('b');
  });

  it('falls back to a live USTRY series once every Blend series has matured', () => {
    const c = new SpieldClient({ series: [dead('old-blend'), live('u', ustry)] });
    expect(c.series().id).toBe('u');
    expect(() => c.blendSeries()).toThrow(SpieldConfigurationError);
  });

  it('honours defaultSeries and rejects unknown or duplicate ids', () => {
    expect(new SpieldClient({ series: [live('a'), live('b')], defaultSeries: 'a' }).series().id).toBe('a');
    expect(() => new SpieldClient({ series: [live('a')], defaultSeries: 'z' })).toThrow(SpieldConfigurationError);
    expect(() => new SpieldClient({ series: [live('a'), live('a')] })).toThrow(SpieldConfigurationError);
    expect(() => new SpieldClient({ registry: false }).series('nope')).toThrow(/Known series/);
  });

  it('listSeries filters and sorts newest maturity first', () => {
    const c = new SpieldClient({ registry: false });
    const all = c.listSeries();
    expect(all.map((s) => s.expiry)).toEqual([...all.map((s) => s.expiry)].sort((x, y) => y - x));
    expect(c.listSeries({ source: 'ustry' }).every((s) => s.asset === 'USTRY')).toBe(true);
  });

  it('handle summary fields are live, not frozen at creation', () => {
    const c = new SpieldClient({ series: [live('a')] });
    const h = c.series('a');
    expect(h.status).toBe('live');
    expect(h.daysToMaturity).toBe(10);
    expect(h.summary()).toMatchObject({ id: 'a', status: 'live', asset: 'USDC' });
  });
});

describe('early, readable failures for common setup mistakes', () => {
  it('KeypairSigner with a missing secret fails at once, not later with a TypeError', () => {
    expect(() => new KeypairSigner(undefined as unknown as string)).toThrow(/needs a Stellar secret key/);
    expect(() => new KeypairSigner('S...')).toThrow(SpieldSignerError);
  });

  it('defineSeries rejects placeholder addresses instead of failing at the first call', () => {
    const blend = TESTNET_SERIES.find((s) => s.source === 'blend') as BlendSeriesConfig;
    expect(() => defineSeries({ ...blend, id: 'my-blend-4', contracts: { ...blend.contracts, market: 'C...' } })).toThrow(
      /defineSeries: contracts.market is not a contract id/,
    );
    expect(defineSeries({ ...blend, id: 'my-blend-4' }).id).toBe('my-blend-4');
  });

  it('amounts survive JSON.stringify (bigint raw becomes a string)', () => {
    const a = tokenAmount(105_000_000n, 'USDC');
    expect(JSON.parse(JSON.stringify({ a }))).toEqual({ a: { raw: '105000000', formatted: '10.5', decimals: 7, symbol: 'USDC' } });
    expect(Object.keys(a)).toEqual(['raw', 'formatted', 'decimals', 'symbol']);
    expect({ ...a }).toEqual({ raw: 105_000_000n, formatted: '10.5', decimals: 7, symbol: 'USDC' });
  });
});
