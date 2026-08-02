/**
 * Example: Market Quotes
 *
 * Demonstrates every read operation on the PT market:
 *   - Full market stats (reserves, implied APY, fee, maturity)
 *   - Buy-PT quote (USDC → PT)
 *   - Sell-PT quote (PT → USDC)
 *   - Buy-YT preview (net cost after PT leg)
 *   - LP position lookup
 *
 * This is a read-only example – no signer required.
 * Run: pnpm --filter spield-market-quotes-example start
 */

import { SpieldClient, testnet, fromBaseUnits, toBaseUnits } from '@spield/sdk';

// ── 1. Create a read-only client ─────────────────────────────────────────────

const client = new SpieldClient({ network: testnet() });

// ── 2. Market stats ───────────────────────────────────────────────────────────

console.log('\n═══ Market Stats ════════════════════════════════════════════');
const stats = await client.market.getStats();

const daysToMaturity = Math.max(
  0,
  Math.floor((stats.maturityDate.getTime() - Date.now()) / 86_400_000),
);

console.log({
  ptReserve:     stats.ptReserve.formatted   + ' PT',
  usdcReserve:   stats.usdcReserve.formatted + ' USDC',
  totalShares:   stats.totalShares.formatted + ' LP',
  ptPrice:       stats.ptPriceNumber.toFixed(6),        // e.g. 0.952381
  impliedApy:    stats.impliedApyPct.toFixed(2) + '%',  // e.g. 5.00%
  feeBps:        stats.feeBps + ' bps (' + (stats.feeBps / 100).toFixed(2) + '%)',
  maturity:      stats.maturityDate.toISOString(),
  daysToMaturity,
});

// ── 3. Buy-PT quote ───────────────────────────────────────────────────────────

console.log('\n═══ Buy-PT Quote ════════════════════════════════════════════');
const usdcAmounts = ['1', '10', '100', '1000'];

for (const usdcIn of usdcAmounts) {
  const quote = await client.market.quoteBuyPt({ usdcIn });
  const ptOut = quote.output.formatted;
  const discount = (1 - Number(usdcIn) / Number(ptOut)) * 100;
  console.log(
    `  ${usdcIn.padStart(6)} USDC  →  ${ptOut.padStart(12)} PT   (${discount.toFixed(2)}% discount)`,
  );
}

// ── 4. Sell-PT quote ──────────────────────────────────────────────────────────

console.log('\n═══ Sell-PT Quote ═══════════════════════════════════════════');
const ptAmounts = ['1', '10', '100', '1000'];

for (const ptIn of ptAmounts) {
  const quote = await client.market.quoteSellPt({ ptIn });
  const usdcOut = quote.output.formatted;
  console.log(
    `  ${ptIn.padStart(6)} PT    →  ${usdcOut.padStart(12)} USDC`,
  );
}

// ── 5. Buy-YT preview ─────────────────────────────────────────────────────────

console.log('\n═══ Buy-YT Preview ══════════════════════════════════════════');
const ytInputs = ['10', '50', '100'];

for (const usdcIn of ytInputs) {
  const preview = await client.market.previewBuyYt({ usdcIn });
  console.log({
    usdcIn,
    ytAmount:     preview.ytAmount.formatted   + ' YT',
    usdcRecovered: preview.usdcRecovered.formatted + ' USDC recovered',
    netCost:      preview.netCost.formatted    + ' USDC net cost',
  });
}

// ── 6. LP position (example address — will return null on testnet) ─────────────

console.log('\n═══ LP Position ═════════════════════════════════════════════');
// Use the SDK's own simulation source address as an example
const exampleAddress = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const lp = await client.market.getLpPosition({ owner: exampleAddress });

if (lp) {
  console.log({
    shares:    lp.shares.formatted    + ' LP',
    ptClaim:   lp.ptClaim.formatted   + ' PT',
    usdcClaim: lp.usdcClaim.formatted + ' USDC',
  });
} else {
  console.log('  No LP position found for this address (expected on testnet).');
}

// ── 7. Raw amount utilities (demonstrating SDK exports) ───────────────────────

console.log('\n═══ Amount Utilities ════════════════════════════════════════');
const raw = toBaseUnits('42.1234567', 7);
console.log(`  toBaseUnits('42.1234567', 7) = ${raw}n`);
console.log(`  fromBaseUnits(${raw}, 7)     = '${fromBaseUnits(raw, 7)}'`);

console.log('\n✓ market-quotes example complete.\n');
