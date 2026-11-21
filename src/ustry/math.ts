import { SpieldValidationError } from '../errors';

/** The series' factor scale: `face = floor(tokens * FACTOR_SCALE / factor)`. */
export const USTRY_FACTOR_SCALE = 1_000_000_000_000_000_000n;
/** NAV prices from the SEP-40 feed use 8 decimals (USD per USTRY). */
export const USTRY_PRICE_SCALE = 100_000_000n;
/** The market prices PT as a SCALAR_12 fraction of USD face. */
export const USTRY_PRICE_12 = 1_000_000_000_000n;

/** USD face a deposit of `tokens` USTRY mints at `factor`, rounded down exactly as `split` does. */
export const ustryToFace = (tokens: bigint, factor: bigint): bigint =>
  factor > 0n ? (tokens * USTRY_FACTOR_SCALE) / factor : 0n;

/** USTRY that `face` of PT (or PT + YT) pays at `factor`, rounded down exactly as `redeem` does. */
export const faceToUstry = (face: bigint, factor: bigint): bigint => (face * factor) / USTRY_FACTOR_SCALE;

export const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);

export const assertSlippageBps = (bps: number): number => {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
    throw new SpieldValidationError('slippageBps must be an integer between 0 and 10000.');
  }
  return bps;
};

/** `quote` less `bps` basis points, for a minimum output. */
export const slippageFloor = (quote: bigint, bps: number): bigint => quote - (quote * BigInt(bps)) / 10_000n;

/** `quote` plus `bps` basis points, for a maximum input (rounded up by one so it never undercuts). */
export const slippageCeiling = (quote: bigint, bps: number): bigint => quote + (quote * BigInt(bps)) / 10_000n + 1n;

/**
 * What `face` of PT is worth in USTRY at `factor` when the market prices PT at `ptPrice12` (USD face
 * per face, SCALAR_12). Without a price, PT is valued at par: `face * factor / FACTOR_SCALE`.
 */
export const ptValueUstry = (face: bigint, factor: bigint, ptPrice12: bigint): bigint => {
  if (ptPrice12 <= 0n) return faceToUstry(face, factor);
  const price = ptPrice12 > USTRY_PRICE_12 ? USTRY_PRICE_12 : ptPrice12;
  return (face * factor * price) / (USTRY_FACTOR_SCALE * USTRY_PRICE_12);
};

/** What `face` of YT is worth in USTRY before maturity: the face not priced into PT. `0` without a PT price. */
export const ytValueUstry = (face: bigint, factor: bigint, ptPrice12: bigint): bigint => {
  if (ptPrice12 <= 0n) return 0n;
  const price = ptPrice12 > USTRY_PRICE_12 ? USTRY_PRICE_12 : ptPrice12;
  return (face * factor * (USTRY_PRICE_12 - price)) / (USTRY_FACTOR_SCALE * USTRY_PRICE_12);
};
