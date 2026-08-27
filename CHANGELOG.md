# Changelog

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
