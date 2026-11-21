import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  StrKey,
  xdr,
} from '@stellar/stellar-sdk';
import { STELLAR_NETWORK_PASSPHRASES, explorerTx, type SpieldNetwork, type SpieldNetworkConfig } from './config';
import { errorText, signerAddress, walletFailureReason } from './internal';
import { PREVIEW_SIGNER } from './series/preview-marker';
import { blendClassifier, type ContractFailure, type ContractFailureClassifier } from './error-reasons';
import { SpieldConfigurationError, SpieldContractError, SpieldRpcError, SpieldSdkError, SpieldSignerError } from './errors';
import type { SpieldSigner } from './signer';
import type { TransactionResult } from './types';

/** Turns a raw simulation error into a plain-English message for the contracts a series uses. */
export type ContractErrorResolver = (raw: string, method: string) => string;

export type SorobanContext = {
  network: SpieldNetwork;
  /** Defaults to the shared Spield (Blend stack) enum when `network` carries Blend contracts. */
  resolveError?: ContractErrorResolver;
  signer?: SpieldSigner;
  simulationSource: string;
  confirmationTimeoutMs?: number;
  confirmationPollIntervalMs?: number;
  /** Deadline for each RPC call (simulate, submit, account and ledger reads). Defaults to 30 seconds. */
  rpcTimeoutMs?: number;
  /** Maps a contract failure to an error reason. Defaults to the Blend-stack tables. */
  classifyError?: ContractFailureClassifier;
  /**
   * Inclusion fee in stroops for writes, on top of the resource fee simulation sets. `'auto'` (the
   * default) offers the 90th percentile of recent Soroban inclusion fees (`getFeeStats`), at least
   * 100 and at most `maxInclusionFee`. A number is used as given.
   */
  inclusionFee?: number | 'auto';
  /** Cap for the `'auto'` inclusion fee, in stroops. Defaults to 1,000,000 (0.1 XLM). */
  maxInclusionFee?: number;
  /**
   * Most RPC requests in flight at once to this RPC URL, shared by every client in the process.
   * Public mainnet RPCs rate-limit bursts (HTTP 429). Defaults to 4.
   */
  rpcConcurrency?: number;
};

export const DEFAULT_RPC_CONCURRENCY = 4;
/** Waits before retrying a request the RPC refused with 429 or 503 (it was not processed). */
const RATE_LIMIT_DELAYS_MS = [1_000, 2_000, 4_000];
const MAX_RETRY_AFTER_MS = 10_000;

/** One queue per RPC URL, so every series client in the process shares the RPC's limit. */
const limiters = new Map<string, { active: number; waiting: (() => void)[] }>();

async function withSlot<T>(url: string, concurrency: number, work: () => Promise<T>): Promise<T> {
  let lane = limiters.get(url);
  if (!lane) {
    lane = { active: 0, waiting: [] };
    limiters.set(url, lane);
  }
  if (lane.active >= concurrency) await new Promise<void>((resolve) => lane!.waiting.push(resolve));
  lane.active += 1;
  try {
    return await work();
  } finally {
    lane.active -= 1;
    lane.waiting.shift()?.();
  }
}

/** HTTP status of a failed RPC request, when the transport exposes one. */
const httpStatus = (err: unknown): number | undefined => {
  const status = (err as { response?: { status?: unknown } })?.response?.status;
  if (typeof status === 'number') return status;
  const m = /status code (\d{3})/.exec(errorText(err));
  return m ? Number(m[1]) : undefined;
};

/** `Retry-After` in ms (seconds form only), capped, or undefined. */
const retryAfterMs = (err: unknown): number | undefined => {
  const headers = (err as { response?: { headers?: Record<string, unknown> & { get?: (k: string) => unknown } } })?.response?.headers;
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  const secs = Number(raw);
  return Number.isFinite(secs) && secs >= 0 ? Math.min(secs * 1000, MAX_RETRY_AFTER_MS) : undefined;
};

/** The protocol minimum inclusion fee, in stroops. */
export const MIN_INCLUSION_FEE = 100;
/** Default cap for the automatic inclusion fee: 0.1 XLM. */
export const DEFAULT_MAX_INCLUSION_FEE = 1_000_000;
/** Offered when fee stats cannot be read: 10x the floor, still a tiny amount (0.0001 XLM). */
const FALLBACK_INCLUSION_FEE = 1_000;
/** Fee stats move slowly; one read covers the writes of the next half minute. */
const FEE_STATS_TTL_MS = 30_000;

const TESTNET_PASSPHRASE = STELLAR_NETWORK_PASSPHRASES.TESTNET;

/** An RPC that accepts the connection and never answers must not hang a call forever. */
export const DEFAULT_RPC_TIMEOUT_MS = 30_000;
export const DEFAULT_SIMULATION_SOURCE = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
/** Testnet RPC can index an accepted transaction noticeably after ledger close. */
export const DEFAULT_CONFIRMATION_TIMEOUT_MS = 120_000;
export const DEFAULT_CONFIRMATION_POLL_INTERVAL_MS = 1_000;

export const createRpcServer = (network: Pick<SpieldNetwork, 'rpcUrl'>) =>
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
  private feeCache?: { fee: string; at: number };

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
      sim = await this.bounded(this.simulateWithRetry(tx), method);
    } catch (err) {
      if (err instanceof TypeError) {
        throw new SpieldContractError(
          `${method} response could not be parsed (SDK/protocol version mismatch): ${err.message}`,
          err,
          'bad_config',
        );
      }
      if (err instanceof SpieldRpcError) throw err;
      throw new SpieldRpcError(`${method}: the RPC at ${this.context.network.rpcUrl} failed: ${errorText(err)}`, err);
    }
    if (rpc.Api.isSimulationError(sim)) {
      const raw = simulationErrorText(sim);
      throw this.contractError(raw, method);
    }
    if (!rpc.Api.isSimulationSuccess(sim) && !(sim as { result?: unknown }).result) {
      throw new SpieldRpcError(`${method}: the RPC at ${this.context.network.rpcUrl} returned an unexpected response.`, sim);
    }
    const retval = sim.result?.retval;
    return (retval ? scValToNative(retval) : undefined) as T;
  }

  /**
   * Reads are idempotent, and public RPC endpoints drop or rate-limit the odd request, so a thrown
   * transport error is retried twice before it is reported. A `TypeError` is an XDR parse failure
   * (SDK older than the network), which retrying cannot fix. A simulation that reports a contract
   * error is a real answer, not a transport failure, and is never retried.
   */
  private async simulateWithRetry(tx: Parameters<rpc.Server['simulateTransaction']>[0]) {
    const delays = [250, 750];
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.rpcCall(() => this.server.simulateTransaction(tx));
      } catch (err) {
        if (err instanceof TypeError || attempt >= delays.length) throw err;
        await sleep(delays[attempt]);
      }
    }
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
      const sim = await this.rpcCall(() => this.server.simulateTransaction(tx));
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
    const walletAddress = await signerAddress(signer);
    // A preview never submits, so it cannot hit the footprint race the wait prevents.
    if (!(signer as { [PREVIEW_SIGNER]?: boolean })[PREVIEW_SIGNER]) await this.waitForNewLedger(walletAddress);
    const contract = new Contract(contractId);
    let sourceAccount: Awaited<ReturnType<rpc.Server['getAccount']>>;
    try {
      sourceAccount = await this.bounded(this.rpcCall(() => this.server.getAccount(walletAddress)), method);
    } catch (err) {
      if (err instanceof SpieldRpcError && /did not answer/.test(err.message)) throw err;
      throw new SpieldRpcError(
        `Could not load account ${walletAddress}. It may not be funded yet${this.context.network.networkPassphrase === TESTNET_PASSPHRASE ? ' (on Testnet, use Friendbot)' : ' (send it at least 1 XLM to create it)'}.`,
        err,
        /not found|404/i.test(errorText(err)) ? 'unfunded_account' : 'rpc_unavailable',
      );
    }
    const built = new TransactionBuilder(sourceAccount, {
      fee: await this.inclusionFee(),
      networkPassphrase: this.context.network.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(300)
      .build();

    let sim: Awaited<ReturnType<rpc.Server['simulateTransaction']>>;
    try {
      sim = await this.bounded(this.rpcCall(() => this.server.simulateTransaction(built)), method);
    } catch (err) {
      if (err instanceof SpieldRpcError) throw err;
      throw new SpieldRpcError(`${method}: the RPC at ${this.context.network.rpcUrl} failed to simulate: ${errorText(err)}`, err);
    }
    if (rpc.Api.isSimulationError(sim)) {
      const raw = simulationErrorText(sim);
      throw this.contractError(raw, method);
    }
    const prepared = rpc.assembleTransaction(built, sim).build();
    const { signedTxXdr } = await signWith(signer!, prepared.toXDR(), {
      networkPassphrase: this.context.network.networkPassphrase,
      address: walletAddress,
    });

    let signed: ReturnType<typeof TransactionBuilder.fromXDR>;
    try {
      if (typeof signedTxXdr !== 'string' || !signedTxXdr) throw new Error('no signed transaction');
      signed = TransactionBuilder.fromXDR(signedTxXdr, this.context.network.networkPassphrase);
    } catch (err) {
      throw new SpieldSignerError(`The wallet returned something that is not a signed transaction (${errorText(err)}).`, err, 'wallet_error');
    }
    let sent: Awaited<ReturnType<rpc.Server['sendTransaction']>>;
    try {
      sent = await this.bounded(this.rpcCall(() => this.server.sendTransaction(signed)), method);
    } catch (err) {
      // The node may have accepted it before the connection failed, so the outcome is unknown:
      // resubmitting blindly could run the action twice.
      throw new SpieldRpcError(
        `Submitting ${method} failed (${errorText(err)}). It may still have reached the network; check the explorer for tx ${signed.hash().toString('hex')} before trying again.`,
        err,
        'unconfirmed',
      );
    }
    if (sent.status === 'ERROR') {
      // The network refused it (bad sequence, fee, auth or reserve): resubmitting the same one cannot work.
      let code = '';
      try {
        code = sent.errorResult?.result().switch().name ?? '';
      } catch {
        // an unreadable result still reports the generic message
      }
      if (code === 'txInsufficientFee') {
        throw new SpieldRpcError(
          `The network rejected the ${method} transaction because its fee was below what the network is charging right now. Nothing happened; try again, or raise the client's inclusionFee.`,
          sent.errorResult,
          'submit_failed',
        );
      }
      throw new SpieldRpcError(`The network rejected the ${method} transaction: ${code || errorText(sent.errorResult, 'no reason given')}.`, sent.errorResult, 'submit_failed');
    }
    if (sent.status === 'TRY_AGAIN_LATER') {
      // The RPC did not accept it, so nothing will settle: safe to retry the action.
      throw new SpieldRpcError(`The RPC is busy and did not accept the ${method} transaction. Nothing was submitted; try again.`, sent, 'rpc_unavailable');
    }
    // PENDING and DUPLICATE both mean the network has the transaction: wait for its result.

    return this.waitForConfirmation(sent.hash, method, walletAddress);
  }

  /**
   * Every RPC request goes through here: at most `rpcConcurrency` in flight per RPC URL, and a
   * request the RPC refused for load (429 Too Many Requests, 503) is retried after a pause. Those
   * statuses mean the request was not processed, so retrying is safe even for sendTransaction (a
   * signed transaction can only ever apply once).
   */
  private async rpcCall<T>(work: () => Promise<T>): Promise<T> {
    const concurrency = Math.max(1, Math.floor(this.context.rpcConcurrency ?? DEFAULT_RPC_CONCURRENCY));
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await withSlot(this.context.network.rpcUrl, concurrency, work);
      } catch (err) {
        const status = httpStatus(err);
        if ((status !== 429 && status !== 503) || attempt >= RATE_LIMIT_DELAYS_MS.length) throw err;
        await sleep(retryAfterMs(err) ?? RATE_LIMIT_DELAYS_MS[attempt] + Math.floor(Math.random() * 250));
      }
    }
  }

  /**
   * The inclusion fee to offer, in stroops, as a string for TransactionBuilder. Mainnet's floor is
   * often above the 100-stroop minimum (200 at every percentile on 2026-11-22), and a transaction
   * offering less waits in the queue until it expires, so `'auto'` follows the network's own recent
   * fees. Never throws: unreadable fee stats fall back to a small fixed fee.
   */
  async inclusionFee(): Promise<string> {
    const fixed = this.context.inclusionFee;
    if (typeof fixed === 'number') {
      if (!Number.isSafeInteger(fixed) || fixed < MIN_INCLUSION_FEE) {
        throw new SpieldConfigurationError(`inclusionFee must be a whole number of stroops, at least ${MIN_INCLUSION_FEE}; got ${fixed}.`);
      }
      return String(fixed);
    }
    const cap = Math.max(MIN_INCLUSION_FEE, positiveMs(this.context.maxInclusionFee, DEFAULT_MAX_INCLUSION_FEE));
    if (this.feeCache && Date.now() - this.feeCache.at < FEE_STATS_TTL_MS) return this.feeCache.fee;
    let fee: number;
    try {
      const stats = await this.bounded(this.rpcCall(() => this.server.getFeeStats()), 'getFeeStats');
      const p90 = Number(stats.sorobanInclusionFee?.p90);
      fee = Number.isFinite(p90) && p90 > 0 ? p90 : FALLBACK_INCLUSION_FEE;
    } catch {
      return String(Math.min(cap, FALLBACK_INCLUSION_FEE));
    }
    const chosen = String(Math.min(cap, Math.max(MIN_INCLUSION_FEE, Math.ceil(fee))));
    this.feeCache = { fee: chosen, at: Date.now() };
    return chosen;
  }

  /**
   * Simulate a write only once a ledger has closed after this account's previous transaction.
   *
   * Spield's YT contract rewrites a holder's interest entry only when the rate has moved since its
   * last update. Simulated in the same ledger as that update, the rate has not moved, so the entry is
   * declared read-only; one ledger later, when the transaction applies, it has, the contract writes
   * it, and the network rejects the transaction for touching storage outside its footprint. Waiting
   * for the next ledger (usually under 5 s, capped at 15 s, and only right after this account's own transaction)
   * makes the simulation see the moved rate and declare the write.
   */
  private async waitForNewLedger(account: string): Promise<void> {
    const last = lastConfirmedLedger.get(account);
    if (last === undefined) return;
    const deadline = Date.now() + NEW_LEDGER_WAIT_MS;
    while (Date.now() < deadline) {
      try {
        if ((await this.bounded(this.rpcCall(() => this.server.getLatestLedger()), 'getLatestLedger')).sequence > last) return;
      } catch {
        return; // RPC trouble surfaces on the real call; never block on this check
      }
      await sleep(1_000);
    }
  }

  /** A contract failure with its plain-English message and machine-readable reason. */
  private contractError(raw: string, method: string, suffix = ''): SpieldContractError {
    const network = this.context.network as Partial<SpieldNetworkConfig>;
    const classify = this.context.classifyError ?? blendClassifier(network.contracts as Record<string, string> | undefined);
    let failure: ContractFailure;
    try {
      failure = classify(raw, method);
    } catch {
      failure = { reason: 'contract_reverted' };
    }
    return new SpieldContractError(`${this.describeError(raw, method)}${suffix}`, raw, failure.reason, failure);
  }

  /** Why a submitted transaction failed, from its diagnostic events, instead of a bare hash. */
  private onChainFailure(result: { diagnosticEventsXdr?: xdr.DiagnosticEvent[] }, method: string, hash: string): SpieldContractError {
    const events = result.diagnosticEventsXdr ?? [];
    const messages = events.map((e) => {
      try {
        const data = scValToNative(e.event().body().v0().data());
        return String(Array.isArray(data) ? data[0] : data);
      } catch {
        return '';
      }
    });
    const tail = ` Only the network fee was charged (tx ${hash}).`;
    if (messages.some((m) => /outside of the footprint/.test(m))) {
      return new SpieldContractError(
        `${method} failed on chain because the ledger changed between its simulation and its submission (a timing race), so nothing happened.${tail} Run it again.`,
        result,
        'timing_race',
      );
    }
    if (messages.some((m) => /exceeded|budget|limit/i.test(m))) {
      return new SpieldContractError(`${method} failed on chain: it ran out of its resource budget.${tail} Try a smaller amount or run it again.`, result);
    }
    const raw = simulationErrorText({ error: 'HostError: transaction failed on chain', events });
    if (raw.includes('Event log')) return this.contractError(raw, method, tail);
    return new SpieldContractError(`${method} failed on chain.${tail} See the explorer for details.`, result);
  }

  /** Every RPC call gets a deadline, so an RPC that accepts the connection and never answers cannot hang a call. */
  private bounded<T>(work: Promise<T>, method: string): Promise<T> {
    const ms = positiveMs(this.context.rpcTimeoutMs, DEFAULT_RPC_TIMEOUT_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new SpieldRpcError(`${method}: the RPC at ${this.context.network.rpcUrl} did not answer within ${Math.round(ms / 1000)} s.`, undefined, 'rpc_timeout')),
        ms,
      );
    });
    work.catch(() => undefined); // settled by the race below; never an unhandled rejection
    return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
  }

  private describeError(raw: string, method: string): string {
    if (this.context.resolveError) return this.context.resolveError(raw, method);
    const network = this.context.network as Partial<SpieldNetworkConfig>;
    if (network.contracts) return parseContractError(raw, method, network as SpieldNetworkConfig);
    return genericContractError(raw, method);
  }

  private async waitForConfirmation(hash: string, method: string, account: string): Promise<TransactionResult> {
    const timeoutMs = positiveMs(this.context.confirmationTimeoutMs, DEFAULT_CONFIRMATION_TIMEOUT_MS);
    const pollIntervalMs = positiveMs(this.context.confirmationPollIntervalMs, DEFAULT_CONFIRMATION_POLL_INTERVAL_MS);
    const deadline = Date.now() + timeoutMs;
    let lastRpcError: unknown;

    do {
      try {
        const result = await this.bounded(this.rpcCall(() => this.server.getTransaction(hash)), 'getTransaction');
        if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          if (result.ledger) lastConfirmedLedger.set(account, result.ledger);
          return { hash, status: 'success', explorerUrl: explorerTx(this.context.network, hash) };
        }
        if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
          if (result.ledger) lastConfirmedLedger.set(account, result.ledger);
          throw this.onChainFailure(result, method, hash);
        }
      } catch (err) {
        if (err instanceof SpieldContractError) throw err; // our own verdict (failed on chain), not RPC trouble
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
      'unconfirmed',
    );
  }
}

/** A wallet that throws (user rejected, extension locked) surfaces as a SpieldSignerError. */
export const signWith = async (
  signer: SpieldSigner,
  xdrText: string,
  opts: { networkPassphrase: string; address: string },
): Promise<{ signedTxXdr: string }> => {
  try {
    return await signer.signTransaction(xdrText, opts);
  } catch (err) {
    if (err instanceof SpieldSdkError) throw err;
    throw new SpieldSignerError(`The wallet did not sign: ${errorText(err, 'it gave no reason')}`, err, walletFailureReason(err));
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ledger in which each account's last transaction (through any client) was applied. */
const lastConfirmedLedger = new Map<string, number>();
const NEW_LEDGER_WAIT_MS = 15_000;

export { errorText } from './internal';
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
  108: 'The vault has recognized a venue loss. New fixed-rate deposits are closed; existing receipts redeem under the loss haircut.',
  109: 'The Blend position is below SR\'s high-water rate, so new exposure is refused until it recovers. Exits still work.',
};

/**
 * The simulation error plus its diagnostic events, in the text form the error parsers read.
 *
 * RPC returns only `HostError: Error(Contract, #13)` in `error`; which contract failed, and its own
 * words ("trustline entry is missing for account"), are in the separate `events` array. Without
 * them a token's #13 (no trustline) is indistinguishable from a Spield contract's #13. Events are
 * listed newest first, like the host's own event log, so the root failure comes last.
 */
export function simulationErrorText(sim: { error: string; events?: unknown }): string {
  const events = Array.isArray(sim.events) ? (sim.events as xdr.DiagnosticEvent[]) : [];
  const lines: string[] = [];
  for (const diagnostic of events) {
    try {
      const event = diagnostic.event();
      const body = event.body().v0();
      const [kind, error] = body.topics();
      if (!kind || !error || kind.switch().name !== 'scvSymbol' || kind.sym().toString() !== 'error') continue;
      if (error.switch().name !== 'scvError' || error.error().switch().name !== 'sceContract') continue;
      const id = event.contractId();
      // `contractId()` is already bytes; no Node `Buffer` (browsers have none, and a ReferenceError
      // here would silently drop every event).
      const contract = id ? StrKey.encodeContract(id as unknown as Parameters<typeof StrKey.encodeContract>[0]) : 'unknown';
      let message = '';
      try {
        const data = scValToNative(body.data());
        const first = Array.isArray(data) ? data[0] : data;
        if (typeof first === 'string' && !HOST_BOILERPLATE.test(first)) message = first;
      } catch {
        // Undecodable data: the code alone still identifies the failure.
      }
      lines.push(`contract:${contract}, topics:[error, Error(Contract, #${error.error().contractCode()})], data:${message ? JSON.stringify(message) : '['}`);
    } catch {
      // A malformed event never hides the original error.
    }
  }
  return lines.length ? `${sim.error}\nEvent log (newest first):\n${lines.reverse().join('\n')}` : sim.error;
}

/** Messages the host adds while unwinding a failure; they say nothing about the cause. */
const HOST_BOILERPLATE = /^(failing with contract error|escalating error to VM trap|contract call failed|VM call trapped)/;

/** Fallback for contracts without a known error enum: prefer the contract's own words. */
export const genericContractError = (raw: string, method: string): string => {
  const text = raw || '';
  if (/trustline entry is missing/.test(text)) {
    return 'The wallet is missing a required asset trustline for this transaction.';
  }
  // The event log is newest first, so the last error event is the root failure.
  const events = [...text.matchAll(/topics:\[error, Error\(Contract, #(\d+)\)\], data:(?:"([^"]*)"|\[)/g)];
  const root = events.at(-1);
  if (root?.[2]) return `${method} failed: ${root[2]}`;
  if (root) return `${method} failed with contract error #${root[1]}.`;
  const code = /Error\(Contract, #(\d+)\)/.exec(text);
  if (code) return `${method} failed with contract error #${code[1]}.`;
  return `${method} simulation failed: ${text.slice(0, 200)}`;
};

/**
 * Resolve a simulation failure to a human message.
 *
 * Contract error codes are per-contract, not global: `#13` from the USDC SAC means "trustline
 * missing", while `#13` is not even defined in Spield's own enum. So the root-cause contract is
 * identified first, and CONTRACT_ERRORS is applied only when a Spield contract raised the error.
 */
export const parseContractError = (raw: string, method: string, network: SpieldNetworkConfig): string => {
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
      return 'The wallet needs a PT trustline before it can hold PT. Call series.ensureTrustlines().';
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
