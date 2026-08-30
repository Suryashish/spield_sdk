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
  confirmationTimeoutMs?: number;
  confirmationPollIntervalMs?: number;
};

export const DEFAULT_SIMULATION_SOURCE = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
/** Testnet RPC can index an accepted transaction noticeably after ledger close. */
export const DEFAULT_CONFIRMATION_TIMEOUT_MS = 120_000;
export const DEFAULT_CONFIRMATION_POLL_INTERVAL_MS = 1_000;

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

  /**
   * **Simulate a value-moving entry point AS `invoker`, and return what it would actually pay.**
   *
   * The `quote_*` views cannot synchronize SR — a view may not write — so they price on SR's stored
   * high-water rate, which lags whenever nothing has synced since the last mutation. The real entry
   * points *do* synchronize (`FINAL_CHECK.md` V2-01), so a quote can OVER-state a sale: derive
   * `minOut` from it and the trade can trip its own slippage bound and revert.
   *
   * Simulating the real function runs the same synchronized code the submission will. Nothing is
   * signed and nothing is sent.
   *
   * Unlike {@link read}, this simulates as the **user** rather than the shared simulation source,
   * because the result depends on their balances.
   *
   * Returns `null` whenever the simulation cannot run — an unaffordable size, a route the pool
   * cannot fill, a deployment predating the entry point — so callers fall back to the quote instead
   * of failing the trade.
   */
  async simulateAs(
    invoker: string,
    contractId: string,
    method: string,
    args: xdr.ScVal[] = [],
  ): Promise<bigint | null> {
    try {
      const tx = new TransactionBuilder(new Account(invoker, '0'), {
        fee: BASE_FEE,
        networkPassphrase: this.context.network.networkPassphrase,
      })
        .addOperation(new Contract(contractId).call(method, ...args))
        .setTimeout(30)
        .build();
      const sim = await this.server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) return null;
      const retval = sim.result?.retval;
      if (!retval) return null;
      const native = scValToNative(retval);
      return typeof native === 'bigint' ? native : BigInt(String(native));
    } catch {
      return null;
    }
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
      throw new SpieldContractError(parseContractError(sim.error, method, this.context.network), sim.error);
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

    return this.waitForConfirmation(sent.hash);
  }

  private async waitForConfirmation(hash: string): Promise<TransactionResult> {
    const timeoutMs = positiveMs(this.context.confirmationTimeoutMs, DEFAULT_CONFIRMATION_TIMEOUT_MS);
    const pollIntervalMs = positiveMs(this.context.confirmationPollIntervalMs, DEFAULT_CONFIRMATION_POLL_INTERVAL_MS);
    const deadline = Date.now() + timeoutMs;
    let lastRpcError: unknown;

    do {
      try {
        const result = await this.server.getTransaction(hash);
        if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          return { hash, status: 'success', explorerUrl: explorerTx(this.context.network, hash) };
        }
        if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
          throw new SpieldRpcError(`Transaction failed on-chain: ${hash}`, result);
        }
      } catch (err) {
        if (err instanceof SpieldRpcError) throw err;
        // A transient getTransaction failure must not make an accepted transaction
        // look failed. Keep waiting and surface its diagnostic only if we exhaust
        // the confirmation window.
        lastRpcError = err;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(pollIntervalMs, remaining));
    } while (Date.now() <= deadline);

    throw new SpieldRpcError(
      `Timed out waiting ${timeoutMs}ms for transaction confirmation: ${hash}. The transaction was submitted and may still settle; check the explorer before resubmitting.`,
      lastRpcError,
    );
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const positiveMs = (value: number | undefined, fallback: number) =>
  Number.isFinite(value) && (value ?? 0) > 0 ? Math.floor(value!) : fallback;

/**
 * Spield contract error codes, from `contracts/shared/src/errors.rs`. The RPC surfaces these as
 * `Error(Contract, #N)`, which is otherwise opaque to callers.
 */
const CONTRACT_ERRORS: Record<number, string> = {
  1: 'The contract is already initialized.',
  2: 'The contract is not initialized yet.',
  3: 'The caller is not authorized for this operation.',
  4: 'The protocol is currently paused.',
  5: 'Amount must be greater than zero.',
  6: 'The operation overflowed.',
  11: 'The token does not use the 7 decimals the protocol is calibrated for.',
  22: 'PT can only be redeemed at or after maturity.',
  23: 'Insufficient balance for this operation.',
  24: 'The operation would break the solvency invariant and was refused.',
  40: 'Blend reported a rate outside the configured sanity bound.',
  41: 'The strategy holds no Blend position for this asset.',
  42: 'Blend returned less underlying than required. Try a smaller amount.',
  60: 'That vault receipt does not exist.',
  61: 'The caller does not own that vault receipt.',
  62: 'The vault has not matured yet.',
  63: 'That vault receipt has already been redeemed.',
  64: 'The vault lacks the spare PT to back a coupon for this deposit.',
  65: 'The quoted fixed rate is outside the allowed range.',
  66: 'The vault series has expired; deposits are closed.',
  80: 'Not enough market liquidity for this trade.',
  81: 'The output fell below your slippage floor and the trade was reverted.',
  82: 'The market has expired; PT now redeems at face value instead of trading.',
  83: 'You do not hold that many LP shares.',
  84: 'Liquidity must be added in the pool\'s current PT/SR proportion.',
  100: 'The spender allowance is smaller than the amount being moved.',
  101: 'The series has expired; this operation is only valid before expiry.',
  102: 'This operation is only valid at or after the series expiry.',
  103: 'The caller is not the contract permitted to drive this entrypoint.',
  105: 'The output fell below your minimum and the transaction was reverted.',
  106: 'The amount rounds to zero at the current exchange rate. Use a larger amount.',
  107: 'The deposit would exceed the SR deposit cap. Check the remaining headroom.',
};

/**
 * Resolve a simulation failure to a human message.
 *
 * Contract error codes are per-contract, not global: `#13` from the USDC SAC means "trustline
 * missing", while `#13` is not even defined in Spield's own enum. So the root-cause contract is
 * identified first, and CONTRACT_ERRORS is applied only when a Spield contract raised the error.
 */
const parseContractError = (raw: string, method: string, network: SpieldNetworkConfig): string => {
  const text = raw || '';

  // The deepest failing diagnostic event names the contract that actually reverted, and for the
  // built-in SACs it carries a plain-English reason the codes do not.
  const events = [...text.matchAll(
    /contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #(\d+)\)\], data:(?:"([^"]*)"|\[)/g,
  )];
  const root = events.at(-1);
  const rootContract = root?.[1];
  const rootCode = root ? Number(root[2]) : undefined;
  const rootMessage = root?.[3];

  const assetOf = (id?: string) =>
    id === network.contracts.usdc ? 'USDC' : id === network.contracts.pt ? 'PT' : undefined;

  if (/trustline entry is missing/.test(text)) {
    const asset = assetOf(rootContract) ?? assetOf(/contract:(C[A-Z2-7]{55})[^\n]*trustline entry is missing/.exec(text)?.[1]);
    if (asset === 'PT') {
      return 'The wallet needs a PT trustline before it can hold PT. Call tokens.ensurePtTrustline().';
    }
    if (asset === 'USDC') {
      return 'The wallet needs a USDC trustline (and a USDC balance) for this transaction.';
    }
    return 'The wallet is missing a required asset trustline for this transaction.';
  }

  const isSpieldContract =
    !!rootContract &&
    (['sr', 'strategy', 'yieldEngine', 'market', 'vault', 'router'] as const)
      .some((key) => network.contracts[key] === rootContract);

  if (rootCode !== undefined && isSpieldContract) {
    const mapped = CONTRACT_ERRORS[rootCode];
    if (mapped) return mapped;
    return `${method} failed with Spield contract error #${rootCode}.`;
  }

  // A foreign contract (a SAC, Blend) reverted. Prefer its own words over a misread code.
  if (rootMessage) return `${method} failed: ${rootMessage}`;

  const code = /Error\(Contract, #(\d+)\)/.exec(text);
  if (code) return `${method} failed with contract error #${code[1]}.`;
  return `${method} simulation failed: ${text.slice(0, 200)}`;
};
