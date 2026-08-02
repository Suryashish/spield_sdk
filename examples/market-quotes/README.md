# Market Quotes Example

Demonstrates every **read operation** on the PT market using `@spield/sdk`:

- Full market stats (reserves, implied APY, fee BPS, maturity)
- Buy-PT quotes for multiple USDC input amounts
- Sell-PT quotes for multiple PT input amounts
- Buy-YT preview (net USDC cost after the PT-sell leg)
- LP position lookup
- `toBaseUnits` / `fromBaseUnits` utility round-trip

**No signer required** – fully read-only.

## Run

```bash
pnpm install
pnpm --filter spield-market-quotes-example start
```

## What you'll see

```
═══ Market Stats ════════════════════════════════════════════
{ ptReserve: '…', usdcReserve: '…', impliedApy: '5.00%', … }

═══ Buy-PT Quote ════════════════════════════════════════════
     1 USDC  →     1.0526… PT   (4.99% discount)
    10 USDC  →    10.526… PT   (4.99% discount)
  …

═══ Sell-PT Quote ═══════════════════════════════════════════
     1 PT    →     0.952… USDC
  …

═══ Buy-YT Preview ══════════════════════════════════════════
{ ytAmount: '10 YT', usdcRecovered: '9.52… USDC', netCost: '0.47… USDC' }
  …

✓ market-quotes example complete.
```
