# Error Handling Example

Shows how to correctly handle every error type exported by `@spield/sdk`.

Demonstrates validation, signer, missing-v2-configuration, contract, and RPC errors using the
current `client.current` API.

## Error classes

| Class | Code | Trigger |
|---|---|---|
| `SpieldValidationError` | `validation_error` | Invalid amount, bad receiptId, missing required write arg |
| `SpieldSignerError` | `signer_error` | Freighter unavailable, missing signer, no address returned |
| `SpieldContractError` | `contract_error` | Soroban simulation rejected (insufficient balance, not matured, etc.) |
| `SpieldRpcError` | `rpc_error` | Transaction submission or confirmation failed |
| `SpieldConfigurationError` | `configuration_error` | Current contracts are not configured on the selected network |
| `SpieldSdkError` | varies | Base class — catch this as a last resort |

## Run

```bash
pnpm install
pnpm --filter spield-error-handling-example start
```
