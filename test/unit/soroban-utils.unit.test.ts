/**
 * Unit tests for soroban.ts helpers: toBig, toNum, i128, u64, addr.
 *
 * We do NOT try to instantiate SorobanClient here because that would
 * require a live RPC URL.  Instead we isolate and test the pure
 * utility functions that are used throughout the SDK.
 */
import { describe, expect, it } from 'vitest';
import { fromScalar12 } from '../../src/market';
import { toBig, toNum } from '../../src/soroban';

// ─── toBig ───────────────────────────────────────────────────────────────────

describe('toBig', () => {
  it('passes bigint through unchanged', () => {
    expect(toBig(42n)).toBe(42n);
    expect(toBig(-999n)).toBe(-999n);
    expect(toBig(0n)).toBe(0n);
  });

  it('truncates a float number', () => {
    expect(toBig(3.9)).toBe(3n);
    expect(toBig(-1.7)).toBe(-1n);
  });

  it('converts integer numbers', () => {
    expect(toBig(7)).toBe(7n);
    expect(toBig(0)).toBe(0n);
  });

  it('converts numeric strings', () => {
    expect(toBig('100')).toBe(100n);
    expect(toBig('-50')).toBe(-50n);
    expect(toBig('0')).toBe(0n);
  });

  it('returns 0n for unknown/null-ish values', () => {
    // Non-coercible types should return 0n
    expect(toBig(null as unknown as bigint)).toBe(0n);
    expect(toBig(undefined as unknown as bigint)).toBe(0n);
    expect(toBig({} as unknown as bigint)).toBe(0n);
  });
});

// ─── toNum ───────────────────────────────────────────────────────────────────

describe('toNum', () => {
  it('converts bigint to number', () => {
    expect(toNum(500n)).toBe(500);
    expect(toNum(0n)).toBe(0);
  });

  it('converts numbers', () => {
    expect(toNum(3.9)).toBe(3); // truncated via toBig
    expect(toNum(7)).toBe(7);
  });

  it('converts numeric strings', () => {
    expect(toNum('123')).toBe(123);
  });
});

// ─── fromScalar12 ────────────────────────────────────────────────────────────

describe('fromScalar12', () => {
  const SCALE_12 = 10n ** 12n;

  it('converts 1 × 10^12 to 1.0', () => {
    expect(fromScalar12(SCALE_12)).toBeCloseTo(1.0);
  });

  it('converts 0 to 0', () => {
    expect(fromScalar12(0n)).toBe(0);
  });

  it('converts 0.9 correctly', () => {
    expect(fromScalar12(900_000_000_000n)).toBeCloseTo(0.9);
  });

  it('converts implied APY of 5%', () => {
    // 0.05 × 10^12 = 50_000_000_000
    expect(fromScalar12(50_000_000_000n) * 100).toBeCloseTo(5);
  });
});
