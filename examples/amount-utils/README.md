# Amount Utilities

Checks the `@spield/sdk` amount helpers against known values. It runs fully offline and makes no
network call.

Strings and numbers are human amounts (`'10.5'`). A `bigint` is already in base units. Every Spield
token has 7 decimals.

| Function | Cases |
|---|---|
| `toBaseUnits()` | whole, decimal, negative, whitespace, bigint passthrough, number input, custom decimals, 6 error cases |
| `fromBaseUnits()` | positive, zero, negative, trailing-zero strip, number and string input, custom decimals |
| Round-trip | `fromBaseUnits(toBaseUnits(x)) === x` for 7 representative values |
| `tokenAmount()` | USDC, PT and YT symbols, default decimals, zero, negative, string raw input |

`toBaseUnits` and `fromBaseUnits` are exported from `@spield/sdk`. `tokenAmount()` builds the
`{ raw, formatted, decimals, symbol }` objects the SDK returns, and is exported from
`@spield/sdk/advanced`.

58 assertions with pass/fail reporting. The process exits with code 1 if any fail.

## Run

```bash
pnpm install
pnpm start
```

From the SDK root, without installing the example:

```bash
npx tsx examples/amount-utils/src/main.ts
```

## What you will see

```
─── toBaseUnits – whole amounts ──────────────────────────────
  ✓  1
  ✓  0
  ✓  100
  ✓  9999999

...

════════════════════════════════════════════════════════
  Results: 58 passed, 0 failed

✓ amount-utils example complete.
```
