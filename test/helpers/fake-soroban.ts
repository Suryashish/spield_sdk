import type { SpieldSigner } from '../../src/signer';
import type { TransactionResult } from '../../src/types';

export type RecordedCall = { contract: string; method: string; args: unknown[] };

export class FakeSoroban {
  readonly reads: RecordedCall[] = [];
  readonly writes: RecordedCall[] = [];

  constructor(
    private readonly readResult: (method: string, contract: string, args: unknown[]) => unknown,
    private readonly result: TransactionResult = {
      hash: 'a'.repeat(64),
      status: 'success',
      explorerUrl: 'https://example.test/tx/test',
    },
  ) {}

  async read<T>(contract: string, method: string, args: unknown[] = []): Promise<T> {
    this.reads.push({ contract, method, args });
    return this.readResult(method, contract, args) as T;
  }

  async write(contract: string, method: string, args: unknown[] = [], _signer?: SpieldSigner): Promise<TransactionResult> {
    this.writes.push({ contract, method, args });
    return this.result;
  }
}

export const testSigner = (address = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI'): SpieldSigner => ({
  getAddress: async () => address,
  signTransaction: async (xdr) => ({ signedTxXdr: xdr }),
});
