import { describe, expect, it } from 'vitest';
import { assertPositiveAmount, fromBaseUnits, toBaseUnits, tokenAmount } from '../../src/amount';
import { SpieldValidationError } from '../../src/errors';

// ─── toBaseUnits ────────────────────────────────────────────────────────────

describe('toBaseUnits', () => {
  // ---- bigint passthrough ----
  it('returns bigint input unchanged', () => {
    expect(toBaseUnits(100n)).toBe(100n);
    expect(toBaseUnits(0n)).toBe(0n);
    expect(toBaseUnits(-999n)).toBe(-999n);
  });

  // ---- integer strings ----
  it('converts whole-number strings', () => {
    expect(toBaseUnits('1')).toBe(10_000_000n);
    expect(toBaseUnits('100')).toBe(1_000_000_000n);
    expect(toBaseUnits('0')).toBe(0n);
  });

  // ---- decimal strings ----
  it('converts decimal strings correctly', () => {
    expect(toBaseUnits('1.5')).toBe(15_000_000n);
    expect(toBaseUnits('0.0000001')).toBe(1n); // 1 stroop
    expect(toBaseUnits('1.2345678')).toBe(12_345_678n);
    expect(toBaseUnits('999999999999.1234567')).toBe(9_999_999_999_991_234_567n);
  });

  // ---- leading/trailing zero normalisation ----
  it('normalises leading/trailing zeros', () => {
    expect(toBaseUnits('0001.2300000')).toBe(12_300_000n);
    expect(toBaseUnits('0.0')).toBe(0n);
    expect(toBaseUnits('10.0')).toBe(100_000_000n);
  });

  // ---- whitespace handling ----
  it('trims surrounding whitespace', () => {
    expect(toBaseUnits(' 1 ')).toBe(10_000_000n);
    expect(toBaseUnits('  0.5  ')).toBe(5_000_000n);
  });

  // ---- negative amounts ----
  it('handles negative amounts', () => {
    expect(toBaseUnits('-1')).toBe(-10_000_000n);
    expect(toBaseUnits('-1.5')).toBe(-15_000_000n);
    expect(toBaseUnits('-0.0000001')).toBe(-1n);
  });

  // ---- number type input ----
  it('converts number inputs via string coercion', () => {
    expect(toBaseUnits(1)).toBe(10_000_000n);
    expect(toBaseUnits(0)).toBe(0n);
    expect(toBaseUnits(1.5)).toBe(15_000_000n);
  });

  // ---- custom decimals ----
  it('respects custom decimal count', () => {
    expect(toBaseUnits('1', 2)).toBe(100n);
    expect(toBaseUnits('1.50', 2)).toBe(150n);
    expect(toBaseUnits('1', 0)).toBe(1n);
  });

  // ---- validation errors ----
  it('throws SpieldValidationError for alphabetic strings', () => {
    expect(() => toBaseUnits('abc')).toThrow(SpieldValidationError);
    expect(() => toBaseUnits('NaN')).toThrow(SpieldValidationError);
    expect(() => toBaseUnits('Infinity')).toThrow(SpieldValidationError);
  });

  it('throws for empty string or plain dot', () => {
    expect(() => toBaseUnits('')).toThrow(SpieldValidationError);
    expect(() => toBaseUnits('.')).toThrow(SpieldValidationError);
  });

  it('throws for scientific notation strings', () => {
    expect(() => toBaseUnits('1e2')).toThrow(SpieldValidationError);
    expect(() => toBaseUnits('1E7')).toThrow(SpieldValidationError);
  });

  it('throws when fraction exceeds decimals', () => {
    // 8 decimal places with default decimals=7
    expect(() => toBaseUnits('1.23456789')).toThrow(SpieldValidationError);
    expect(() => toBaseUnits('1.001', 2)).toThrow(SpieldValidationError);
  });
});

// ─── fromBaseUnits ───────────────────────────────────────────────────────────

describe('fromBaseUnits', () => {
  it('converts positive base units to human string', () => {
    expect(fromBaseUnits(10_000_000n)).toBe('1');
    expect(fromBaseUnits(15_000_000n)).toBe('1.5');
    expect(fromBaseUnits(12_345_678n)).toBe('1.2345678');
    expect(fromBaseUnits(1n)).toBe('0.0000001');
  });

  it('converts zero', () => {
    expect(fromBaseUnits(0n)).toBe('0');
  });

  it('strips trailing zeros from fraction', () => {
    expect(fromBaseUnits(12_300_000n)).toBe('1.23');
    expect(fromBaseUnits(10_000_000n)).toBe('1');
    expect(fromBaseUnits(100_000_000n)).toBe('10');
  });

  it('handles negative base units', () => {
    expect(fromBaseUnits(-12_300_000n)).toBe('-1.23');
    expect(fromBaseUnits(-10_000_000n)).toBe('-1');
    expect(fromBaseUnits(-1n)).toBe('-0.0000001');
  });

  it('accepts number and string inputs', () => {
    expect(fromBaseUnits(10_000_000)).toBe('1');
    expect(fromBaseUnits('15000000')).toBe('1.5');
  });

  it('round-trips with toBaseUnits', () => {
    const cases = ['0', '1', '1.23', '0.0000001', '999999999.1234567'];
    for (const c of cases) {
      expect(fromBaseUnits(toBaseUnits(c))).toBe(c === '0' ? '0' : c.replace(/^0+(\d)/, '$1').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''));
    }
  });
});

// ─── assertPositiveAmount ────────────────────────────────────────────────────

describe('assertPositiveAmount', () => {
  it('returns the raw bigint for valid positive amounts', () => {
    expect(assertPositiveAmount('1')).toBe(10_000_000n);
    expect(assertPositiveAmount('0.0000001')).toBe(1n);
  });

  it('throws for zero', () => {
    expect(() => assertPositiveAmount('0')).toThrow(SpieldValidationError);
    expect(() => assertPositiveAmount(0)).toThrow(SpieldValidationError);
    expect(() => assertPositiveAmount(0n)).toThrow(SpieldValidationError);
  });

  it('throws for negative amounts', () => {
    expect(() => assertPositiveAmount('-1')).toThrow(SpieldValidationError);
    expect(() => assertPositiveAmount(-0.5)).toThrow(SpieldValidationError);
  });

  it('throws for invalid strings', () => {
    expect(() => assertPositiveAmount('abc')).toThrow(SpieldValidationError);
  });

  it('uses custom decimals correctly', () => {
    expect(assertPositiveAmount('1.50', 2)).toBe(150n);
  });
});

// ─── tokenAmount ─────────────────────────────────────────────────────────────

describe('tokenAmount', () => {
  it('creates a correct TokenAmount object', () => {
    const t = tokenAmount(15_000_000n, 'USDC', 7);
    expect(t.raw).toBe(15_000_000n);
    expect(t.formatted).toBe('1.5');
    expect(t.decimals).toBe(7);
    expect(t.symbol).toBe('USDC');
  });

  it('uses default 7 decimals', () => {
    const t = tokenAmount(10_000_000n, 'PT');
    expect(t.decimals).toBe(7);
  });

  it('accepts number and string raw inputs', () => {
    expect(tokenAmount(10_000_000, 'YT').raw).toBe(10_000_000n);
    expect(tokenAmount('10000000', 'YT').raw).toBe(10_000_000n);
  });

  it('handles zero raw value', () => {
    const t = tokenAmount(0n, 'USDC', 7);
    expect(t.raw).toBe(0n);
    expect(t.formatted).toBe('0');
  });

  it('handles negative raw value', () => {
    const t = tokenAmount(-10_000_000n, 'USDC', 7);
    expect(t.raw).toBe(-10_000_000n);
    expect(t.formatted).toBe('-1');
  });

  it('supports custom symbol strings', () => {
    const t = tokenAmount(1n, 'MYTOKEN', 7);
    expect(t.symbol).toBe('MYTOKEN');
  });
});
