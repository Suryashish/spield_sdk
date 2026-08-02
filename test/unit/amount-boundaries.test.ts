import { describe, expect, it } from 'vitest';
import { fromBaseUnits, toBaseUnits } from '../../src/amount';
import { SpieldValidationError } from '../../src/errors';

describe('amount boundaries', () => {
  it('normalizes zeros and supports large exact values', () => {
    expect(toBaseUnits('0001.2300000')).toBe(12300000n);
    expect(fromBaseUnits(-12300000n)).toBe('-1.23');
    expect(toBaseUnits('999999999999.1234567')).toBe(9999999999991234567n);
  });

  it('rejects unsupported precision and malformed values', () => {
    for (const value of ['', '.', '1.23456789', '1e2', 'NaN']) {
      expect(() => toBaseUnits(value)).toThrow(SpieldValidationError);
    }
    expect(toBaseUnits(' 1 ')).toBe(10000000n);
  });
});
