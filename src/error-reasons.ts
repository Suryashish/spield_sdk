import type { SpieldErrorReason } from './errors';

/** What a contract failure means for code: the reason, plus the contract and its own error number. */
export type ContractFailure = { reason: SpieldErrorReason; contractCode?: number; contract?: string };

/** Classifies a raw simulation failure (with its diagnostic event log) for one deployment. */
export type ContractFailureClassifier = (raw: string, method: string) => ContractFailure;

/**
 * The root failure in a host error: the deepest failing diagnostic event (the log is newest first,
 * so it is the last one), else the bare `Error(Contract, #N)`.
 */
export const rootFailure = (raw: string): { contract?: string; code?: number; message?: string } => {
  const events = [...(raw || '').matchAll(
    /contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #(\d+)\)\], data:(?:"([^"]*)"|\[)/g,
  )];
  const root = events.at(-1);
  if (root) return { contract: root[1], code: Number(root[2]), message: root[3] };
  const bare = /Error\(Contract, #(\d+)\)/.exec(raw || '');
  return bare ? { code: Number(bare[1]) } : {};
};

/** Stellar Asset Contract (USDC, PT, USTRY) error numbers. */
const SAC: Record<number, SpieldErrorReason> = {
  6: 'unfunded_account', // AccountMissingError
  9: 'insufficient_balance', // AllowanceError
  10: 'insufficient_balance', // BalanceError
  11: 'paused', // BalanceDeauthorizedError: the issuer froze this balance
  13: 'trustline_missing', // TrustlineMissingError
};

/** The Blend-stack Spield contracts (sr, strategy, yield engine, market, vault, router). */
const BLEND: Record<number, SpieldErrorReason> = {
  3: 'bad_config', 4: 'paused', 5: 'invalid_input', 23: 'insufficient_balance',
  22: 'nothing_to_redeem', 62: 'nothing_to_redeem', 102: 'nothing_to_redeem',
  40: 'paused', 41: 'paused', 42: 'no_liquidity',
  60: 'nothing_to_redeem', 61: 'invalid_input', 63: 'nothing_to_redeem',
  64: 'vault_unavailable', 65: 'vault_unavailable', 108: 'vault_unavailable', 109: 'vault_unavailable',
  66: 'series_matured', 82: 'series_matured', 101: 'series_matured',
  80: 'no_liquidity', 81: 'slippage', 105: 'slippage', 83: 'insufficient_balance',
  100: 'insufficient_balance', 106: 'invalid_input', 107: 'cap_reached',
};

/** spield-ustry-series. */
const USTRY_SERIES: Record<number, SpieldErrorReason> = {
  2: 'invalid_input', 3: 'insufficient_balance', 4: 'series_matured', 5: 'nothing_to_redeem',
  6: 'nav_stale', 7: 'nav_stale', 8: 'not_finalized', 9: 'paused', 10: 'slippage', 11: 'invalid_input',
  12: 'paused', 13: 'bad_config', 14: 'paused', 15: 'cap_reached', 16: 'not_finalized',
};

/** The receipt, PT and YT claim tokens (the shared rwa-token enum). */
const CLAIM_TOKEN: Record<number, SpieldErrorReason> = { 3: 'insufficient_balance', 5: 'invalid_input', 100: 'insufficient_balance' };

/** spield-ustry-market. */
const USTRY_MARKET: Record<number, SpieldErrorReason> = {
  3: 'insufficient_balance', 6: 'invalid_input', 4: 'paused', 5: 'invalid_input', 42: 'no_liquidity', 80: 'no_liquidity', 81: 'slippage', 83: 'insufficient_balance',
  84: 'invalid_input', 101: 'series_matured', 105: 'slippage', 106: 'invalid_input', 120: 'nav_stale',
  121: 'nav_stale', 122: 'paused', 123: 'paused', 124: 'cap_reached', 125: 'paused', 126: 'paused', 128: 'contract_reverted',
};

/** Words the SAC and the host use, which identify a failure even without a code. */
const fromText = (raw: string): SpieldErrorReason | undefined => {
  if (/trustline entry is missing/.test(raw)) return 'trustline_missing';
  if (/balance is not sufficient|resulting balance is not within the allowed range/.test(raw)) return 'insufficient_balance';
  if (/account entry is missing|account is missing/.test(raw)) return 'unfunded_account';
  return undefined;
};

/** Blend-stack deployments: `contracts` are the series' own (sr, market, ...); anything else is a token. */
export const blendClassifier = (contracts?: Record<string, string>): ContractFailureClassifier => (raw) => {
  const root = rootFailure(raw);
  const detail = { contractCode: root.code, contract: root.contract };
  const text = fromText(raw);
  if (text) return { reason: text, ...detail };
  const spield = !!root.contract && !!contracts &&
    ['sr', 'strategy', 'yieldEngine', 'market', 'vault', 'router'].some((k) => contracts[k] === root.contract);
  // No fallback across tables: the same number means different things in Spield and in a token.
  const table = spield || !root.contract ? BLEND : SAC;
  const reason = root.code !== undefined ? table[root.code] : undefined;
  return { reason: reason ?? 'contract_reverted', ...detail };
};

/** USTRY deployments: the series, its market, the USTRY asset and the claim tokens. */
export const ustryClassifier = (contracts: { series: string; market?: string; asset: string; receipt?: string; pt?: string; yt?: string }): ContractFailureClassifier =>
  (raw, method) => {
    const root = rootFailure(raw);
    const detail = { contractCode: root.code, contract: root.contract };
    const text = fromText(raw);
    if (text) return { reason: text, ...detail };
    if (root.code === undefined) return { reason: 'contract_reverted', ...detail };
    let table: Record<number, SpieldErrorReason>;
    if (root.contract === contracts.series) table = USTRY_SERIES;
    else if (contracts.market && root.contract === contracts.market) table = USTRY_MARKET;
    else if (root.contract === contracts.asset) table = SAC;
    else if (root.contract && [contracts.receipt, contracts.pt, contracts.yt].includes(root.contract)) table = CLAIM_TOKEN;
    else if (root.contract) table = SAC;
    else table = ['deposit', 'deposit_split', 'split', 'withdraw_receipts', 'redeem', 'claim_yield', 'finalize', 'sync'].includes(method)
      ? (root.code === 13 ? SAC : USTRY_SERIES)
      : { ...SAC, ...USTRY_MARKET };
    return { reason: table[root.code] ?? 'contract_reverted', ...detail };
  };
