import { SpieldValidationError } from './errors';
import type { TokenAmount, TokenSymbol } from './types';

export const toBaseUnits = (amount: string | number | bigint, decimals = 7): bigint => {
  if (typeof amount === 'bigint') return amount;
  if (typeof amount !== 'string' && typeof amount !== 'number') {
    throw new SpieldValidationError(
      `An amount must be a decimal string like '10.5' (or a number, or a bigint in base units), not ${amount === null ? 'null' : typeof amount}.`,
    );
  }
  const s = String(amount).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) {
    const why = s === ''
      ? 'it is empty'
      : /e/i.test(s)
        ? 'exponent notation is not accepted (pass the number as a string, e.g. String(x) or x.toFixed(7))'
        : `"${s.length > 24 ? `${s.slice(0, 24)}…` : s}" is not a plain decimal`;
    throw new SpieldValidationError(`Invalid amount: ${why}. Use a decimal string like '10.5' (up to ${decimals} decimals).`);
  }
  const neg = s.startsWith('-');
  const [wholeRaw, fracRaw = ''] = s.replace('-', '').split('.');
  if (fracRaw.length > decimals) {
    throw new SpieldValidationError(`Amount has more than ${decimals} decimal places.`);
  }
  const scale = 10n ** BigInt(decimals);
  const whole = BigInt(wholeRaw || '0') * scale;
  const frac = BigInt((fracRaw + '0'.repeat(decimals)).slice(0, decimals) || '0');
  const value = whole + frac;
  return neg ? -value : value;
};

export const assertPositiveAmount = (amount: string | number | bigint, decimals = 7): bigint => {
  const raw = toBaseUnits(amount, decimals);
  if (raw <= 0n) throw new SpieldValidationError('Amount must be greater than zero.');
  return raw;
};

/** Parse an amount that may be zero, for slippage floors and optional minimum outputs. */
export const assertNonNegativeAmount = (amount: string | number | bigint, decimals = 7): bigint => {
  const raw = toBaseUnits(amount, decimals);
  if (raw < 0n) throw new SpieldValidationError('Amount must be zero or greater.');
  return raw;
};

export const fromBaseUnits = (units: bigint | number | string, decimals = 7): string => {
  const value = BigInt(units);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${sign}${whole.toString()}${frac ? `.${frac}` : ''}`;
};

export const tokenAmount = (
  raw: bigint | number | string,
  symbol: TokenSymbol,
  decimals = 7,
): TokenAmount => {
  const amount: TokenAmount = { raw: BigInt(raw), formatted: fromBaseUnits(raw, decimals), decimals, symbol };
  // JSON has no bigint, so JSON.stringify(info) would throw. Serialize raw as a string instead.
  // Non-enumerable, so spreads, equality checks and logs see only the four fields.
  Object.defineProperty(amount, 'toJSON', {
    value: () => ({ raw: amount.raw.toString(), formatted: amount.formatted, decimals: amount.decimals, symbol: amount.symbol }),
  });
  return amount;
};
