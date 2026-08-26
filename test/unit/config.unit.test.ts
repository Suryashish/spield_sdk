import { describe, expect, it } from 'vitest';
import {
  STELLAR_NETWORK_PASSPHRASES,
  customNetwork,
  mainnetPreview,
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

  it('contains all required contract addresses', () => {
    const { contracts } = testnet();
    for (const key of ['wrapper', 'strategy', 'vault', 'market', 'pt', 'yt', 'usdc'] as const) {
      expect(typeof contracts[key]).toBe('string');
      expect(contracts[key].length).toBeGreaterThan(0);
    }
  });

  it('contains PT and YT asset definitions', () => {
    const { assets } = testnet();
    expect(assets.pt.code).toBe('SPLDPT');
    expect(assets.yt.code).toBe('SPLDYT');
    expect(assets.pt.issuer).toBeTruthy();
    expect(assets.yt.issuer).toBeTruthy();
  });

  it('contains the current SR deployment and only one v2 trustline asset', () => {
    const { v2 } = testnet();
    expect(v2).toBeDefined();
    for (const key of ['sr', 'strategy', 'yieldEngine', 'market', 'vault', 'router', 'pt', 'usdc'] as const) {
      expect(v2?.contracts[key]).toMatch(/^C[A-Z2-7]{55}$/);
    }
    expect(v2?.assets.pt.code).toBe('SPLDPT5');
    expect(Object.keys(v2?.assets ?? {})).toEqual(['pt']);
  });
});

describe('mainnetPreview()', () => {
  it('returns correct key and networkName', () => {
    const cfg = mainnetPreview();
    expect(cfg.key).toBe('mainnet');
    expect(cfg.networkName).toBe('PUBLIC');
  });

  it('uses PUBLIC network passphrase', () => {
    expect(mainnetPreview().networkPassphrase).toBe(STELLAR_NETWORK_PASSPHRASES.PUBLIC);
  });

  it('has 7 decimals', () => {
    expect(mainnetPreview().decimals).toBe(7);
  });

  it('contains all required contract addresses', () => {
    const { contracts } = mainnetPreview();
    for (const key of ['wrapper', 'strategy', 'vault', 'market', 'pt', 'yt', 'usdc'] as const) {
      expect(typeof contracts[key]).toBe('string');
      expect(contracts[key].length).toBeGreaterThan(0);
    }
  });

  it('differs from testnet contracts', () => {
    expect(mainnetPreview().contracts.vault).not.toBe(testnet().contracts.vault);
    expect(mainnetPreview().networkPassphrase).not.toBe(testnet().networkPassphrase);
  });
});

describe('customNetwork()', () => {
  it('returns the exact config object passed in', () => {
    const custom = mainnetPreview();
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
    const url = explorerTx(mainnetPreview(), hash);
    expect(url).toBe(`https://stellar.expert/explorer/public/tx/${hash}`);
  });
});
