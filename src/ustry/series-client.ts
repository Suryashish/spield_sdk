import { assertNonNegativeAmount, assertPositiveAmount, tokenAmount } from '../amount';
import type { UstrySeriesConfig } from '../config';
import { SpieldValidationError } from '../errors';
import { signerAddress } from '../internal';
import type { SpieldSigner } from '../signer';
import { addr, i128, toBig, toNum, u32, type SorobanClient } from '../soroban';
import type { TokenAmount, TransactionResult } from '../types';
import { USTRY_FACTOR_SCALE, USTRY_PRICE_SCALE } from './math';

/** Which claim token a call refers to. These are the `kind` values on-chain (ustry-series lib.rs:531). */
export type UstryClaimKind = 'receipt' | 'pt' | 'yt';
const CLAIM_KIND: Record<UstryClaimKind, number> = { receipt: 0, pt: 1, yt: 2 };

export type UstryObservation = {
  /** USD per USTRY, 8 decimals. */
  price: bigint;
  /** Unix seconds. */
  timestamp: number;
};

/** The series' stored state. PT and YT are USD face (7 decimals); receipts and backing are USTRY. */
export type UstryState = {
  totalYt: TokenAmount;
  /** Highest NAV accepted so far, 8 decimals. */
  highWater: bigint;
  /** `FACTOR_SCALE * 1e8 / highWater`: USTRY per unit of face is `factor / FACTOR_SCALE`. It only ever falls. */
  factor: bigint;
  lastObservation: UstryObservation;
  anchor: UstryObservation;
  finalized: boolean;
  /** Unsplit deposits, in USTRY. */
  receipts: TokenAmount;
  /** Outstanding PT face. */
  face: TokenAmount;
  /** USTRY backing PT and YT. */
  backing: TokenAmount;
};

export type UstrySeriesChainConfig = {
  paused: boolean;
  asset: string;
  oracle: string;
  /** Unix seconds. */
  expiry: number;
  /** Oldest NAV (seconds) accepted for new deposits. */
  maxAge: number;
  /** After expiry, finalization stops waiting for a NAV sample after this many seconds. */
  grace: number;
  maxAprBps: number;
  /**
   * The cap on plain `deposit`, in USTRY. On a series that has a split cap (`splitCap` is not
   * `null`) it limits unsplit receipts only: a plain deposit needs `receipts + amount <= cap`.
   * On an older series (`splitCap` is `null`) it is the one cap over `receipts + backing`, and
   * `split`, `deposit_split` and YT buys count against it as well.
   */
  cap: TokenAmount;
  /**
   * The cap on minting PT and YT, in USTRY: `split`, `deposit_split` and every YT buy (which mints
   * through `deposit_split`) need `backing + amount <= splitCap`. `null` for an older series that
   * has no `split_cap` view; those use the single `cap` over `receipts + backing`.
   */
  splitCap: TokenAmount | null;
  tokens: { receipt: string; pt: string; yt: string } | null;
};

export type UstrySeriesStatus = {
  state: UstryState;
  oracleOk: boolean;
  /** The newest NAV is inside `maxAge`. */
  fresh: boolean;
  /** Exactly what `split` checks: fresh, non-drawdown NAV, unpaused, before expiry. */
  entryOpen: boolean;
  boundarySeen: boolean;
  /** `finalize()` would succeed now. */
  finalizable: boolean;
  /** The stored state already includes every published NAV sample. */
  synced: boolean;
};

export type UstryHolding = {
  receipt: TokenAmount;
  pt: TokenAmount;
  yt: TokenAmount;
  /** The factor this holding last settled yield at. `0n` until the first settle. */
  factor: bigint;
  /** Yield already credited, claimable with `claimYield`. */
  accrued: TokenAmount;
};

/**
 * Whether a failed read means "this contract has no such function" (an older WASM), as opposed to
 * any other failure. The host reports a call to an export the module lacks as `Error(WasmVm,
 * MissingValue)`, with an "invoking unknown export" diagnostic. The message and the raw cause are
 * both checked, because the SDK rewrites the message and keeps the raw simulation text as `cause`.
 */
export const isMissingFunction = (err: unknown): boolean => {
  const pattern = /WasmVm, MissingValue|invoking unknown export|non-existent contract function/i;
  const text = (v: unknown) => (typeof v === 'string' ? v : v instanceof Error ? v.message : '');
  return pattern.test(text(err)) || pattern.test(text((err as { cause?: unknown } | null)?.cause));
};

const parseState = (raw: any, decimals: number): UstryState => ({
  totalYt: tokenAmount(toBig(raw.total_yt), 'YT', decimals),
  highWater: toBig(raw.high_water),
  factor: toBig(raw.factor),
  lastObservation: { price: toBig(raw.last_observation?.price), timestamp: toNum(raw.last_observation?.timestamp) },
  anchor: { price: toBig(raw.anchor?.price), timestamp: toNum(raw.anchor?.timestamp) },
  finalized: Boolean(raw.finalized),
  receipts: tokenAmount(toBig(raw.receipts), 'USTRY', decimals),
  face: tokenAmount(toBig(raw.face), 'PT', decimals),
  backing: tokenAmount(toBig(raw.backing), 'USTRY', decimals),
});

/**
 * Yield a holding can claim right now: what is already credited, plus what the factor has fallen
 * by since it last settled. Mirrors `settle` + `claim_yield` (ustry-series lib.rs:863, 507).
 */
/**
 * Whether a `sync()` now would change what anyone is paid: the series is behind its feed, not
 * finalized, and folding moves the factor. `synced` is also false when only the last observation
 * moved, which changes no payout, so that alone is not worth a signature.
 */
export const syncMovesFactor = (status: Pick<UstrySeriesStatus, 'synced' | 'state'>, stored: Pick<UstryState, 'factor' | 'finalized'>): boolean =>
  !status.synced && !stored.finalized && !status.state.finalized && status.state.factor !== stored.factor;

export const claimableYield = (holding: UstryHolding, state: Pick<UstryState, 'factor'>): bigint => {
  const { factor: settledAt, yt, accrued } = holding;
  const fresh =
    settledAt !== 0n && state.factor < settledAt ? (yt.raw * (settledAt - state.factor)) / USTRY_FACTOR_SCALE : 0n;
  return accrued.raw + fresh;
};

/** Price as a number: USD per USTRY. */
export const navPriceUsd = (price: bigint): number => Number(price) / Number(USTRY_PRICE_SCALE);

/**
 * Client for one `spield-ustry-series` contract: deposits, splits, redemptions and yield claims.
 *
 * Amounts are the contract's own units: USTRY for receipts, deposits and payouts; PT and YT are USD
 * face (7 decimals), not USTRY. There is no automatic trustline. Admin, governance and oracle
 * methods are deliberately absent.
 */
export class UstrySeriesClient {
  private readonly decimals: number;

  constructor(
    private readonly config: UstrySeriesConfig,
    private readonly soroban: SorobanClient,
    private readonly signer?: SpieldSigner,
  ) {
    this.decimals = config.decimals ?? 7;
  }

  private get contract() {
    return this.config.contracts.series;
  }

  // ------------------------------------------------------------------ reads

  async getConfig(): Promise<UstrySeriesChainConfig> {
    // `split_cap` does not exist on older series: only that failure means "single-cap series".
    // Any other error (an RPC outage, a paused RPC) must surface, not be mistaken for an old series.
    const [raw, rawSplit] = await Promise.all([
      this.soroban.read<any>(this.contract, 'config'),
      this.soroban.read<unknown>(this.contract, 'split_cap').catch((err: unknown) => {
        if (isMissingFunction(err)) return null;
        throw err;
      }),
    ]);
    const tokens = (raw.tokens ?? []) as string[];
    return {
      paused: Boolean(raw.paused),
      asset: String(raw.asset),
      oracle: String(raw.oracle),
      expiry: toNum(raw.expiry),
      maxAge: toNum(raw.max_age),
      grace: toNum(raw.grace),
      maxAprBps: Number(raw.max_apr_bps),
      cap: tokenAmount(toBig(raw.cap), 'USTRY', this.decimals),
      splitCap: rawSplit === null || rawSplit === undefined ? null : tokenAmount(toBig(rawSplit), 'USTRY', this.decimals),
      tokens: tokens.length === 3 ? { receipt: tokens[0], pt: tokens[1], yt: tokens[2] } : null,
    };
  }

  /** The stored state, as `redeem` and `claim_yield` see it. */
  async getState(): Promise<UstryState> {
    return parseState(await this.soroban.read<any>(this.contract, 'state'), this.decimals);
  }

  /** What the next call would see, including any NAV sample not yet folded in. One read. */
  async getStatus(): Promise<UstrySeriesStatus> {
    const raw = await this.soroban.read<any>(this.contract, 'status');
    return {
      state: parseState(raw.state, this.decimals),
      oracleOk: Boolean(raw.oracle_ok),
      fresh: Boolean(raw.fresh),
      entryOpen: Boolean(raw.entry_open),
      boundarySeen: Boolean(raw.boundary_seen),
      finalizable: Boolean(raw.finalizable),
      synced: raw.synced === undefined ? true : Boolean(raw.synced),
    };
  }

  async getHolding(owner: string): Promise<UstryHolding> {
    const raw = await this.soroban.read<any>(this.contract, 'balance', [addr(owner)]);
    return {
      receipt: tokenAmount(toBig(raw?.receipt), 'sUSTRY', this.decimals),
      pt: tokenAmount(toBig(raw?.pt), 'PT', this.decimals),
      yt: tokenAmount(toBig(raw?.yt), 'YT', this.decimals),
      factor: toBig(raw?.factor),
      accrued: tokenAmount(toBig(raw?.accrued), 'USTRY', this.decimals),
    };
  }

  async getClaimBalance(owner: string, kind: UstryClaimKind): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, 'claim_balance', [addr(owner), u32(CLAIM_KIND[kind])]);
    return tokenAmount(toBig(raw), kind === 'receipt' ? 'sUSTRY' : kind.toUpperCase(), this.decimals);
  }

  async getClaimSupply(kind: UstryClaimKind): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, 'claim_supply', [u32(CLAIM_KIND[kind])]);
    return tokenAmount(toBig(raw), kind === 'receipt' ? 'sUSTRY' : kind.toUpperCase(), this.decimals);
  }

  /**
   * Yield a raw `claimYield()` call pays right now for `owner`, in USTRY: the stored state's basis, with
   * no sync first. It is lower than `getClaimableYieldAfterSync` while the series is behind its feed.
   */
  async getClaimableYield(owner: string): Promise<TokenAmount> {
    const [holding, state] = await Promise.all([this.getHolding(owner), this.getState()]);
    return tokenAmount(claimableYield(holding, state), 'USTRY', this.decimals);
  }

  /**
   * Yield `owner` can collect after a `sync()`, in USTRY: the basis of `getStatus().state`, which
   * already folds in every published NAV sample. The high-level `series.claimYield()` syncs first, so
   * this is what it pays. Equals `getClaimableYield` when the series is synced or finalized.
   */
  async getClaimableYieldAfterSync(owner: string): Promise<TokenAmount> {
    const [holding, status] = await Promise.all([this.getHolding(owner), this.getStatus()]);
    return tokenAmount(claimableYield(holding, status.state), 'USTRY', this.decimals);
  }

  /** USD value of `amount` USTRY at the newest fresh NAV. Reverts (so rejects) when the NAV is stale. */
  async getValueUsd(amount: string | number | bigint): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.contract, 'value_usd', [
      i128(assertNonNegativeAmount(amount, this.decimals)),
    ]);
    return tokenAmount(toBig(raw), 'USD', this.decimals);
  }

  /** USTRY the wallet holds. Rejects when the wallet has no USTRY trustline (the asset contract refuses). */
  async getAssetBalance(owner: string): Promise<TokenAmount> {
    const raw = await this.soroban.read(this.config.contracts.asset, 'balance', [addr(owner)]);
    return tokenAmount(toBig(raw), 'USTRY', this.decimals);
  }

  /** USTRY the series contract holds. Below `receipts + backing` means an issuer clawback froze payouts. */
  async getCustody(): Promise<TokenAmount> {
    return this.getAssetBalance(this.contract);
  }

  // ------------------------------------------------------------------ writes

  private async call(
    method: string,
    args: Parameters<SorobanClient['write']>[2],
    signer?: SpieldSigner,
  ): Promise<TransactionResult> {
    return this.soroban.write(this.contract, method, args, signer ?? this.signer);
  }

  /**
   * Deposit USTRY and mint PT + YT in one transaction. Needs a fresh NAV (see `getStatus().entryOpen`).
   * `minFace` is the least PT/YT face you accept; the face is `amount * FACTOR_SCALE / factor`.
   */
  async depositSplit(input: {
    amount: string | number | bigint;
    minFace?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const amount = assertPositiveAmount(input.amount, this.decimals);
    const minFace = input.minFace === undefined ? 0n : assertNonNegativeAmount(input.minFace, this.decimals);
    return this.call('deposit_split', [addr(owner), i128(amount), i128(minFace)], signer);
  }

  /** Turn deposited receipts (sUSTRY) into PT + YT. Needs a fresh NAV. */
  async split(input: {
    amount: string | number | bigint;
    minFace?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const amount = assertPositiveAmount(input.amount, this.decimals);
    const minFace = input.minFace === undefined ? 0n : assertNonNegativeAmount(input.minFace, this.decimals);
    return this.call('split', [addr(owner), i128(amount), i128(minFace)], signer);
  }

  /** Withdraw unsplit receipts for the same amount of USTRY. Needs no NAV and works at any time. */
  async withdrawReceipts(input: { amount: string | number | bigint; signer?: SpieldSigner }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const amount = assertPositiveAmount(input.amount, this.decimals);
    return this.call('withdraw_receipts', [addr(owner), i128(amount)], signer);
  }

  /**
   * Burn `face` of PT for USTRY. Before finalization it burns the same face of YT too (a combine);
   * after, PT alone. Pays `face * factor / FACTOR_SCALE`. Never reads the NAV feed.
   */
  async redeem(input: {
    face: string | number | bigint;
    minTokens?: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const face = assertPositiveAmount(input.face, this.decimals);
    const minTokens = input.minTokens === undefined ? 0n : assertNonNegativeAmount(input.minTokens, this.decimals);
    return this.call('redeem', [addr(owner), i128(face), i128(minTokens)], signer);
  }

  /** Pay out the YT yield credited so far, in USTRY. Never reads the NAV feed. */
  async claimYield(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    return this.call('claim_yield', [addr(owner)], signer);
  }

  /**
   * Move receipts, PT or YT to another address. The series only lets its bound token contracts move
   * claims, so this calls the token's SEP-41 `transfer` (the series' `transfer_claim` is not callable
   * by a wallet).
   *
   * Two safeguards:
   * - A recipient that is one of this series' own contracts (series, market, oracle, receipt, PT, YT
   *   or the USTRY asset) is refused with `SpieldValidationError` (`reason: 'invalid_input'`). Claims
   *   sent to those addresses cannot be recovered.
   * - For `kind: 'yt'`, when folding the NAV feed would move the factor (`syncMovesFactor`: behind,
   *   not finalized, and a different factor), `sync()` runs first as its own transaction. Without it the sender would hand
   *   the receiver yield that is published but not yet folded in. The call then needs two signatures
   *   and returns the transfer's result.
   */
  async transferClaim(input: {
    kind: UstryClaimKind;
    to: string;
    amount: string | number | bigint;
    signer?: SpieldSigner;
  }): Promise<TransactionResult> {
    const signer = input.signer ?? this.signer;
    const owner = await signerAddress(signer);
    const amount = assertPositiveAmount(input.amount, this.decimals);
    const own = this.config.contracts;
    const contracts: [string | undefined, string][] = [
      [own.series, 'the series contract'],
      [own.market, 'the market contract'],
      [own.oracle, 'the NAV oracle contract'],
      [own.receipt, 'the receipt token contract'],
      [own.pt, 'the PT token contract'],
      [own.yt, 'the YT token contract'],
      [own.asset, 'the USTRY asset contract'],
    ];
    const hit = contracts.find(([address]) => address !== undefined && address === input.to);
    if (hit) {
      throw new SpieldValidationError(
        `Cannot send ${input.kind === 'receipt' ? 'receipts' : input.kind.toUpperCase()} to ${hit[1]} (${input.to}): tokens sent there cannot be recovered. Use a wallet address.`,
        undefined,
        'invalid_input',
      );
    }
    if (input.kind === 'yt') {
      const [status, stored] = await Promise.all([this.getStatus(), this.getState()]);
      if (syncMovesFactor(status, stored)) await this.sync({ signer });
    }
    const token = own[input.kind];
    return this.soroban.write(token, 'transfer', [addr(owner), addr(input.to), i128(amount)], signer);
  }

  /**
   * Freeze the PT/YT allocation once the series has expired. Permissionless: it needs a NAV sample
   * after expiry, or the grace period to have passed (then it never calls the feed).
   */
  async finalize(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    return this.call('finalize', [], input.signer);
  }

  /** Permissionless: fold any published NAV into the stored state. Never reverts on a bad feed. */
  async sync(input: { signer?: SpieldSigner } = {}): Promise<TransactionResult> {
    return this.call('sync', [], input.signer);
  }
}
