/**
 * Example: Amount Utilities
 *
 * Exhaustively demonstrates the SDK's amount helpers:
 *   - toBaseUnits()   human string to base-unit bigint
 *   - fromBaseUnits() base-unit bigint to human string
 *   - tokenAmount()   construct a full TokenAmount object
 *
 * Also shows how these utilities underpin the SDK's I/O contracts,
 * and validates that a round-trip is lossless for 7-decimal amounts.
 *
 * No network call is made. Runs fully offline.
 * Run: pnpm start   (or: npx tsx examples/amount-utils/src/main.ts from the SDK root)
 */

import { toBaseUnits, fromBaseUnits, SpieldValidationError } from '@spield/sdk';
// tokenAmount() builds the { raw, formatted, decimals, symbol } objects the SDK returns. It is an
// advanced helper, so it lives in the /advanced entry point.
import { tokenAmount } from '@spield/sdk/advanced';

// ── Helpers ────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function check(label: string, actual: unknown, expected: unknown) {
  const ok = String(actual) === String(expected);
  const icon = ok ? '✓' : '✗';
  console.log(`  ${icon}  ${label}`);
  if (!ok) {
    console.log(`       expected: ${expected}`);
    console.log(`       actual:   ${actual}`);
    failed++;
  } else {
    passed++;
  }
}

function section(title: string) {
  console.log(`\n─── ${title} ${'─'.repeat(Math.max(0, 52 - title.length))}`);
}

// ── 1. toBaseUnits ────────────────────────────────────────────────────────────

section('toBaseUnits – whole amounts');
check('1',                 toBaseUnits('1'),           10_000_000n);
check('0',                 toBaseUnits('0'),           0n);
check('100',               toBaseUnits('100'),         1_000_000_000n);
check('9999999',           toBaseUnits('9999999'),     99_999_990_000_000n);

section('toBaseUnits – decimal amounts');
check('1.5',               toBaseUnits('1.5'),         15_000_000n);
check('0.0000001',         toBaseUnits('0.0000001'),   1n);             // 1 stroop
check('1.2345678',         toBaseUnits('1.2345678'),   12_345_678n);
check('0.0000001 (min)',   toBaseUnits('0.0000001'),   1n);
check('0.5',               toBaseUnits('0.5'),         5_000_000n);
check('1234567.1234567',   toBaseUnits('1234567.1234567'), 12_345_671_234_567n);

section('toBaseUnits – negative amounts');
check('-1',                toBaseUnits('-1'),           -10_000_000n);
check('-0.5',              toBaseUnits('-0.5'),         -5_000_000n);
check('-0.0000001',        toBaseUnits('-0.0000001'),   -1n);

section('toBaseUnits – whitespace and leading zeros');
check(' 1 ',               toBaseUnits(' 1 '),         10_000_000n);
check('0001.2300000',      toBaseUnits('0001.2300000'), 12_300_000n);
check('00.10',             toBaseUnits('00.10'),        1_000_000n);

section('toBaseUnits – bigint passthrough (untouched)');
check('42n',               toBaseUnits(42n),           42n);
check('0n',                toBaseUnits(0n),            0n);
check('-999n',             toBaseUnits(-999n),         -999n);

section('toBaseUnits – number input');
check('number 1',          toBaseUnits(1),             10_000_000n);
check('number 1.5',        toBaseUnits(1.5),           15_000_000n);

section('toBaseUnits – custom decimals');
check('1 @ 2dp',           toBaseUnits('1', 2),        100n);
check('1.50 @ 2dp',        toBaseUnits('1.50', 2),     150n);
check('1 @ 0dp',           toBaseUnits('1', 0),        1n);
check('0.1 @ 18dp',        toBaseUnits('0.1', 18),     100_000_000_000_000_000n);

section('toBaseUnits – validation errors');

const invalidInputs: [string, string][] = [
  ['empty string', ''],
  ['plain dot', '.'],
  ['alphabetic', 'abc'],
  ['NaN string', 'NaN'],
  ['scientific', '1e7'],
  ['too many decimals (8dp on 7dp)', '1.12345678'],
];

for (const [label, value] of invalidInputs) {
  let threw = false;
  try { toBaseUnits(value); } catch (e) {
    threw = e instanceof SpieldValidationError;
  }
  check(`throws for "${label}"`, threw, true);
}

// ── 2. fromBaseUnits ──────────────────────────────────────────────────────────

section('fromBaseUnits – positive values');
check('10_000_000n → "1"',       fromBaseUnits(10_000_000n),    '1');
check('15_000_000n → "1.5"',     fromBaseUnits(15_000_000n),    '1.5');
check('1n → "0.0000001"',        fromBaseUnits(1n),             '0.0000001');
check('0n → "0"',                fromBaseUnits(0n),             '0');
check('12_300_000n → "1.23"',    fromBaseUnits(12_300_000n),    '1.23');

section('fromBaseUnits – negative values');
check('-10_000_000n → "-1"',     fromBaseUnits(-10_000_000n),   '-1');
check('-1n → "-0.0000001"',      fromBaseUnits(-1n),            '-0.0000001');

section('fromBaseUnits – number and string inputs');
check('number 10000000',         fromBaseUnits(10_000_000),     '1');
check('string "10000000"',       fromBaseUnits('10000000'),     '1');

section('fromBaseUnits – custom decimals');
check('100n @ 2dp → "1"',        fromBaseUnits(100n, 2),        '1');
check('150n @ 2dp → "1.5"',      fromBaseUnits(150n, 2),        '1.5');

// ── 3. Round-trip losslessness ────────────────────────────────────────────────

section('Round-trip: fromBaseUnits(toBaseUnits(x)) === x');

const roundTripValues = [
  '0', '1', '0.5', '1.5', '0.0000001',
  '123456.7654321', '999999999.9999999',
];

for (const v of roundTripValues) {
  const rt = fromBaseUnits(toBaseUnits(v));
  // Strip insignificant trailing zeros to normalise "0.50" → "0.5"
  const norm = v.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  check(`"${v}"`, rt, norm);
}

// ── 4. tokenAmount ────────────────────────────────────────────────────────────

section('tokenAmount – creates a full TokenAmount object');

const ta = tokenAmount(15_000_000n, 'USDC', 7);
check('raw',       ta.raw,       15_000_000n);
check('formatted', ta.formatted, '1.5');
check('decimals',  ta.decimals,  7);
check('symbol',    ta.symbol,    'USDC');

const taPt = tokenAmount(10_000_000n, 'PT');
check('PT symbol',    taPt.symbol,    'PT');
check('PT decimals',  taPt.decimals,  7);  // default

const taYt = tokenAmount('20000000', 'YT', 7);
check('YT from string raw', taYt.raw, 20_000_000n);

const taZero = tokenAmount(0n, 'USDC', 7);
check('zero formatted', taZero.formatted, '0');

const taNeg = tokenAmount(-10_000_000n, 'USDC', 7);
check('negative formatted', taNeg.formatted, '-1');

// ── 5. Summary ────────────────────────────────────────────────────────────────

console.log('\n' + '═'.repeat(56));
console.log(`  Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error('\n✗ Some checks failed — see above.');
  process.exit(1);
} else {
  console.log('\n✓ amount-utils example complete.\n');
}
