import type { UstrySeriesConfig } from '../config';
import { genericContractError, type ContractErrorResolver } from '../soroban';

/** `spield-ustry-series` `SeriesError` (contracts/ustry-series/src/lib.rs:48). */
const SERIES_ERRORS: Record<number, string> = {
  1: 'The series configuration was rejected.',
  2: 'Amount must be greater than zero.',
  3: 'You do not hold that much of this position (receipts, PT or YT). Before maturity PT redeems only together with an equal amount of YT.',
  4: 'The series has matured, so new deposits and splits are closed.',
  5: 'The series has not matured yet.',
  6: 'The NAV feed could not be read, so new deposits are closed. Redeeming, claiming and selling YT do not need it.',
  7: 'The NAV is older than the series allows, so new deposits and YT purchases are closed until a fresh price is published. PT trades, YT sales, redemptions and claims still work.',
  8: 'The series cannot finalize yet: no NAV sample after expiry has been published. Anyone can finalize it once the grace period ends, and series.redeem() does that for you.',
  9: 'NAV is below its previous high, so the series is not accepting new deposits. Exits still work.',
  10: 'The output fell below your minimum and the transaction was reverted.',
  11: 'The amount is out of range, or too small to convert at the current NAV.',
  12: 'The series holds less USTRY than it owes (likely an issuer clawback), so it pays nothing out until the shortfall is restored.',
  13: 'The series is not bound to its receipt, PT and YT tokens.',
  14: 'The series is paused for new deposits. Exits still work.',
  15: 'A series cap is reached: plain deposits (receipt cap) or new PT/YT and YT buys (split cap). Exits still work.',
  16: 'The series has not been finalized yet. Anyone can finalize it once it is finalizable; series.redeem() finalizes first for you.',
};

/**
 * `spield-ustry-market`: its own codes (120+, contracts/ustry-market/src/lib.rs:87) plus the shared
 * `Error` codes its entry points raise (shared/src/errors.rs).
 */
const MARKET_ERRORS: Record<number, string> = {
  2: 'The market is not initialized yet.',
  4: 'The market is paused for trading. Liquidity can still be withdrawn.',
  5: 'Amount must be greater than zero.',
  6: 'The amount overflowed the pool arithmetic.',
  42: 'The series paid out less USTRY than the sale required. Try a smaller amount.',
  80: 'The pool cannot fill this size. Try a smaller amount.',
  81: 'The price moved past your slippage limit and the trade was reverted. Refresh the quote and try again.',
  83: 'You do not hold that many LP shares.',
  84: 'That deposit does not match the pool ratio. Add PT and USTRY in the pool proportion (a first deposit must keep PT between 1% and 99% of the pool value).',
  101: 'This series has matured, so the market no longer trades. Remove liquidity and redeem PT.',
  105: 'The output fell below your minimum and the transaction was reverted.',
  106: 'That amount is too small to trade.',
  120: 'The NAV feed is unavailable, so YT cannot be bought right now. PT trades and YT sales still work.',
  121: 'The NAV is stale, so YT cannot be bought until a fresh price is published. PT trades and YT sales still work.',
  122: 'NAV is below its previous high, so the series is not minting new YT. PT trades and YT sales still work.',
  123: 'The series is paused for new deposits, so YT cannot be bought. Everything else still works.',
  124: 'The series cap on new PT and YT (the split cap) is reached, so no new YT can be minted.',
  125: 'The series holds less USTRY than it owes (likely an issuer clawback). YT trades are frozen until it is restored.',
  126: 'The pool holds less than its recorded reserves (likely an issuer clawback). Trading is frozen; liquidity withdrawals are paid pro-rata from what is held.',
  127: 'This market is not bound to a valid series.',
  128: 'The series refused the operation. Refresh and check your balances and the NAV.',
};

/** Stellar Asset Contract errors a USTRY transfer can raise inside any of these calls. */
const SAC_ERRORS: Record<number, string> = {
  10: 'Your wallet does not hold enough USTRY for this. Refresh your balance and try a smaller amount.',
  11: 'This USTRY balance is frozen by the issuer, so it cannot move right now.',
  13: 'This wallet has no USTRY trustline. Call series.ensureTrustlines(), then try again.',
};

/** PT/YT/receipt token contracts use the shared enum (rwa-token/src/lib.rs). */
const CLAIM_TOKEN_ERRORS: Record<number, string> = {
  5: 'Amount must be greater than zero.',
  100: 'The spender allowance is smaller than the amount being moved.',
};

/**
 * Without a diagnostic event naming the reverting contract (the RPC often sends just
 * `Error(Contract, #N)`), a market trade can only be failing inside a token it moves. The market's
 * own entry points never raise these codes, so for them they mean the token reasons below.
 */
const MARKET_TOKEN_FALLBACK: Record<number, string> = {
  3: 'Your wallet does not hold that much PT or YT. Refresh your balances and try a smaller amount.',
  10: SAC_ERRORS[10],
  11: SAC_ERRORS[11],
  13: SAC_ERRORS[13],
};

const SERIES_METHODS = new Set([
  'deposit', 'deposit_split', 'split', 'withdraw_receipts', 'redeem', 'claim_yield', 'finalize', 'sync',
]);

const TRUSTLINE_MISSING = 'The wallet needs a USTRY trustline for this transaction. Call series.ensureTrustlines().';

/**
 * Turn a simulation failure from a USTRY series or its market into plain English.
 *
 * Error codes are per contract, and four series codes (6, 7, 9, 12) are also Stellar Asset Contract
 * codes. So the contract that actually reverted is identified first (the deepest failing diagnostic
 * event, as `parseContractError` does for the Blend stack) and only that contract's table applies.
 * When the failure carries no contract id, the called method decides between series and market.
 */
export const ustryErrorResolver = (config: UstrySeriesConfig): ContractErrorResolver => {
  const { series, market, asset, receipt, pt, yt } = config.contracts;
  return (raw, method) => {
    const text = raw || '';
    if (/trustline entry is missing/.test(text)) return TRUSTLINE_MISSING;

    const events = [...text.matchAll(/contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #(\d+)\)\]/g)];
    const root = events.at(-1);
    const rootContract = root?.[1];
    const code = root ? Number(root[2]) : Number(/Error\(Contract, #(\d+)\)/.exec(text)?.[1] ?? NaN);

    if (Number.isFinite(code)) {
      let table: Record<number, string> | undefined;
      let owner: string | undefined;
      if (rootContract === series) [table, owner] = [SERIES_ERRORS, 'series'];
      else if (market && rootContract === market) [table, owner] = [MARKET_ERRORS, 'market'];
      else if (rootContract === asset) [table, owner] = [SAC_ERRORS, 'USTRY'];
      else if (rootContract === receipt || rootContract === pt || rootContract === yt) {
        [table, owner] = [CLAIM_TOKEN_ERRORS, 'token'];
      } else if (!rootContract) {
        if (SERIES_METHODS.has(method)) {
          // #13 is `Binding` in the series, which only fails at deploy time; in a user call it is the asset contract's missing trustline.
          if (code === 13) return SAC_ERRORS[13];
          if (code === 10 && (method === 'deposit_split' || method === 'split')) {
            return 'The output fell below your minimum, or the wallet does not hold enough USTRY.';
          }
          [table, owner] = [SERIES_ERRORS, 'series'];
        } else {
          [table, owner] = [{ ...MARKET_TOKEN_FALLBACK, ...MARKET_ERRORS }, 'market'];
        }
      }
      if (table) return table[code] ?? `${method} failed with ${owner} contract error #${code}.`;
    }
    return genericContractError(text, method);
  };
};
