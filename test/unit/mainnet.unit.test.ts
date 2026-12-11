import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { SpieldClient } from '../../src/client';
import {
  DEFAULT_MAINNET_RPC_URL,
  MAINNET_SERIES,
  STELLAR_NETWORK_PASSPHRASES,
  TESTNET_SERIES,
  builtInSeries,
  customNetwork,
  defineSeries,
  mainnet,
  testnet,
} from '../../src/config';
import { SpieldConfigurationError } from '../../src/errors';
import {
  MAINNET_REGISTRY_KEYS,
  MAINNET_REGISTRY_URL,
  REGISTRY_FORMAT,
  TESTNET_REGISTRY_KEYS,
  TESTNET_REGISTRY_URL,
  defaultRegistryFor,
  fetchSeriesRegistry,
  validateSeriesConfig,
} from '../../src/registry';
import { DEFAULT_SIMULATION_SOURCE, SorobanClient } from '../../src/soroban';

const PUBLIC = STELLAR_NETWORK_PASSPHRASES.PUBLIC;
const reply = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, headers: new Headers(), text: async () => JSON.stringify(body) }) as unknown as Response;
const sign = (series: unknown[], key: Keypair, passphrase: string = PUBLIC) => {
  const payload = JSON.stringify({ networkPassphrase: passphrase, issuedAt: 1795200000, series });
  return { format: REGISTRY_FORMAT, version: 1, payload, signature: key.sign(Buffer.from(payload, 'utf8')).toString('base64') };
};

describe('mainnet() network', () => {
  it('is the public network with a CORS-enabled default RPC and mainnet explorer', () => {
    expect(mainnet()).toEqual({
      key: 'mainnet',
      networkName: 'PUBLIC',
      networkPassphrase: PUBLIC,
      rpcUrl: DEFAULT_MAINNET_RPC_URL,
      horizonUrl: 'https://horizon.stellar.org',
      explorerUrl: 'https://stellar.expert/explorer/public',
    });
  });

  it('takes your own RPC and Horizon, and refuses a non-URL', () => {
    const n = mainnet({ rpcUrl: 'https://rpc.example.com', horizonUrl: 'https://horizon.example.com' });
    expect(n).toMatchObject({ key: 'mainnet', networkPassphrase: PUBLIC, rpcUrl: 'https://rpc.example.com', horizonUrl: 'https://horizon.example.com' });
    expect(() => mainnet({ rpcUrl: 'mainnet.example' })).toThrow(SpieldConfigurationError);
    expect(testnet({ rpcUrl: 'https://my-testnet-rpc.example' }).rpcUrl).toBe('https://my-testnet-rpc.example');
  });
});

describe('MAINNET_SERIES', () => {
  it('is valid, newest first, and shares no id or contract with Testnet', () => {
    for (const s of MAINNET_SERIES) expect(validateSeriesConfig(s)).toEqual(s);
    expect([...MAINNET_SERIES].sort((a, b) => b.expiry - a.expiry)).toEqual(MAINNET_SERIES);
    const testnetContracts = new Set(TESTNET_SERIES.flatMap((s) => Object.values(s.contracts)));
    for (const s of MAINNET_SERIES) {
      expect(s.id.startsWith('mainnet-')).toBe(true);
      for (const id of Object.values(s.contracts)) expect(testnetContracts.has(id)).toBe(false);
    }
  });

  it('keeps the two SPLDPT issuers apart, and gives Series 3 and 4 their own codes', () => {
    type Blend = Extract<(typeof MAINNET_SERIES)[number], { source: 'blend' }>;
    const byId = (id: string) => MAINNET_SERIES.find((s) => s.id === id) as Blend;
    const [s4, s3, s2, s1] = [byId('mainnet-blend-4'), byId('mainnet-blend-3'), byId('mainnet-blend-2'), byId('mainnet-blend-1')];
    expect(s2.ptAsset.code).toBe(s1.ptAsset.code);
    expect(s2.ptAsset.issuer).not.toBe(s1.ptAsset.issuer);
    expect(s3.ptAsset.code).toBe('SPLDPT3');
    expect(s4.ptAsset.code).toBe('SPLDPT4');
    expect(new Set([s1, s2, s3, s4].map((s) => s.ptAsset.issuer)).size).toBe(4);
  });

  it('matches the signed hosted list in registry/mainnet-series.json, entry for entry', async () => {
    const { readFile } = await import('node:fs/promises');
    const registry = JSON.parse(await readFile(new URL('../../registry/mainnet-series.json', import.meta.url), 'utf8'));
    expect(registry.map((s: { id: string }) => s.id)).toEqual(MAINNET_SERIES.map((s) => s.id));
    expect(registry).toEqual(MAINNET_SERIES.map((s) => ({ ...s })));
  });

  it('lists the live USTRY series on the real mainnet USTRY and RedStone feed', () => {
    const ustry = MAINNET_SERIES.filter((s) => s.source === 'ustry') as Extract<(typeof MAINNET_SERIES)[number], { source: 'ustry' }>[];
    expect(ustry.map((s) => s.id)).toEqual(['mainnet-ustry-2', 'mainnet-ustry-1']);
    for (const s of ustry) {
      expect(s.assetTrustline).toEqual({ code: 'USTRY', issuer: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC' });
      expect(s.contracts.oracle).toBe('CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF');
      expect(s.contracts.market).toBeDefined();
    }
  });

  it('is what builtInSeries returns per passphrase', () => {
    expect(builtInSeries(PUBLIC)).toBe(MAINNET_SERIES);
    expect(builtInSeries(STELLAR_NETWORK_PASSPHRASES.TESTNET)).toBe(TESTNET_SERIES);
    expect(builtInSeries('Standalone Network ; February 2017')).toEqual([]);
  });
});

describe('a mainnet client', () => {
  const fetch = () => vi.fn(async () => reply({}, 404));

  it('serves the mainnet series and loads the mainnet hosted list', async () => {
    const f = fetch();
    const client = new SpieldClient({ network: mainnet(), registry: { fetch: f as unknown as typeof globalThis.fetch } });
    expect(client.listSeries().map((s) => s.id)).toEqual(MAINNET_SERIES.map((s) => s.id));
    expect(f).toHaveBeenCalledWith(MAINNET_REGISTRY_URL, expect.anything());
    const status = await client.loadSeries();
    expect(status.state).toBe('failed'); // a missing list never breaks the client
    expect(client.series('mainnet-blend-2').id).toBe('mainnet-blend-2');
  });

  it('has the hosted list on by default, like Testnet', () => {
    const original = globalThis.fetch;
    const f = fetch();
    globalThis.fetch = f as unknown as typeof globalThis.fetch;
    try {
      new SpieldClient({ network: mainnet() });
      new SpieldClient();
    } finally {
      globalThis.fetch = original;
    }
    expect(f.mock.calls.map((c) => (c as unknown[])[0])).toEqual([MAINNET_REGISTRY_URL, TESTNET_REGISTRY_URL]);
  });

  it('adds a series from a list signed by a mainnet key, and refuses Testnet keys and Testnet lists', async () => {
    const key = Keypair.random();
    // A made-up future series (an id no build ships), cloned from a real Blend entry.
    const blend2 = MAINNET_SERIES.find((s) => s.id === 'mainnet-blend-2')!;
    const s3 = defineSeries({ ...blend2, id: 'mainnet-blend-5', name: 'Blend USDC Series 5', expiry: 1803000000 } as typeof blend2 & { source: 'blend' });
    const ok = new SpieldClient({ network: mainnet(), registry: { publicKey: key.publicKey(), fetch: (async () => reply(sign([s3], key))) as unknown as typeof globalThis.fetch } });
    expect(await ok.loadSeries()).toMatchObject({ state: 'loaded', added: ['mainnet-blend-5'] });

    const wrongNet = new SpieldClient({ network: mainnet(), registry: { publicKey: key.publicKey(), fetch: (async () => reply(sign([s3], key, STELLAR_NETWORK_PASSPHRASES.TESTNET))) as unknown as typeof globalThis.fetch } });
    expect(await wrongNet.loadSeries()).toMatchObject({ state: 'failed', error: 'registry is for a different network' });
  });

  it('skips a hosted entry that is a Testnet series', async () => {
    const key = Keypair.random();
    const client = new SpieldClient({ network: mainnet(), registry: { publicKey: key.publicKey(), fetch: (async () => reply(sign([TESTNET_SERIES[0]], key))) as unknown as typeof globalThis.fetch } });
    const status = await client.loadSeries();
    expect(status.state).toBe('loaded');
    expect(status.skipped).toEqual([{ id: TESTNET_SERIES[0].id, reason: expect.stringMatching(/Testnet series/) }]);
    expect(client.listSeries().map((s) => s.id)).toEqual(MAINNET_SERIES.map((s) => s.id));
  });

  it('refuses another network’s series, and a preset whose passphrase was swapped', () => {
    expect(() => new SpieldClient({ network: mainnet(), series: TESTNET_SERIES })).toThrow(/Testnet series.*PUBLIC/);
    expect(() => new SpieldClient({ network: testnet(), series: MAINNET_SERIES })).toThrow(/mainnet series.*TESTNET/);
    // Same contracts under a new id are still caught.
    expect(() => new SpieldClient({ network: testnet(), series: [{ ...MAINNET_SERIES[0], id: 'renamed' }] })).toThrow(SpieldConfigurationError);
    expect(() => new SpieldClient({ network: { ...mainnet(), networkPassphrase: STELLAR_NETWORK_PASSPHRASES.TESTNET } })).toThrow(/network.key is "mainnet"/);
  });

  it('a custom network gets no built-in series and no hosted list unless asked', async () => {
    const local = customNetwork({ networkName: 'STANDALONE', networkPassphrase: 'Standalone Network ; February 2017', rpcUrl: 'http://localhost:8000/rpc', horizonUrl: 'http://localhost:8000', explorerUrl: 'http://localhost' });
    const client = new SpieldClient({ network: local });
    expect(client.listSeries()).toEqual([]);
    expect(await client.loadSeries()).toEqual({ state: 'disabled', added: [], skipped: [] });
  });
});

describe('registry defaults per network', () => {
  it('pins separate keys for mainnet', () => {
    expect(defaultRegistryFor(PUBLIC)).toEqual({ url: MAINNET_REGISTRY_URL, publicKeys: MAINNET_REGISTRY_KEYS });
    expect(defaultRegistryFor(STELLAR_NETWORK_PASSPHRASES.TESTNET)).toEqual({ url: TESTNET_REGISTRY_URL, publicKeys: TESTNET_REGISTRY_KEYS });
    expect(defaultRegistryFor('Standalone Network ; February 2017')).toBeUndefined();
    expect(MAINNET_REGISTRY_KEYS.some((k) => TESTNET_REGISTRY_KEYS.includes(k))).toBe(false);
    expect(MAINNET_REGISTRY_KEYS).toHaveLength(2);
  });

  it('a list signed by a Testnet key is refused on mainnet', async () => {
    // Stand-in for a leaked Testnet key: the client only trusts the mainnet keys on mainnet.
    const testnetSigned = sign([], Keypair.random());
    await expect(fetchSeriesRegistry({ fetch: (async () => reply(testnetSigned)) as unknown as typeof globalThis.fetch }, PUBLIC)).rejects.toThrow(/pinned key/);
  });

  it('needs an explicit url and key on a network Spield publishes no list for', async () => {
    await expect(fetchSeriesRegistry({}, 'Standalone Network ; February 2017')).rejects.toThrow(/no series list for this network/);
  });
});

describe('inclusion fee', () => {
  const soroban = (opts: { inclusionFee?: number | 'auto'; maxInclusionFee?: number } = {}, stats?: () => Promise<unknown>) => {
    const c = new SorobanClient({ network: mainnet(), simulationSource: DEFAULT_SIMULATION_SOURCE, ...opts });
    (c.server as unknown as { getFeeStats: unknown }).getFeeStats = vi.fn(stats ?? (async () => ({ sorobanInclusionFee: { p90: '200' } })));
    return c;
  };

  it('follows the network p90 by default (mainnet sat at 200 on 2026-11-22)', async () => {
    expect(await soroban().inclusionFee()).toBe('200');
  });

  it('never goes below 100 or above the cap', async () => {
    expect(await soroban({}, async () => ({ sorobanInclusionFee: { p90: '50' } })).inclusionFee()).toBe('100');
    expect(await soroban({}, async () => ({ sorobanInclusionFee: { p90: '90000000' } })).inclusionFee()).toBe('1000000');
    expect(await soroban({ maxInclusionFee: 5_000 }, async () => ({ sorobanInclusionFee: { p90: '90000000' } })).inclusionFee()).toBe('5000');
  });

  it('falls back to a small fixed fee when fee stats cannot be read', async () => {
    expect(await soroban({}, async () => { throw new Error('down'); }).inclusionFee()).toBe('1000');
  });

  it('uses a fixed fee as given, and refuses one below the protocol minimum', async () => {
    const fixed = soroban({ inclusionFee: 750 });
    expect(await fixed.inclusionFee()).toBe('750');
    expect((fixed.server as unknown as { getFeeStats: ReturnType<typeof vi.fn> }).getFeeStats).not.toHaveBeenCalled();
    await expect(soroban({ inclusionFee: 50 }).inclusionFee()).rejects.toBeInstanceOf(SpieldConfigurationError);
  });

  it('reads fee stats once per half minute', async () => {
    const c = soroban();
    await c.inclusionFee();
    await c.inclusionFee();
    expect((c.server as unknown as { getFeeStats: ReturnType<typeof vi.fn> }).getFeeStats).toHaveBeenCalledTimes(1);
  });
});

describe('RPC rate limits', () => {
  const CONTRACT = 'CDTAPBUE2JWXT4F3PTAFQRYTLC6IF4K736ISGIFNLJQBC7AWAHPU6HWM'; // mainnet Series 2 SR
  const ok = { result: { retval: nativeToScVal(5n, { type: 'i128' }) } };
  const tooMany = () => Object.assign(new Error('Request failed with status code 429'), { response: { status: 429, headers: { 'retry-after': '0' } } });

  it('waits and retries a request refused with 429', async () => {
    const c = new SorobanClient({ network: mainnet({ rpcUrl: 'https://rate-limited.example' }), simulationSource: DEFAULT_SIMULATION_SOURCE });
    const simulate = vi.fn().mockRejectedValueOnce(tooMany()).mockRejectedValueOnce(tooMany()).mockResolvedValueOnce(ok);
    (c.server as unknown as { simulateTransaction: unknown }).simulateTransaction = simulate;
    expect(await c.read(CONTRACT, 'balance')).toBe(5n);
    expect(simulate).toHaveBeenCalledTimes(3);
  });

  it('keeps at most rpcConcurrency requests in flight per RPC URL, across clients', async () => {
    let active = 0;
    let peak = 0;
    const simulate = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
      return ok;
    });
    const network = mainnet({ rpcUrl: 'https://limited.example' });
    const clients = [0, 1].map(() => {
      const c = new SorobanClient({ network, simulationSource: DEFAULT_SIMULATION_SOURCE, rpcConcurrency: 3 });
      (c.server as unknown as { simulateTransaction: unknown }).simulateTransaction = simulate;
      return c;
    });
    await Promise.all(Array.from({ length: 12 }, (_, i) => clients[i % 2].read(CONTRACT, 'balance')));
    expect(simulate).toHaveBeenCalledTimes(12);
    expect(peak).toBe(3);
  });
});
