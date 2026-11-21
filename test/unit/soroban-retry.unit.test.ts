import { nativeToScVal } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { testnet } from '../../src/config';
import { SpieldRpcError } from '../../src/errors';
import { DEFAULT_SIMULATION_SOURCE, SorobanClient } from '../../src/soroban';

const CONTRACT = 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU';
const ok = { result: { retval: nativeToScVal(5n, { type: 'i128' }) } };

const client = (simulate: ReturnType<typeof vi.fn>) => {
  const c = new SorobanClient({ network: testnet(), simulationSource: DEFAULT_SIMULATION_SOURCE });
  (c.server as unknown as { simulateTransaction: unknown }).simulateTransaction = simulate;
  return c;
};

describe('SorobanClient.read transport retries', () => {
  it('retries a dropped request and returns the later answer', async () => {
    const simulate = vi.fn().mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValueOnce(ok);
    expect(await client(simulate).read(CONTRACT, 'balance')).toBe(5n);
    expect(simulate).toHaveBeenCalledTimes(2);
  });

  it('gives up after two retries and reports the failure', async () => {
    const simulate = vi.fn().mockRejectedValue(new Error('503'));
    await expect(client(simulate).read(CONTRACT, 'balance')).rejects.toBeInstanceOf(SpieldRpcError);
    expect(simulate).toHaveBeenCalledTimes(3);
  });

  it('does not retry an XDR parse failure or a contract error', async () => {
    const parse = vi.fn().mockRejectedValue(new TypeError('Bad union switch: 4'));
    await expect(client(parse).read(CONTRACT, 'balance')).rejects.toThrow(/SDK\/protocol version mismatch/);
    expect(parse).toHaveBeenCalledTimes(1);
    const reverted = vi.fn().mockResolvedValue({ error: 'HostError: Error(Contract, #60)' });
    await expect(client(reverted).read(CONTRACT, 'get_receipt')).rejects.toThrow(/#60/);
    expect(reverted).toHaveBeenCalledTimes(1);
  });
});
