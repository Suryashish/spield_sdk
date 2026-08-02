/**
 * Example: Protocol Health Dashboard
 *
 * Shows how to read every high-level protocol metric in a single pass:
 *   - Solvency status (backing vs principal)
 *   - Current yield strategy rate
 *   - Protocol pause status
 *   - Protocol maturity
 *   - Vault stats (inventory, rate, capacity)
 *   - Wrapper stats (positions, solvency)
 *   - Network config summary
 *
 * Read-only – no signer required.
 * Run: pnpm --filter spield-protocol-health-example start
 */

import {
  SpieldClient,
  testnet,
  mainnetPreview,
  fromBaseUnits,
  STELLAR_NETWORK_PASSPHRASES,
} from '@spield/sdk';

// ── Helpers ────────────────────────────────────────────────────────────────────

function banner(title: string) {
  const bar = '═'.repeat(60);
  console.log(`\n${bar}`);
  console.log(`  ${title}`);
  console.log(bar);
}

function formatDate(ts: number): string {
  return ts > 0
    ? new Date(ts * 1000).toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC'
    : 'N/A';
}

// ── 1. Network config summary ──────────────────────────────────────────────────

banner('Network Config');
const network = testnet();
console.log({
  key:              network.key,
  networkName:      network.networkName,
  rpcUrl:           network.rpcUrl,
  horizonUrl:       network.horizonUrl,
  explorerUrl:      network.explorerUrl,
  decimals:         network.decimals,
  vaultContract:    network.contracts.vault,
  wrapperContract:  network.contracts.wrapper,
  marketContract:   network.contracts.market,
  usdcContract:     network.contracts.usdc,
});

// Verify the passphrase constant
console.log('\nPassphrase constants:');
console.log('  TESTNET:', STELLAR_NETWORK_PASSPHRASES.TESTNET);
console.log('  PUBLIC: ', STELLAR_NETWORK_PASSPHRASES.PUBLIC);
console.log('  Testnet and mainnet configs differ:', testnet().rpcUrl !== mainnetPreview().rpcUrl);

// ── 2. Create client ────────────────────────────────────────────────────────────

const client = new SpieldClient({ network });

// ── 3. Protocol-level health (uses client.protocol) ────────────────────────────

banner('Protocol Health  (client.protocol)');

// Fetch all protocol metrics concurrently
const [solvency, paused, maturity, currentRate] = await Promise.all([
  client.protocol.getSolvency(),
  client.protocol.isPaused(),
  client.protocol.getMaturity(),
  client.protocol.getCurrentRate(),
]);

const daysToMaturity = Math.max(
  0,
  Math.floor((maturity * 1000 - Date.now()) / 86_400_000),
);

console.log('\nSolvency:');
console.log('  backing:      ', solvency.backing.formatted, 'USDC');
console.log('  principal:    ', solvency.principal.formatted, 'USDC');
console.log('  unclaimed:    ', solvency.unclaimed.formatted, 'USDC');
console.log('  solvent:      ', solvency.solvent ? '✓ YES' : '✗ NO');
console.log(
  '  backingRatio: ',
  solvency.backingRatio !== null
    ? solvency.backingRatio.toFixed(4) + 'x'
    : 'N/A (no principal)',
);

console.log('\nProtocol state:');
console.log('  isPaused:      ', paused ? '⚠ PAUSED' : '✓ Active');
console.log('  maturity:      ', formatDate(maturity));
console.log('  daysToMaturity:', daysToMaturity);
console.log(
  '  currentRate:   ',
  currentRate !== null
    ? fromBaseUnits(currentRate, 12) + ' (scalar-12)'
    : 'N/A (strategy unavailable)',
);

// ── 4. Vault stats ────────────────────────────────────────────────────────────

banner('Vault Stats  (client.vault.getStats)');
const vaultStats = await client.vault.getStats();

console.log({
  ptInventory:    vaultStats.ptInventory.formatted    + ' PT',
  ytInventory:    vaultStats.ytInventory.formatted    + ' YT',
  totalLiability: vaultStats.totalLiability.formatted + ' USDC',
  couponCapacity: vaultStats.couponCapacity.formatted + ' PT',
  rateBps:        vaultStats.rateBps,
  ratePct:        vaultStats.ratePct.toFixed(2) + '%',
  maturity:       vaultStats.maturityDate.toISOString(),
});

// Rate comparison: does vault rate match protocol's current strategy rate?
if (currentRate !== null) {
  const strategyRatePct = Number(fromBaseUnits(currentRate, 12)) * 100;
  const vaultRatePct    = vaultStats.ratePct;
  console.log('\nRate comparison:');
  console.log('  Strategy rate (APY): ', strategyRatePct.toFixed(2) + '%');
  console.log('  Vault fixed rate:    ', vaultRatePct.toFixed(2) + '%');
}

// ── 5. Market stats ───────────────────────────────────────────────────────────

banner('Market Stats  (client.market.getStats)');
const marketStats = await client.market.getStats();

console.log({
  ptReserve:     marketStats.ptReserve.formatted   + ' PT',
  usdcReserve:   marketStats.usdcReserve.formatted + ' USDC',
  totalShares:   marketStats.totalShares.formatted + ' LP',
  ptPrice:       marketStats.ptPriceNumber.toFixed(6),
  impliedApy:    marketStats.impliedApyPct.toFixed(2) + '%',
  feeBps:        marketStats.feeBps + ' bps',
  maturity:      marketStats.maturityDate.toISOString(),
});

// Sanity: market maturity should match vault maturity
const maturityMatch = vaultStats.maturity === marketStats.maturity;
console.log('\n  Vault/Market maturity match:', maturityMatch ? '✓' : '✗ MISMATCH');

// ── 6. Quick-quote snapshot ────────────────────────────────────────────────────

banner('Quick Quote Snapshot');

const [quote100, sellQuote100] = await Promise.all([
  client.market.quoteBuyPt({ usdcIn: '100' }),
  client.market.quoteSellPt({ ptIn: '100' }),
]);

console.log('Buy  100 USDC → ', quote100.output.formatted, 'PT');
console.log('Sell 100 PT   → ', sellQuote100.output.formatted, 'USDC');

// Fixed-rate vault quote for 100 USDC
const vaultQuote = await client.vault.quoteFixedRate({ amount: '100' });
console.log('\nFixed-rate vault deposit of 100 USDC:');
console.log('  payout:   ', vaultQuote.payout.formatted, 'USDC');
console.log('  coupon:   ', vaultQuote.coupon.formatted, 'USDC');
console.log('  rate:     ', vaultQuote.ratePct.toFixed(2) + '%');
console.log('  maturity: ', vaultQuote.maturityDate?.toISOString() ?? 'N/A');

console.log('\n✓ protocol-health example complete.\n');
