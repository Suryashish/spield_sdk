import { rpc } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { testnet } from '../../src/config';
import { SpieldRpcError } from '../../src/errors';
import { SorobanClient } from '../../src/soroban';

type ConfirmationClient = {
  server: { getTransaction: (hash: string) => Promise<unknown> };
  waitForConfirmation: (hash: string) => Promise<{ hash: string; status: string }>;
};

const client = (responses: Array<unknown | Error>, timeout = 100): ConfirmationClient => {
  let index = 0;
  const soroban = new SorobanClient({
    network: testnet(),
    simulationSource: 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI',
    confirmationTimeoutMs: timeout,
    confirmationPollIntervalMs: 1,
  }) as unknown as ConfirmationClient;
  soroban.server = {
    getTransaction: async () => {
      const response = responses[Math.min(index++, responses.length - 1)];
      if (response instanceof Error) throw response;
      return response;
    },
  };
  return soroban;
};

describe('Soroban confirmation polling', () => {
  it('continues past not-found and transient RPC errors until the accepted transaction is indexed', async () => {
    const result = await client([
      { status: rpc.Api.GetTransactionStatus.NOT_FOUND },
      new Error('temporary RPC gateway error'),
      { status: rpc.Api.GetTransactionStatus.SUCCESS },
    ]).waitForConfirmation('a'.repeat(64));

    expect(result).toMatchObject({ hash: 'a'.repeat(64), status: 'success' });
  });

  it('reports an on-chain failure immediately', async () => {
    await expect(client([{ status: rpc.Api.GetTransactionStatus.FAILED }]).waitForConfirmation('b'.repeat(64)))
      .rejects.toBeInstanceOf(SpieldRpcError);
  });

  it('keeps the last transient RPC error as timeout context', async () => {
    const transient = new Error('RPC unavailable');
    try {
      await client([transient], 5).waitForConfirmation('c'.repeat(64));
      throw new Error('Expected timeout');
    } catch (error) {
      expect(error).toBeInstanceOf(SpieldRpcError);
      expect((error as SpieldRpcError).cause).toBe(transient);
    }
  });
});
