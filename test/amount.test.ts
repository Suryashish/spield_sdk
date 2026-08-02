import { describe, expect, it } from 'vitest';
import { fromBaseUnits, toBaseUnits } from '../src/amount';

describe('amount helpers', () => {
  it('converts human amounts to base units', () => {
    expect(toBaseUnits('100')).toBe(1000000000n);
    expect(toBaseUnits('1.2345678')).toBe(12345678n);
  });

  it('converts base units to human amounts', () => {
    expect(fromBaseUnits(1000000000n)).toBe('100');
    expect(fromBaseUnits(12345678n)).toBe('1.2345678');
  });
});
