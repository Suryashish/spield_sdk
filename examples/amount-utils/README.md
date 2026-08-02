# Amount Utilities Example

Exhaustively validates the `@spield/sdk` amount helper exports — **runs fully offline**,
no network call is made.

Covers:

| Function | Cases |
|---|---|
| `toBaseUnits()` | whole, decimal, negative, whitespace, bigint passthrough, number input, custom decimals, 6 error cases |
| `fromBaseUnits()` | positive, zero, negative, trailing-zero strip, number/string input, custom decimals |
| Round-trip | `fromBaseUnits(toBaseUnits(x)) === x` for 8 representative values |
| `tokenAmount()` | USDC/PT/YT, default decimals, zero, negative, string raw input |

50+ assertions with pass/fail reporting.

## Run

```bash
pnpm install
pnpm --filter spield-amount-utils-example start
```

## What you'll see

```
─── toBaseUnits – whole amounts ──────────────────────────────
  ✓  1
  ✓  0
  ✓  100
  ✓  9999999

─── toBaseUnits – decimal amounts ───────────────────────────
  ✓  1.5
  ✓  0.0000001
  …

─── Round-trip ──────────────────────────────────────────────
  ✓  "0"
  ✓  "1"
  ✓  "0.5"
  …

══════════════════════════════════════════════════════════
  Results: 50 passed, 0 failed

✓ amount-utils example complete.
```
