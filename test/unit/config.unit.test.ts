import { describe, expect, it } from 'vitest';
import {
  STELLAR_NETWORK_PASSPHRASES,
  customNetwork,
  testnet,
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

  it('has 7 decimals', () => {
    expect(testnet().decimals).toBe(7);
  });

  it('returns a fresh object on every call', () => {
    const a = testnet();
    const b = testnet();
    expect(a).not.toBe(b); // not the same reference
    expect(a).toEqual(b);  // but structurally equal
  });

  it('contains every contract address the protocol needs', () => {
    const { contracts } = testnet();
    for (const key of ['sr', 'strategy', 'yieldEngine', 'market', 'vault', 'router', 'pt', 'usdc'] as const) {
      expect(contracts[key], key).toMatch(/^C[A-Z2-7]{55}$/);
    }
  });

  it('requires exactly one trustline asset, PT', () => {
    const { assets } = testnet();
    expect(assets.pt.code).toBe('SPLDPT6');
    expect(assets.pt.issuer).toMatch(/^G[A-Z2-7]{55}$/);
    expect(Object.keys(assets)).toEqual(['pt']);
  });
});


describe('customNetwork()', () => {
  it('returns the exact config object passed in', () => {
    const custom = { ...testnet(), key: 'custom' as const };
    expect(customNetwork(custom)).toBe(custom);
  });

  it('allows any valid SpieldNetworkConfig', () => {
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
