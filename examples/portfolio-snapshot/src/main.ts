/**
 * One wallet's holdings across every series, live and matured. Read-only.
 *
 *   WALLET_ADDRESS=G... pnpm start
 */
import { SpieldClient } from '@spield/sdk';

const owner = process.env.WALLET_ADDRESS ?? 'GDXHBXYT23MUJWOKNZLTRBYJA2H6LDIL2DVHJCVITEFKQK5QUT2LPBJF';
const spield = new SpieldClient();
await spield.loadSeries(); // adds series launched after this SDK version

// Positions come back only for series where the wallet holds something.
const portfolio = await spield.getPortfolio({ owner });

console.log(`wallet ${portfolio.owner}`);
if (portfolio.positions.length === 0) console.log('  no positions in any series');

for (const p of portfolio.positions) {
  const series = spield.series(p.seriesId);
  console.log(`\n${series.name} (${p.seriesId}, ${series.summary().status})`);
  console.log(`  PT ${p.pt.formatted}   YT ${p.yt.formatted}   ${p.asset} in wallet ${p.assetBalance.formatted}`);
  console.log(`  redeemable now      ${p.redeemable.formatted} ${p.asset}`);
  console.log(`  claimable yield     ${p.claimableYield.formatted} ${p.asset}`);
  console.log(`  estimated value     ${p.estimatedValue.formatted} ${p.asset}`);
  if (p.lp) console.log(`  LP shares           ${p.lp.shares.formatted} (worth ${p.lp.value.formatted} ${p.asset})`);
  for (const r of p.fixedRateReceipts) {
    console.log(`  receipt #${r.receiptId}        ${r.principal.formatted} -> ${r.payout.formatted} at ${r.ratePct}%${r.redeemable ? ', redeemable' : ''}`);
  }
  if (p.needsTrustline) console.log('  needs a trustline before it can receive PT or the asset');
}

// Totals are per asset: USDC and USTRY are never added together.
for (const [asset, total] of Object.entries(portfolio.totals)) console.log(`\ntotal ${asset}: ${total.formatted}`);

// A series that could not be read does not hide the rest of the portfolio.
for (const e of portfolio.errors) console.log(`could not read ${e.seriesId}: ${e.message}`);
