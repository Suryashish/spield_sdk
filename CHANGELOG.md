# Changelog

## Unreleased

- Point the v2 Testnet config at the 2026-08-27 SR redeploy. The SDK was still pinned to the
  superseded stack recorded in `deploy_sr_testnet.state.pre-redeploy-20260827`, whose deposit cap is
  full (zero headroom), so wraps and deposits could not succeed. SR, strategy, yield engine, market,
  vault, router and the PT SAC all move, and the PT trustline asset becomes `SPLDPT6`.
- Assert the SR deposit-cap invariant in the Testnet read smoke instead of pinning a live headroom
  value that changes with every deposit.
- Fix a packaging defect that made the tarball uninstallable under npm: `@spield/sdk` declared
  itself as a `link:` dependency on a machine-local path, so `npm install` failed with
  `EUNSUPPORTEDPROTOCOL`.
- Drop the unused `dotenv` runtime dependency, so consumers only pull in `@stellar/stellar-sdk`.
- Fill in the unset `allowBuilds` placeholder in `pnpm-workspace.yaml`; `pnpm install` exited 1 with
  `ERR_PNPM_IGNORED_BUILDS` on a fresh clone.
- Stop type-checking `examples/sdk-test-app` from the root `tsconfig.json`; its browser wallet
  dependencies are not part of the root install, so `pnpm run typecheck` exited 2. The demo is still
  type-checked by its own `pnpm --dir examples/sdk-test-app run build`.
- Drop the unfulfilled `MIT` license declaration and its `files` entry; the package ships no
  license for now.

## 0.3.1

- Track the Testnet SR deposit-cap rollout with `SrState.depositCapReached`, while preserving the
  existing typed cap and headroom amounts.
- Verify the live 100 USDC cap and zero headroom without treating the cap as a withdrawal pause.

## 0.3.0

- Integrate the 2026-08-27 contract-source changes: Blend strategy reads, holder/LP/receipt
  keep-alives, caller-controlled LP `minShares`, resumable vault redemption state, and vault surplus.
- Detect the deployed old market ABI for zero-bound liquidity adds and normalize old vault
  receipts/stats so the latest SDK continues to work before the Testnet contracts are upgraded.
- Track the latest router deployment from `deploy_sr_testnet.state`.

## 0.2.0

- Add the current SR-based protocol under `client.current` / `client.v2`.
- Ship the live 2026-08-25 Testnet SR, yield-engine, PT/SR market, vault, router, PT, and USDC addresses.
- Add live-safe YT buy/sell orchestration, SR partial exits, v2 health/portfolio reads, and PT-only trustline setup.
- Keep the original v1 top-level clients for backward compatibility.

## 0.1.0

- Initial SDK scaffold for Spield Testnet fixed-rate vault, wrapper, market, tokens, portfolio, and protocol APIs.
