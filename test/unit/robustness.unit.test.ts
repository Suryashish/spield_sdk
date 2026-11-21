import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SpieldClient } from '../../src/client';
import { customNetwork, testnet } from '../../src/config';
import { SpieldConfigurationError, SpieldRpcError, SpieldSignerError, SpieldValidationError } from '../../src/errors';
import { toBaseUnits } from '../../src/amount';
import { SorobanClient } from '../../src/soroban';
import { OWNER, healthy, makeSeries } from '../helpers/fake-blend';

// Found by a live edge-case run on 2026-11-22: each of these used to crash, hang or print a raw error.

const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => unhandled.push(e);
process.on('unhandledRejection', onUnhandled);
afterEach(() => {
  unhandled.length = 0;
});

describe('addresses and signers are checked before any request', () => {
  it('a bad owner is one SpieldValidationError, with no unhandled rejections left behind', async () => {
    const h = makeSeries();
    await expect(h.series.getPosition({ owner: 'garbage' })).rejects.toThrow(
      'The owner must be a Stellar address (G... or C...), not "garbage".',
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(unhandled).toEqual([]);
    expect(h.soroban.writes).toHaveLength(0);
  });

  it('never echoes a secret key passed where an address belongs', async () => {
    const secret = Keypair.random().secret();
    const err = (await makeSeries().series.getPosition({ owner: secret }).catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(SpieldValidationError);
    expect(err.message).not.toContain(secret.slice(1, 10));
    expect(err.message).toMatch(/a secret key/);
  });

  it('a signer that throws, or returns no address, is a SpieldSignerError', async () => {
    const locked = { getAddress: async () => { throw new Error('locked'); }, signTransaction: async () => ({ signedTxXdr: '' }) };
    await expect(makeSeries({ signer: locked }).series.buyPt({ amount: '1' })).rejects.toThrow(
      new SpieldSignerError('The wallet did not provide its address: locked'),
    );
    const blank = { getAddress: async () => undefined as unknown as string, signTransaction: async () => ({ signedTxXdr: '' }) };
    await expect(makeSeries({ signer: blank }).series.getPosition()).rejects.toBeInstanceOf(SpieldSignerError);
    await expect(makeSeries({ signer: {} as never }).series.buyPt({ amount: '1' })).rejects.toBeInstanceOf(SpieldConfigurationError);
  });

  it('getPortfolio checks its owner and series arguments', async () => {
    const client = new SpieldClient({ registry: false });
    await expect(client.getPortfolio({ owner: 'nope' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(client.getPortfolio({ owner: OWNER, series: 'testnet-blend-3' as never })).rejects.toThrow(/array of series ids/);
  });
});

describe('RPC failures are bounded and reported', () => {
  const contract = 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU';
  const soroban = (simulate: () => Promise<unknown>, rpcTimeoutMs?: number) => {
    const c = new SorobanClient({ network: testnet(), simulationSource: OWNER, rpcTimeoutMs });
    (c.server as unknown as { simulateTransaction: unknown }).simulateTransaction = vi.fn(simulate);
    return c;
  };

  it('an RPC that never answers fails with SpieldRpcError after rpcTimeoutMs', async () => {
    const started = Date.now();
    await expect(soroban(() => new Promise(() => undefined), 100).read(contract, 'balance')).rejects.toThrow(
      /did not answer within 0 s|did not answer within/,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('a JSON-RPC error object is reported by its message, not "[object Object]"', async () => {
    const err = (await soroban(() => Promise.reject({ code: -32603, message: 'internal' })).read(contract, 'balance').catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(SpieldRpcError);
    expect(err.message).toMatch(/failed: internal$/);
    expect(err.message).not.toContain('[object Object]');
  });

  it('a junk response is an RPC error, not a TypeError further down', async () => {
    await expect(soroban(() => Promise.resolve({})).read(contract, 'balance')).rejects.toThrow(/unexpected response/);
  });

  it('getInfo throws when the RPC is down instead of reporting an empty, healthy-looking series', async () => {
    const down = new SpieldRpcError('balance: the RPC at x failed: ECONNREFUSED');
    const scenario = Object.fromEntries(Object.keys(healthy()).map((k) => [k, down]));
    await expect(makeSeries({ scenario }).series.getInfo()).rejects.toBe(down);
  });

  it('customNetwork rejects a malformed URL where it is defined', () => {
    expect(() => customNetwork({ networkName: 'X', networkPassphrase: 'p', rpcUrl: 'not a url', horizonUrl: 'https://h', explorerUrl: '' })).toThrow(
      /rpcUrl must be a full URL/,
    );
  });
});

describe('amount messages say what is accepted', () => {
  it.each([
    ['', /it is empty/],
    [1e21, /exponent notation is not accepted/],
    ['1,5', /"1,5" is not a plain decimal/],
    [{} as never, /not object/],
    [null as never, /not null/],
  ])('%p', (input, message) => {
    expect(() => toBaseUnits(input)).toThrow(message);
  });
});

describe('slippage choices that mean "no floor" are accepted', () => {
  it('Blend buyPt with minPtOut 0 or 100% slippage reaches the contract instead of "no quote"', async () => {
    const h = makeSeries({ scenario: { ...healthy(), 'usdc.balance': 10_000_000_000n } });
    await h.series.buyPt({ amount: '1', minPtOut: '0' });
    await h.series.buyPt({ amount: '1', slippageBps: 10_000 });
    expect(h.soroban.writes.map((w) => w.args[2])).toEqual([0n, 0n]);
  });

  it('Blend sellPt refuses a floor above the quote before signing', async () => {
    const h = makeSeries({ scenario: { ...healthy(), 'pt.balance': 100_000_000n } });
    await expect(h.series.sellPt({ pt: '1', minAmountOut: '1000' })).rejects.toThrow(/minAmountOut is above the .* USDC the market pays/);
    expect(h.soroban.writes).toHaveLength(0);
  });
});
