# Error Handling Example

Shows how to correctly handle every error type exported by `@spield/sdk`.

**Part 1 – Offline** (no network): triggers `SpieldValidationError` and `SpieldSignerError`
through intentionally bad inputs.

**Part 2 – Network** (testnet): demonstrates which reads return `null` instead of throwing,
and which succeed cleanly.

**Part 3 – Hierarchy**: verifies the `instanceof` chain for all error classes.

**Part 4 – Pattern**: shows the canonical try/catch pattern for production code.

## Error classes

| Class | Code | Trigger |
|---|---|---|
| `SpieldValidationError` | `validation_error` | Invalid amount, bad receiptId, missing required write arg |
| `SpieldSignerError` | `signer_error` | Freighter unavailable, missing signer, no address returned |
| `SpieldContractError` | `contract_error` | Soroban simulation rejected (insufficient balance, not matured, etc.) |
| `SpieldRpcError` | `rpc_error` | Transaction submission or confirmation failed |
| `SpieldSdkError` | varies | Base class — catch this as a last resort |

## Run

```bash
pnpm install
pnpm --filter spield-error-handling-example start
```

## What you'll see

```
════ PART 1 – Offline Validation Errors ════════════════════

─── SpieldValidationError – invalid amount strings ──────────
  ✓  toBaseUnits('') throws SpieldValidationError
  ✓    has code='validation_error'
  ✓    is instanceof SpieldSdkError
  ✓    is instanceof Error
  ✓  toBaseUnits('.') throws SpieldValidationError
  …

─── SpieldSignerError – FreighterSigner without global ──────
  ✓  FreighterSigner.getAddress() throws SpieldSignerError
  ✓    has code='signer_error'

════ PART 2 – Network Error Discrimination ══════════════════
  ✓  vault.getStats() resolves without error
  ✓  getReceipt(999999) returns null (not an error)
  …

════ PART 4 – Canonical try/catch Pattern ═══════════════════
  ✓  safeDeposit('0') handled gracefully
  message: "ValidationError: Amount must be greater than zero."

══════════════════════════════════════════════════════════
  Results: 38 passed, 0 failed

✓ error-handling example complete.
```
