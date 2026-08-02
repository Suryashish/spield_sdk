/**
 * Unit tests for ProtocolClient and SpieldClient construction.
 */
import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../src/client';
import { testnet, mainnetPreview, customNetwork } from '../../src/config';
import { ProtocolClient } from '../../src/protocol';
import { WrapperClient } from '../../src/wrapper';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';

const network = testnet();
const OWNER = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const MATURITY_TS = 2_000_000_000;

const wrapperResponses: Record<string, unknown> = {
  solvency: [10_000_000n, 8_000_000n, 2_000_000n],
  is_paused: true,
  maturity: BigInt(MATURITY_TS),
  current_rate: 1_000_000_000_000n,
};

// ─── ProtocolClient ───────────────────────────────────────────────────────────

describe('ProtocolClient', () => {
  const makeProtocol = (overrides: Record<string, unknown> = {}) => {
    const responses = { ...wrapperResponses, ...overrides };
    const rpc = new FakeSoroban((method) => responses[method]);
    const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
    return new ProtocolClient(wrapper);
  };

  it('getSolvency delegates to wrapper correctly', async () => {
    const protocol = makeProtocol();
    const s = await protocol.getSolvency();
    expect(s.solvent).toBe(true);
    expect(s.backing.raw).toBe(10_000_000n);
  });

  it('isPaused returns true when protocol is paused', async () => {
    const protocol = makeProtocol({ is_paused: true });
    expect(await protocol.isPaused()).toBe(true);
  });

  it('isPaused returns false when protocol is active', async () => {
    const protocol = makeProtocol({ is_paused: false });
    expect(await protocol.isPaused()).toBe(false);
  });

  it('getMaturity returns the correct timestamp', async () => {
    const protocol = makeProtocol();
    expect(await protocol.getMaturity()).toBe(MATURITY_TS);
  });

  it('getCurrentRate returns the rate as bigint', async () => {
    const protocol = makeProtocol();
    expect(await protocol.getCurrentRate()).toBe(1_000_000_000_000n);
  });

  it('getCurrentRate returns null when strategy is unavailable', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('strategy not found'); });
    const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
    const protocol = new ProtocolClient(wrapper);
    expect(await protocol.getCurrentRate()).toBeNull();
  });
});

// ─── SpieldClient ─────────────────────────────────────────────────────────────

describe('SpieldClient construction', () => {
  it('defaults to testnet when no network is provided', () => {
    const client = new SpieldClient();
    expect(client.network.key).toBe('testnet');
  });

  it('uses the provided network', () => {
    const client = new SpieldClient({ network: mainnetPreview() });
    expect(client.network.key).toBe('mainnet');
  });

  it('uses customNetwork correctly', () => {
    const cfg = customNetwork({ ...testnet(), key: 'custom', rpcUrl: 'http://localhost:8000' });
    const client = new SpieldClient({ network: cfg });
    expect(client.network.key).toBe('custom');
    expect(client.network.rpcUrl).toBe('http://localhost:8000');
  });

  it('initialises all sub-clients', () => {
    const client = new SpieldClient({ network: testnet() });
    expect(client.vault).toBeDefined();
    expect(client.wrapper).toBeDefined();
    expect(client.market).toBeDefined();
    expect(client.tokens).toBeDefined();
    expect(client.portfolio).toBeDefined();
    expect(client.protocol).toBeDefined();
  });

  it('accepts a signer', () => {
    const signer = testSigner(OWNER);
    const client = new SpieldClient({ network: testnet(), signer });
    // The client should construct without errors when a signer is supplied
    expect(client.vault).toBeDefined();
  });

  it('accepts a custom simulationSource', () => {
    const client = new SpieldClient({ network: testnet(), simulationSource: OWNER });
    expect(client.vault).toBeDefined(); // just confirms it builds
  });
});
