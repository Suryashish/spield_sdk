/**
 * Why an action failed, for code to branch on (the message is for people). Every SDK error carries
 * one: specific throw sites set it, and each class falls back to a general default.
 */
export type SpieldErrorReason =
  // Input and wallet holdings
  | 'invalid_input'          // a malformed amount, address, slippage or argument
  | 'insufficient_balance'   // the wallet lacks the asset, PT or YT the action spends
  | 'nothing_to_redeem'      // no PT (or pair, or receipt) to redeem right now
  | 'nothing_to_claim'       // no yield has accrued
  // Market and series state
  | 'no_liquidity'           // the pool cannot fill that size
  | 'slippage'               // a minimum above the current price, or the price moved past the limit
  | 'series_matured'         // trading is closed: redeem and claim instead
  | 'cap_reached'            // the series deposit cap is full
  | 'paused'                 // a contract is paused, or the series is not accepting this right now
  | 'nav_stale'              // USTRY: the NAV feed is too old for actions that mint
  | 'not_finalized'          // USTRY: matured but not finalized yet (needs a NAV sample or the grace period)
  | 'vault_unavailable'      // the fixed-rate vault is not taking deposits (loss, rate guard, capacity)
  // Wallet and signing
  | 'no_signer'              // no signer was configured or passed
  | 'wallet_rejected'        // the user declined in the wallet
  | 'wallet_error'           // the wallet failed (locked, unavailable, an unusable response)
  | 'wallet_not_installed'   // the chosen browser wallet is not installed
  | 'wrong_network'          // the wallet is on another network
  | 'wrong_account'          // the wallet signed with another account
  | 'browser_required'       // a browser-only call ran without a page
  | 'trustline_missing'      // the wallet lacks a trustline the transaction needs
  | 'unfunded_account'       // the account does not exist on chain yet (fund it with Friendbot on Testnet)
  // Network
  | 'rpc_unavailable'        // the RPC or Horizon failed, refused or answered with something unexpected
  | 'rpc_timeout'            // the RPC did not answer in time
  | 'timing_race'            // the ledger changed between simulation and submission: run it again
  | 'unconfirmed'            // submitted, but the outcome is unknown: check the explorer before resubmitting
  | 'submit_failed'          // the network rejected the transaction (bad sequence, fee, reserve or auth)
  | 'contract_reverted'      // any other contract failure (see `contractCode`)
  // Setup
  | 'unknown_series'         // no series with that id
  | 'bad_config'             // invalid client, network or series configuration
  | 'partial_action';        // a multi-step action stopped after an earlier step confirmed

const RETRYABLE: ReadonlySet<SpieldErrorReason> = new Set(['rpc_unavailable', 'rpc_timeout', 'timing_race']);

export class SpieldSdkError extends Error {
  /** Why it failed, for code to branch on. */
  readonly reason: SpieldErrorReason;

  constructor(
    message: string,
    readonly code: string,
    readonly cause?: unknown,
    reason: SpieldErrorReason = 'invalid_input',
  ) {
    super(message);
    this.name = 'SpieldSdkError';
    this.reason = reason;
  }

  /** True when running the same action again, unchanged, may succeed (network trouble, a timing race). */
  get retryable(): boolean {
    return RETRYABLE.has(this.reason);
  }
}

export class SpieldValidationError extends SpieldSdkError {
  constructor(message: string, cause?: unknown, reason: SpieldErrorReason = 'invalid_input') {
    super(message, 'validation_error', cause, reason);
    this.name = 'SpieldValidationError';
  }
}

export class SpieldSignerError extends SpieldSdkError {
  constructor(message: string, cause?: unknown, reason: SpieldErrorReason = 'wallet_error') {
    super(message, 'signer_error', cause, reason);
    this.name = 'SpieldSignerError';
  }
}

export class SpieldRpcError extends SpieldSdkError {
  constructor(message: string, cause?: unknown, reason: SpieldErrorReason = 'rpc_unavailable') {
    super(message, 'rpc_error', cause, reason);
    this.name = 'SpieldRpcError';
  }
}

export class SpieldContractError extends SpieldSdkError {
  /** The contract's own error number (`Error(Contract, #107)` is 107), when the failure carried one. */
  readonly contractCode?: number;
  /** The contract that raised it (C...), when known. */
  readonly contract?: string;

  constructor(
    message: string,
    cause?: unknown,
    reason: SpieldErrorReason = 'contract_reverted',
    detail: { contractCode?: number; contract?: string } = {},
  ) {
    super(message, 'contract_error', cause, reason);
    this.name = 'SpieldContractError';
    this.contractCode = detail.contractCode;
    this.contract = detail.contract;
  }
}

/**
 * A multi-step action stopped part way. `completedSteps` already confirmed on chain (for example
 * the wrap of a two-step YT buy), so do not blindly retry the whole action: read the position first.
 * `cause` is the error of the step that failed; `failedReason` is its reason.
 */
export class SpieldPartialActionError extends SpieldSdkError {
  constructor(
    message: string,
    readonly failedStep: string,
    readonly completedSteps: { hash: string; explorerUrl: string }[],
    cause?: unknown,
  ) {
    super(message, 'partial_action', cause, 'partial_action');
    this.name = 'SpieldPartialActionError';
  }

  /** The reason of the step that failed. */
  get failedReason(): SpieldErrorReason | undefined {
    return this.cause instanceof SpieldSdkError ? this.cause.reason : undefined;
  }
}

export class SpieldConfigurationError extends SpieldSdkError {
  constructor(message: string, cause?: unknown, reason: SpieldErrorReason = 'bad_config') {
    super(message, 'configuration_error', cause, reason);
    this.name = 'SpieldConfigurationError';
  }
}
