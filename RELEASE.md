# Release

1. Run `pnpm run test:all` (typecheck, unit and integration tests, build, package check, local e2e).
   With a funded disposable key, also run the Testnet suites (`pnpm run test:e2e:testnet`). Run the
   mainnet suite (`pnpm run test:e2e:mainnet`); it is read-only and needs no key.
2. Run `pnpm build`.
3. Run `npm pack --dry-run`.
4. Publish with `npm publish --access public`.

Each release should mention the Spield deployment/config it targets.

## Launching a new series (no SDK release needed)

Apps pick up a new series from the signed list hosted at
`https://www.spield.live/sdk/testnet-series.json`. To add one:

1. `pnpm run build` (the script reuses the SDK's own checks from `dist/`).
2. Describe the series. For a Blend series, turn its deploy state into an entry:
   `SPIELD_E2E_NETWORK_PASSPHRASE="Test SDF Network ; September 2015" node scripts/create-e2e-manifest.mjs <deploy.state> /tmp/s.json testnet-blend-4 "Blend USDC Series 4"`.
   For a USTRY series, write the entry by hand in the `UstrySeriesConfig` shape.
3. `node scripts/series-registry.mjs add /tmp/s.json` (updates `registry/testnet-series.json`).
4. `node scripts/series-registry.mjs sign` (signs with the `stellar keys` alias
   `spield_series_registry` into `website/frontendnew/public/sdk/testnet-series.json`).
5. Deploy the website (pushing `main` of the website repository deploys it in about two minutes),
   then `node scripts/series-registry.mjs verify`. It checks the signature and fails unless the live
   response carries `access-control-allow-origin: *`, which browsers need.

The site and browsers cache the file for up to 5 minutes, so a new series reaches apps within about
that long. At the next SDK release, also add the series to `TESTNET_SERIES` so it works offline.

**A published id never changes.** Clients never replace an entry they already have, and an old signed
file can be replayed to a fresh client, so changing an id's contracts would let a replay point it
back. If a published entry is wrong, publish the corrected series under a new id. The script refuses
to change a published id or drop a published series (`--force` overrides these, for use only before a
deploy), and always refuses to reuse a built-in id with different contracts.

**Signing keys.** Two keys are pinned in `src/registry.ts` (`TESTNET_REGISTRY_KEYS`): the one in use
(`spield_series_registry`) and a backup (`spield_series_registry_backup`). Keep the backup secret
offline (`stellar keys show spield_series_registry_backup`, store it, then remove it from this
machine). If the first key is lost, sign with the backup: no SDK release is needed.

If a key **leaks**, every SDK version that pins it keeps trusting it, and nothing can revoke that from
the server side. Someone holding the key and able to serve the file to a client (the web host, DNS, a
network position) could add new series ids pointing at their own contracts. They cannot change a
series the client already ships. Respond by shipping an SDK release that pins only the other key,
and tell integrators to upgrade.

## Mainnet series

The mainnet list works the same way, with `--network mainnet` on every command:

1. `pnpm run build`.
2. `SPIELD_E2E_NETWORK=mainnet node scripts/create-e2e-manifest.mjs <deploy_mainnet_seriesN.state> /tmp/s.json mainnet-blend-N "Blend USDC Series N"`.
3. `node scripts/series-registry.mjs add /tmp/s.json --network mainnet` (updates `registry/mainnet-series.json`).
4. `node scripts/series-registry.mjs sign --network mainnet` (signs with the `stellar keys` alias
   `spield_mainnet_series_registry` into `website/frontendnew/public/sdk/mainnet-series.json`).
5. Deploy the website, then `node scripts/series-registry.mjs verify --network mainnet`.
6. Add the series to `MAINNET_SERIES` at the next SDK release. The mainnet e2e suite picks its live
   or matured expectations from each series' expiry, so a new series needs no test edit beyond the
   id list in "uses the public network and its own series list".

A USTRY series has no deploy state file: write its entry from
`website/frontend/src/lib/ustry-v2-mainnet-<label>.json` and `ustry-market-mainnet-<label>.json`
(the 2026-11-27 series were exported from `MAINNET_SERIES` after a build, then `add`ed one by one).

The mainnet keys (`MAINNET_REGISTRY_KEYS` in `src/registry.ts`) are separate from the Testnet keys:
`spield_mainnet_series_registry` (in use) and `spield_mainnet_series_registry_backup` (move it
offline). A Testnet key, which is used often, can never add a mainnet series. A leaked mainnet key
is handled as above, with a release that pins only the other one.

Before adding a series, run the mainnet suite's wiring checks against it: every contract must point
at the others in the entry, and the PT SAC's `name()` must equal `ptAsset.code:ptAsset.issuer`.
