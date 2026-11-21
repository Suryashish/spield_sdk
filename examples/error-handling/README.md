# Error Handling

Every error the SDK throws extends `SpieldSdkError` and carries a `code` and the original `cause`.
This example triggers eleven of them without sending a transaction and shows how to catch each by
class.

| Class | Code | When |
|---|---|---|
| `SpieldValidationError` | `validation_error` | Bad input, a matured series, a quote the pool cannot fill. Caught before any write |
| `SpieldSignerError` | `signer_error` | No signer, an invalid secret key, or the wallet refused |
| `SpieldContractError` | `contract_error` | The contract would revert (simulation failed). The message is translated to plain English |
| `SpieldRpcError` | `rpc_error` | Submission or confirmation failed |
| `SpieldConfigurationError` | `configuration_error` | Unknown series id, bad client options |
| `SpieldSdkError` | varies | The base class. A multi-step action that fails after an earlier step confirmed throws a plain `SpieldSdkError` whose message lists the confirmed hashes |

Check `instanceof` on the subclasses first, then fall back to the base class.

Read-only: nothing here reaches a signer or sends a transaction.

## Run

```bash
pnpm install
pnpm start
```

From the SDK root, without installing the example:

```bash
npx tsx examples/error-handling/src/main.ts
```
