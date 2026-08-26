# Portfolio Snapshot Example

Reads the complete state of a Stellar wallet using `@spield/sdk`:

- USDC, SR, PT, and contract-token YT balances
- SR's current USDC value
- Current and lifetime YT interest
- The single PT trustline status (YT has no trustline)
- PT/SR LP position and open v2 fixed-rate receipts

**No signer required** – fully read-only.

## Run

```bash
pnpm install

# Optional: set a testnet wallet address to inspect
WALLET_ADDRESS=GABC... pnpm --filter spield-portfolio-snapshot-example start

# Without WALLET_ADDRESS, uses the deployed testnet admin/LP account
pnpm --filter spield-portfolio-snapshot-example start
```
