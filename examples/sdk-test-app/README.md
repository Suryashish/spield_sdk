# Spield SDK Test Console

A deliberately plain browser app for manually exercising every current `client.current` / `client.v2`
SDK method against Stellar Testnet.

## Run

From `spield_sdk`:

```bash
pnpm --dir examples/sdk-test-app install
pnpm --dir examples/sdk-test-app dev
```

Open the URL shown by Vite and choose a wallet from the same connector used by the Spield Protocol
frontend: Freighter, xBull, Rabet, Hana, LOBSTR, or Albedo. Reads do not require a wallet. Every
action logs its supplied parameters, result, and error in the on-page console.

`WRITE` actions submit a real Testnet transaction after wallet approval. Use a disposable funded
account and test-sized values. The app defaults to no-slippage floors only where the SDK supports
them; set a sensible explicit floor before testing a value-moving route.

The app targets the current SR stack only. Legacy v1 SDK namespaces are intentionally omitted.
