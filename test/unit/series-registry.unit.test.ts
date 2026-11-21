import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { SpieldClient } from '../../src/client';
import { TESTNET_SERIES, testnet, type SeriesConfig } from '../../src/config';
import { SpieldConfigurationError } from '../../src/errors';
import { REGISTRY_FORMAT, TESTNET_REGISTRY_KEYS, validateSeriesConfig, verifySeriesRegistry } from '../../src/registry';

const PASSPHRASE = testnet().networkPassphrase;
const signer = Keypair.random();
const URL = 'https://registry.test/series.json';

const sign = (series: unknown[], opts: { key?: Keypair; passphrase?: string; issuedAt?: number } = {}) => {
  const payload = JSON.stringify({ networkPassphrase: opts.passphrase ?? PASSPHRASE, issuedAt: opts.issuedAt ?? 1795200000, series });
  const signature = (opts.key ?? signer).sign(Buffer.from(payload, 'utf8')).toString('base64');
  return { format: REGISTRY_FORMAT, version: 1, payload, signature };
};
const reply = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, headers: new Headers(), text: async () => JSON.stringify(body) }) as unknown as Response;
const respond = (body: unknown, status = 200) => vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => reply(body, status));

const blend3 = TESTNET_SERIES.find((s) => s.id === 'testnet-blend-3')!;
const older = TESTNET_SERIES.filter((s) => s.id !== 'testnet-blend-3');
/** A client as an app on an SDK version released before Blend Series 3 would build it. */
const oldClient = (fetch: ReturnType<typeof respond>, extra: Partial<ConstructorParameters<typeof SpieldClient>[0]> = {}) =>
  new SpieldClient({ series: older, registry: { url: URL, publicKey: signer.publicKey(), fetch }, ...extra });

describe('hosted series registry', () => {
  it('adds a series launched after the SDK version, without an upgrade', async () => {
    const fetch = respond(sign([...TESTNET_SERIES]));
    const client = oldClient(fetch);
    const status = await client.loadSeries();
    expect(status).toEqual({ state: 'loaded', added: ['testnet-blend-3'], skipped: [] });
    expect(client.listSeries()[0].id).toBe('testnet-blend-3');
    expect(client.series('testnet-blend-3').source).toBe('blend');
    expect(client.series().id).toBe('testnet-blend-3'); // the newest live Blend series now
    expect(fetch).toHaveBeenCalledTimes(1);
    await client.loadSeries();
    expect(fetch).toHaveBeenCalledTimes(1); // loaded once, at startup
  });

  it('starts loading when the client is created', () => {
    const fetch = respond(sign([]));
    oldClient(fetch);
    expect(fetch).toHaveBeenCalledWith(URL, expect.anything());
  });

  it.each([
    ['a tampered payload', () => ({ ...sign([blend3]), payload: sign([{ ...blend3, name: 'Evil' }]).payload })],
    ['a list signed by another key', () => sign([blend3], { key: Keypair.random() })],
    ['a list for another network', () => sign([blend3], { passphrase: 'Public Global Stellar Network ; September 2015' })],
    ['an unknown format', () => ({ hello: 'world' })],
    ['a newer registry version', () => ({ ...sign([blend3]), version: 2 })],
  ])('rejects %s and keeps the built-in list', async (_label, doc) => {
    const client = oldClient(respond(doc()));
    const status = await client.loadSeries();
    expect(status.state).toBe('failed');
    expect(status.error).toBeTruthy();
    expect(client.listSeries().map((s) => s.id)).toEqual(older.map((s) => s.id));
  });

  it('falls back on HTTP errors, network errors and timeouts', async () => {
    expect((await oldClient(respond({}, 404)).loadSeries()).error).toMatch(/HTTP 404/);
    const down = vi.fn(async () => { throw new TypeError('fetch failed'); });
    expect((await oldClient(down as never).loadSeries()).error).toMatch(/fetch failed/);
    const hang = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_res, rej) => {
      init.signal!.addEventListener('abort', () => rej(new Error('aborted')));
    }));
    const slow = new SpieldClient({ series: older, registry: { url: URL, publicKey: signer.publicKey(), fetch: hang as never, timeoutMs: 20 } });
    expect((await slow.loadSeries()).error).toMatch(/timed out/);
    // A custom fetch that ignores the abort signal still cannot hang the client.
    const deaf = vi.fn(() => new Promise<Response>(() => undefined));
    const stuck = new SpieldClient({ series: older, registry: { url: URL, publicKey: signer.publicKey(), fetch: deaf as never, timeoutMs: 20 } });
    expect((await stuck.loadSeries()).error).toMatch(/timed out/);
    const huge = vi.fn(async () => ({ ...reply({}), text: async () => 'x'.repeat(1_000_001) }) as unknown as Response);
    expect((await oldClient(huge as never).loadSeries()).error).toMatch(/too large/);
  });

  it('refuses a plain-http registry except on localhost', async () => {
    const insecure = new SpieldClient({ series: older, registry: { url: 'http://registry.test/x.json', publicKey: signer.publicKey(), fetch: respond(sign([])) } });
    expect((await insecure.loadSeries()).error).toMatch(/https/);
    const local = new SpieldClient({ series: older, registry: { url: 'http://localhost:4000/x.json', publicKey: signer.publicKey(), fetch: respond(sign([blend3])) } });
    expect((await local.loadSeries()).state).toBe('loaded');
  });

  it('skips bad entries and entries from a newer SDK, keeps the rest', async () => {
    const future = { ...blend3, id: 'testnet-aqua-1', source: 'aquarius' };
    const broken = { ...blend3, id: 'testnet-blend-9', contracts: { ...blend3.contracts, market: 'not-a-contract' } };
    const client = oldClient(respond(sign([future, broken, blend3])));
    const status = await client.loadSeries();
    expect(status.added).toEqual(['testnet-blend-3']);
    expect(status.skipped).toEqual([
      { id: 'testnet-aqua-1', reason: expect.stringMatching(/not supported by this SDK version/) },
      { id: 'testnet-blend-9', reason: expect.stringMatching(/contracts.market/) },
    ]);
  });

  it('never lets the hosted list change a series the client already has', async () => {
    const hijack = { ...TESTNET_SERIES[1], contracts: { ...TESTNET_SERIES[1].contracts, market: blend3.contracts.market } };
    const client = oldClient(respond(sign([hijack, TESTNET_SERIES[2]])));
    const status = await client.loadSeries();
    expect(status.added).toEqual([]);
    expect(status.skipped).toEqual([{ id: hijack.id, reason: expect.stringMatching(/kept/) }]); // identical entry is not reported
    expect(client.listSeries().find((s) => s.id === hijack.id)).toBeDefined();
    const kept = older.find((s) => s.id === hijack.id) as SeriesConfig;
    expect((client as unknown as { configs: SeriesConfig[] }).configs.find((c) => c.id === hijack.id)).toEqual(kept);
  });

  it('never replaces a series a list already added, so a replayed old file cannot redirect it', async () => {
    const moved = { ...blend3, contracts: { ...blend3.contracts, market: TESTNET_SERIES[2].contracts.pt } };
    const fetch = respond(sign([blend3], { issuedAt: 100 }));
    const client = oldClient(fetch);
    await client.loadSeries();
    fetch.mockImplementation(async () => reply(sign([moved], { issuedAt: 200 })));
    const status = await client.loadSeries({ refresh: true });
    expect(status.skipped).toEqual([{ id: 'testnet-blend-3', reason: expect.stringMatching(/earlier list added, which is kept/) }]);
    const configs = (client as unknown as { configs: SeriesConfig[] }).configs;
    expect(configs.find((c) => c.id === 'testnet-blend-3')!.contracts).toEqual(blend3.contracts);
  });

  it('refuses a list older than one it already applied (stale cache or replay)', async () => {
    const fetch = respond(sign([blend3], { issuedAt: 200 }));
    const client = oldClient(fetch);
    await client.loadSeries();
    fetch.mockImplementation(async () => reply(sign([], { issuedAt: 100 })));
    const status = await client.loadSeries({ refresh: true });
    expect(status).toMatchObject({ state: 'failed', added: ['testnet-blend-3'], error: expect.stringMatching(/older/) });
  });

  it('runs one download at a time and retries a failure after 30 s', async () => {
    const fetch = respond({}, 503);
    const client = oldClient(fetch);
    client.loadSeries({ refresh: true }); // overlaps the constructor's load
    expect((await client.loadSeries()).state).toBe('failed');
    expect(fetch).toHaveBeenCalledTimes(1);
    await client.loadSeries();
    expect(fetch).toHaveBeenCalledTimes(1); // a fresh failure is not hammered
    expect(() => client.series('testnet-blend-3')).toThrow(/could not be loaded \(registry request failed with HTTP 503\)/);
    const later = Date.now() + 31_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    fetch.mockImplementation(async () => reply(sign([blend3])));
    expect((await client.loadSeries()).state).toBe('loaded');
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it('accepts a list signed by any pinned key (the backup key needs no SDK release)', async () => {
    const backup = Keypair.random();
    const client = new SpieldClient({
      series: older,
      registry: { url: URL, publicKey: [signer.publicKey(), backup.publicKey()], fetch: respond(sign([blend3], { key: backup })) },
    });
    expect((await client.loadSeries()).state).toBe('loaded');
  });

  it('is off for your own series list or registry: false, unless asked for', async () => {
    const fetch = respond(sign([]));
    expect(await new SpieldClient({ series: older }).loadSeries()).toEqual({ state: 'disabled', added: [], skipped: [] });
    expect(await new SpieldClient({ registry: false }).loadSeries()).toMatchObject({ state: 'disabled' });
    await oldClient(fetch).loadSeries();
    expect(fetch).toHaveBeenCalled();
  });

  it('says to await loadSeries() while the list is loading, and accepts a defaultSeries from it', async () => {
    const fetch = respond(sign([blend3]));
    const client = oldClient(fetch, { defaultSeries: 'testnet-blend-3' });
    expect(() => client.series()).toThrow(/still loading: await spield.loadSeries\(\) first/);
    await client.loadSeries();
    expect(client.series().id).toBe('testnet-blend-3');
    expect(() => new SpieldClient({ series: older, registry: false, defaultSeries: 'testnet-blend-3' })).toThrow(SpieldConfigurationError);
  });

  it('pins the testnet signing key and validates entries strictly', () => {
    expect(TESTNET_REGISTRY_KEYS).toHaveLength(2);
    for (const key of TESTNET_REGISTRY_KEYS) expect(key).toMatch(/^G[A-Z2-7]{55}$/);
    const ustry2 = TESTNET_SERIES.find((s) => s.source === 'ustry')!;
    expect(validateSeriesConfig({ ...ustry2, contracts: { ...ustry2.contracts, market: null } }).contracts).not.toHaveProperty('market');
    for (const s of TESTNET_SERIES) expect(validateSeriesConfig(s)).toMatchObject({ id: s.id, contracts: s.contracts });
    expect(() => validateSeriesConfig({ ...blend3, id: 'Bad Id' })).toThrow(/id/);
    expect(() => validateSeriesConfig({ ...blend3, expiry: '1797531293' })).toThrow(/expiry/);
    expect(() => validateSeriesConfig({ ...blend3, ptAsset: { code: 'SPLDPT9', issuer: 'nope' } })).toThrow(/issuer/);
    expect(() => verifySeriesRegistry({ ...sign([]), signature: 'AAAA' }, signer.publicKey(), PASSPHRASE)).toThrow(/signature/);
  });
});
