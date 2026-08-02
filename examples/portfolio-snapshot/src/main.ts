/**
 * Example: Portfolio Snapshot
 *
 * Demonstrates reading a complete portfolio for a given Stellar address:
 *   - Raw token balances (USDC, PT, YT) via client.tokens
 *   - PT/YT trustline status via client.tokens.getTrustlines
 *   - All open PT/YT wrapper positions via client.wrapper.getPositions
 *   - Solvency and maturity via client.protocol
 *   - All open fixed-rate vault receipts via client.vault.getOwnerReceipts
 *   - LP position via client.market.getLpPosition
 *   - Aggregated portfolio totals via client.portfolio.getPortfolio
 *
 * Set WALLET_ADDRESS in your environment or it defaults to the SDK's
 * simulation source (which won't have real balances on testnet).
 *
 * Read-only – no signer required.
 * Run: WALLET_ADDRESS=GABC... pnpm --filter spield-portfolio-snapshot-example start
 */

import { SpieldClient, testnet } from '@spield/sdk';

// ── Config ─────────────────────────────────────────────────────────────────────

const OWNER =
  process.env.WALLET_ADDRESS ??
  'GAJLQCVFZNVFBOWVXXWGXKB44FJX72CKAB45XANYPERPIKI5V5MXGWP5';

// Scan up to this many IDs looking for positions and receipts.
// Lower values speed up the example; raise them for wallets with many positions.
const MAX_SCAN = 20;

const client = new SpieldClient({ network: testnet() });

console.log('\n═══ Portfolio Snapshot ══════════════════════════════════════');
console.log(`  Network:  ${client.network.networkName}`);
console.log(`  Owner:    ${OWNER}`);
console.log(`  MaxScan:  ${MAX_SCAN} IDs`);

// ── 1. Token balances ─────────────────────────────────────────────────────────

console.log('\n─── Token Balances ──────────────────────────────────────────');
const balances = await client.tokens.getBalances({ owner: OWNER });
console.log(`  USDC: ${balances.usdc.formatted}`);
console.log(`  PT:   ${balances.pt.formatted}`);
console.log(`  YT:   ${balances.yt.formatted}`);

// ── 2. Trustline status ────────────────────────────────────────────────────────

console.log('\n─── Trustline Status ────────────────────────────────────────');
const trustlines = await client.tokens.getTrustlines({ owner: OWNER });
console.log(`  PT trustline: ${trustlines.pt ? '✓ set' : '✗ missing'}`);
console.log(`  YT trustline: ${trustlines.yt ? '✓ set' : '✗ missing'}`);
console.log(`  Ready to mint: ${trustlines.ready ? '✓ YES' : '✗ NO (run ensurePtYtTrustlines)'}`);

// ── 3. Protocol state ─────────────────────────────────────────────────────────

console.log('\n─── Protocol State ──────────────────────────────────────────');
const [paused, maturity, solvency] = await Promise.all([
  client.protocol.isPaused(),
  client.protocol.getMaturity(),
  client.protocol.getSolvency(),
]);
const maturityDate = new Date(maturity * 1000);
const daysLeft = Math.max(0, Math.floor((maturityDate.getTime() - Date.now()) / 86_400_000));

console.log(`  Status:       ${paused ? '⚠ PAUSED' : '✓ Active'}`);
console.log(`  Maturity:     ${maturityDate.toISOString()} (${daysLeft} days)`);
console.log(`  Solvent:      ${solvency.solvent ? '✓ YES' : '✗ NO'}`);
console.log(`  Backing:      ${solvency.backing.formatted} USDC`);
console.log(`  Principal:    ${solvency.principal.formatted} USDC`);
console.log(
  `  BackingRatio: ${solvency.backingRatio !== null ? solvency.backingRatio.toFixed(4) + 'x' : 'N/A'}`,
);

// ── 4. Wrapper positions (PT/YT minting) ──────────────────────────────────────

console.log('\n─── Wrapper Positions (PT/YT) ───────────────────────────────');
const positions = await client.wrapper.getPositions({
  owner: OWNER,
  maxScan: MAX_SCAN,
  missStreakLimit: 5,
});

if (positions.length === 0) {
  console.log('  No open wrapper positions found.');
} else {
  for (const pos of positions) {
    console.log(`\n  Position #${pos.positionId}:`);
    console.log(`    open:           ${pos.open}`);
    console.log(`    redeemable:     ${pos.redeemable ? '✓ YES' : 'Not yet'}`);
    console.log(`    principal:      ${pos.principal.formatted} USDC`);
    console.log(`    claimableYield: ${pos.claimableYield.formatted} USDC`);
    console.log(`    ptAmount:       ${pos.ptAmount.formatted} PT`);
    console.log(`    ytAmount:       ${pos.ytAmount.formatted} YT`);
  }
}

// ── 5. Fixed-rate vault receipts ───────────────────────────────────────────────

console.log('\n─── Fixed-Rate Vault Receipts ───────────────────────────────');
const receipts = await client.vault.getOwnerReceipts({
  owner: OWNER,
  maxScan: MAX_SCAN,
});

if (receipts.length === 0) {
  console.log('  No open vault receipts found.');
} else {
  for (const r of receipts) {
    const canRedeem = client.vault.canRedeemReceipt(r);
    console.log(`\n  Receipt #${r.receiptId}:`);
    console.log(`    principal:  ${r.principal.formatted} USDC`);
    console.log(`    payout:     ${r.payout.formatted} USDC`);
    console.log(`    rate:       ${r.ratePct.toFixed(2)}%`);
    console.log(`    maturity:   ${r.maturityDate.toISOString()}`);
    console.log(`    canRedeem:  ${canRedeem ? '✓ YES' : 'Not yet'}`);
  }
}

// ── 6. LP position ────────────────────────────────────────────────────────────

console.log('\n─── LP Position (Market) ────────────────────────────────────');
const lp = await client.market.getLpPosition({ owner: OWNER });

if (!lp) {
  console.log('  No LP position found.');
} else {
  console.log(`  LP Shares:  ${lp.shares.formatted}`);
  console.log(`  PT Claim:   ${lp.ptClaim.formatted} PT`);
  console.log(`  USDC Claim: ${lp.usdcClaim.formatted} USDC`);
}

// ── 7. Aggregated portfolio via client.portfolio ───────────────────────────────

console.log('\n─── Aggregated Portfolio Totals ─────────────────────────────');
const portfolio = await client.portfolio.getPortfolio({
  owner: OWNER,
  maxPositionScan: MAX_SCAN,
  maxReceiptScan: MAX_SCAN,
});

console.log(`  Wrapper positions: ${portfolio.wrapperPositions.length}`);
console.log(`  Fixed receipts:    ${portfolio.fixedReceipts.length}`);
console.log(`  LP position:       ${portfolio.lpPosition ? 'Yes' : 'None'}`);
console.log('\n  ── Totals ──');
console.log(`  principal:      ${portfolio.totals.principal.formatted} USDC`);
console.log(`  claimableYield: ${portfolio.totals.claimableYield.formatted} USDC`);
console.log(`  fixedPayout:    ${portfolio.totals.fixedPayout.formatted} USDC`);

console.log('\n✓ portfolio-snapshot example complete.\n');
