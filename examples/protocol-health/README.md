# Protocol Health Example

Reads every high-level **protocol metric** in a single pass using `@spield/sdk`:

- Network config summary (contracts, URLs, decimals)
- Solvency status (backing vs principal, backing ratio)
- Current yield strategy rate
- Protocol pause state
- Maturity timestamp and countdown
- Vault stats (PT/YT inventory, rate, capacity)
- Market stats (reserves, implied APY, fee)
- Quick buy/sell PT quotes and vault fixed-rate quote

**No signer required** – fully read-only.

## Run

```bash
pnpm install
pnpm --filter spield-protocol-health-example start
```

## What you'll see

```
══ Network Config ═══════════
{ key: 'testnet', networkName: 'TESTNET', decimals: 7, … }

══ Protocol Health ══════════
Solvency:  backing: '…', solvent: true, backingRatio: 1.25x
Status:    ✓ Active
Maturity:  2025-12-31T00:00:00.000Z (183 days)
…

══ Vault Stats ══════════════
{ ptInventory: '…', ratePct: '5.00%', … }

══ Market Stats ═════════════
{ ptPrice: '0.952381', impliedApy: '5.00%', … }

✓ protocol-health example complete.
```
