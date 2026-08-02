import { describe, expect, it } from 'vitest';
import { assertPositiveAmount, toBaseUnits } from '../src/amount';
import { SpieldValidationError } from '../src/errors';

describe('validation', () => {
  it('rejects invalid amount strings', () => {
    expect(() => toBaseUnits('abc')).toThrow(SpieldValidationError);
  });

  it('rejects zero and negative write amounts', () => {
    expect(() => assertPositiveAmount('0')).toThrow(SpieldValidationError);
    expect(() => assertPositiveAmount('-1')).toThrow(SpieldValidationError);
  });
});
