import { Keypair, nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { testnet } from '../../src/config';
import { SpieldContractError, SpieldRpcError, SpieldSignerError } from '../../src/errors';
import { SorobanClient, errorText, signWith } from '../../src/soroban';

type ConfirmationClient = {
  server: { getTransaction: (hash: string) => Promise<unknown> };
  waitForConfirmation: (hash: string, method?: string, account?: string) => Promise<{ hash: string; status: string }>;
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

  it('reports an on-chain failure immediately, as a contract error, not after the timeout', async () => {
    const started = Date.now();
    const c = client([{ status: rpc.Api.GetTransactionStatus.FAILED }], 60_000);
    await expect(c.waitForConfirmation('b'.repeat(64), 'sell_yt_exact_in', 'G')).rejects.toThrow(
      /sell_yt_exact_in failed on chain\. .*tx b{64}/,
    );
    await expect(c.waitForConfirmation('b'.repeat(64), 'x', 'G')).rejects.toBeInstanceOf(SpieldContractError);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('explains a footprint race (state changed between simulation and submission)', async () => {
    // The event the network emitted for the real failed YT sale on 2026-11-21.
    const event = new xdr.DiagnosticEvent({
      inSuccessfulContractCall: false,
      event: new xdr.ContractEvent({
        ext: new xdr.ExtensionPoint(0),
        contractId: null,
        type: xdr.ContractEventType.diagnostic(),
        body: new xdr.ContractEventBody(0, new xdr.ContractEventV0({
          topics: [nativeToScVal('error', { type: 'symbol' })],
          data: nativeToScVal(['trying to access contract data key outside of the footprint', 'C']),
        })),
      }),
    });
    const failed = { status: rpc.Api.GetTransactionStatus.FAILED, ledger: 7, diagnosticEventsXdr: [event] };
    await expect(client([failed]).waitForConfirmation('d'.repeat(64), 'sell_yt_exact_in', 'G')).rejects.toThrow(
      /ledger changed between its simulation and its submission .*Run it again/,
    );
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

describe('next-ledger guard', () => {
  it("waits for a new ledger before simulating right after the same account's transaction", async () => {
    const account = Keypair.random().publicKey();
    const soroban = new SorobanClient({ network: testnet(), simulationSource: account, confirmationPollIntervalMs: 1 }) as unknown as {
      server: Record<string, unknown>;
      waitForConfirmation: ConfirmationClient['waitForConfirmation'];
      waitForNewLedger: (a: string) => Promise<void>;
    };
    let latest = 100;
    const asked: number[] = [];
    soroban.server = {
      getTransaction: async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS, ledger: 100 }),
      getLatestLedger: async () => {
        asked.push(latest);
        return { sequence: latest++ };
      },
    };
    await soroban.waitForConfirmation('e'.repeat(64), 'claim', account);
    await soroban.waitForNewLedger(account); // ledger 100 was this account's: wait for 101
    expect(asked).toEqual([100, 101]);
    asked.length = 0;
    await soroban.waitForNewLedger(Keypair.random().publicKey()); // another account: no wait
    expect(asked).toEqual([]);
  });
});

describe('error text from wallets', () => {
  it('reads Error, string and plain-object rejections instead of printing [object Object]', async () => {
    expect(errorText(new Error('boom'))).toBe('boom');
    expect(errorText('User declined')).toBe('User declined');
    expect(errorText({ error: 'User declined the request' })).toBe('User declined the request');
    expect(errorText({ error: { message: 'Locked', code: -4 } })).toBe('Locked');
    expect(errorText({ code: 4001 })).toBe('{"code":4001}');
    expect(errorText({}, 'it gave no reason')).toBe('it gave no reason');
    const rejecting = { getAddress: async () => 'G', signTransaction: async () => { throw { error: 'Transaction rejected by user' }; } };
    await expect(signWith(rejecting, 'AAA', { networkPassphrase: 'x', address: 'G' })).rejects.toThrow(
      new SpieldSignerError('The wallet did not sign: Transaction rejected by user'),
    );
  });
});
