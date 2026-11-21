import { describe, expect, it } from 'vitest';
import {
  STELLAR_NETWORK_PASSPHRASES,
  TESTNET_SERIES,
  blendDeployment,
  customNetwork,
  defineSeries,
  testnet,
  type BlendSeriesConfig,
} from '../../src/config';

describe('STELLAR_NETWORK_PASSPHRASES', () => {
  it('has correct PUBLIC passphrase', () => {
    expect(STELLAR_NETWORK_PASSPHRASES.PUBLIC).toBe('Public Global Stellar Network ; September 2015');
  });

  it('has correct TESTNET passphrase', () => {
    expect(STELLAR_NETWORK_PASSPHRASES.TESTNET).toBe('Test SDF Network ; September 2015');
  });
});

describe('testnet()', () => {
  it('returns correct key and networkName', () => {
    const cfg = testnet();
    expect(cfg.key).toBe('testnet');
    expect(cfg.networkName).toBe('TESTNET');
  });

  it('uses TESTNET network passphrase', () => {
    expect(testnet().networkPassphrase).toBe(STELLAR_NETWORK_PASSPHRASES.TESTNET);
  });

  it('returns a fresh object on every call', () => {
    const a = testnet();
    const b = testnet();
    expect(a).not.toBe(b); // not the same reference
    expect(a).toEqual(b);  // but structurally equal
  });
});

describe('TESTNET_SERIES', () => {
  const blend = TESTNET_SERIES.filter((s): s is BlendSeriesConfig => s.source === 'blend');

  it('lists unique ids and newest maturity first within each source', () => {
    const ids = TESTNET_SERIES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const source of ['blend', 'ustry'] as const) {
      const expiries = TESTNET_SERIES.filter((s) => s.source === source).map((s) => s.expiry);
      expect([...expiries].sort((x, y) => y - x)).toEqual(expiries);
    }
  });

  it('gives every Blend series every contract address and a PT asset', () => {
    expect(blend.map((s) => s.id)).toEqual(['testnet-blend-3', 'testnet-blend-2', 'testnet-blend-1']);
    for (const series of blend) {
      for (const key of ['sr', 'strategy', 'yieldEngine', 'market', 'vault', 'router', 'pt', 'usdc'] as const) {
        expect(series.contracts[key], `${series.id}.${key}`).toMatch(/^C[A-Z2-7]{55}$/);
      }
      expect(series.ptAsset.issuer).toMatch(/^G[A-Z2-7]{55}$/);
    }
  });

  it('uses a distinct PT asset code per series', () => {
    expect(new Set(blend.map((s) => s.ptAsset.code)).size).toBe(blend.length);
    expect(blend.find((s) => s.id === 'testnet-blend-1')?.ptAsset.code).toBe('SPLDPT7');
  });
});

describe('blendDeployment()', () => {
  it('combines a network with one series into the low-level deployment shape', () => {
    const series = TESTNET_SERIES.find((s) => s.id === 'testnet-blend-2') as BlendSeriesConfig;
    const d = blendDeployment(testnet(), series);
    expect(d.decimals).toBe(7);
    expect(d.contracts).toBe(series.contracts);
    expect(d.assets).toEqual({ pt: series.ptAsset });
    expect(d.networkPassphrase).toBe(STELLAR_NETWORK_PASSPHRASES.TESTNET);
  });

  it('honours a custom decimals override on the series', () => {
    const series = { ...(TESTNET_SERIES.find((s) => s.id === 'testnet-blend-3') as BlendSeriesConfig), decimals: 6 };
    expect(blendDeployment(testnet(), series).decimals).toBe(6);
    expect(defineSeries(series)).toBe(series);
  });
});


describe('customNetwork()', () => {
  it('returns an equal network marked custom', () => {
    const custom = { ...testnet(), key: 'custom' as const };
    expect(customNetwork(custom)).toEqual(custom);
  });

  it('allows any valid network', () => {
    const cfg = testnet();
    const patched = { ...cfg, key: 'custom' as const, rpcUrl: 'http://localhost:8000' };
    expect(customNetwork(patched)).toEqual(patched);
  });
});

describe('explorerTx', () => {
  it('builds the correct explorer URL', async () => {
    const { explorerTx } = await import('../../src/config');
    const hash = 'abc123';
    const url = explorerTx(testnet(), hash);
    expect(url).toBe(`https://stellar.expert/explorer/testnet/tx/${hash}`);
  });

  it('uses the network explorerUrl as base', async () => {
    const { explorerTx } = await import('../../src/config');
    const hash = 'def456';
    const local = { ...testnet(), explorerUrl: 'https://example.test/explorer' };
    const url = explorerTx(local, hash);
    expect(url).toBe(`https://example.test/explorer/tx/${hash}`);
  });
});
