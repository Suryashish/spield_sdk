# Protocol Health Example

Reads every high-level **protocol metric** in a single pass using `@spield/sdk`:

- Network config summary (contracts, URLs, decimals)
- SR exchange rate, TVL cap/headroom, assets, and pause state
- Yield-engine held/needed SR solvency and fee
- PT/SR market reserves, PT price, implied APY, and treasury state
- V2 vault inventory, liabilities, coupon capacity, and fixed rate

**No signer required** – fully read-only.

## Run

```bash
pnpm install
pnpm --filter spield-protocol-health-example start
```
