import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { explorerTx, type SpieldNetworkConfig } from './config';
import { SpieldContractError, SpieldRpcError, SpieldSignerError } from './errors';
import type { SpieldSigner } from './signer';
import type { TransactionResult } from './types';

export type SorobanContext = {
  network: SpieldNetworkConfig;
  signer?: SpieldSigner;
  simulationSource: string;
};

export const DEFAULT_SIMULATION_SOURCE = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';

export const createRpcServer = (network: SpieldNetworkConfig) =>
  new rpc.Server(network.rpcUrl, { allowHttp: network.rpcUrl.startsWith('http://') });

export const i128 = (v: bigint): xdr.ScVal => nativeToScVal(v, { type: 'i128' });
export const u64 = (v: bigint | number): xdr.ScVal => nativeToScVal(BigInt(v), { type: 'u64' });
export const u32 = (v: number): xdr.ScVal => nativeToScVal(v, { type: 'u32' });
export const addr = (a: string): xdr.ScVal => new Address(a).toScVal();

export const toBig = (v: unknown): bigint => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(Math.trunc(v));
  if (typeof v === 'string') return BigInt(v);
  return 0n;
};

export const toNum = (v: unknown): number => Number(toBig(v));

export class SorobanClient {
  readonly server: rpc.Server;

  constructor(private readonly context: SorobanContext) {
    this.server = createRpcServer(context.network);
  }

  async read<T = unknown>(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<T> {
    const contract = new Contract(contractId);
    const account = new Account(this.context.simulationSource, '0');
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.context.network.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    // The Stellar SDK can throw TypeError when deserialising XDR responses
    // from a protocol version newer than the SDK supports ("Bad union switch").
    // Normalise those into SpieldContractError so callers can handle them cleanly.
    let sim: Awaited<ReturnType<typeof this.server.simulateTransaction>>;
    try {
      sim = await this.server.simulateTransaction(tx);
    } catch (err) {
      throw new SpieldContractError(
        `${method} response could not be parsed (SDK/protocol version mismatch): ${
          err instanceof Error ? err.message : String(err)
        }`,
        err,
      );
    }
    if (rpc.Api.isSimulationError(sim)) {
      throw new SpieldContractError(`${method} failed: ${sim.error}`, sim.error);
    }
    const retval = sim.result?.retval;
    return (retval ? scValToNative(retval) : undefined) as T;
  }

  async write(
    contractId: string,
    method: string,
    args: xdr.ScVal[] = [],
    signer = this.context.signer,
  ): Promise<TransactionResult> {
    if (!signer) throw new SpieldSignerError('A signer is required for write transactions.');
    const walletAddress = await signer.getAddress();
    const contract = new Contract(contractId);
    const sourceAccount = await this.server.getAccount(walletAddress);
    const built = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.context.network.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60)
      .build();

    const sim = await this.server.simulateTransaction(built);
    if (rpc.Api.isSimulationError(sim)) {
      throw new SpieldContractError(parseContractError(sim.error, method), sim.error);
    }
    const prepared = rpc.assembleTransaction(built, sim).build();
    const { signedTxXdr } = await signer.signTransaction(prepared.toXDR(), {
      networkPassphrase: this.context.network.networkPassphrase,
      address: walletAddress,
    });

    const signed = TransactionBuilder.fromXDR(signedTxXdr, this.context.network.networkPassphrase);
    const sent = await this.server.sendTransaction(signed);
    if (sent.status === 'ERROR') {
      throw new SpieldRpcError(`Submission failed: ${JSON.stringify(sent.errorResult)}`, sent.errorResult);
    }

    const hash = sent.hash;
    for (let i = 0; i < 30; i += 1) {
      try {
        const result = await this.server.getTransaction(hash);
        if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          return { hash, status: 'success', explorerUrl: explorerTx(this.context.network, hash) };
        }
        if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
          throw new SpieldRpcError(`Transaction failed on-chain: ${hash}`);
        }
      } catch (err) {
        if (err instanceof SpieldRpcError) throw err;
      }
      await sleep(1000);
    }
    throw new SpieldRpcError(`Timed out waiting for transaction confirmation: ${hash}`);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const parseContractError = (raw: string, method: string): string => {
  const text = raw || '';
  const lower = text.toLowerCase();
  if (text.includes('NotMatured')) return 'PT can only be redeemed after maturity.';
  if (lower.includes('trustline') || lower.includes('no trust') || /Error\(Contract, #1[13]\)/.test(text)) {
    return 'The wallet needs PT and YT trustlines before receiving minted tokens.';
  }
  if (lower.includes('insufficient') || /Error\(Contract, #10\)/.test(text)) {
    return 'Insufficient token balance for this transaction.';
  }
  if (lower.includes('paused')) return 'The protocol is currently paused.';
  return `${method} simulation failed: ${text.slice(0, 200)}`;
};
