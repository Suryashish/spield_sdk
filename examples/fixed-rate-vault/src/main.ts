/**
 * The Blend fixed-rate vault: quote a deposit, then read a wallet's receipts. Read-only.
 *
 *   SERIES_ID=testnet-blend-3 WALLET_ADDRESS=G... pnpm start
 */
import { SpieldClient } from '@spield/sdk';

const owner = process.env.WALLET_ADDRESS ?? 'GDXHBXYT23MUJWOKNZLTRBYJA2H6LDIL2DVHJCVITEFKQK5QUT2LPBJF';
const spield = new SpieldClient();
await spield.loadSeries(); // adds series launched after this SDK version

// blendSeries() narrows the type so `fixedRate` is available. It throws for a USTRY id.
const series = spield.blendSeries(process.env.SERIES_ID || undefined);
const info = await series.getInfo();

console.log(`${series.name} (${series.id}), vault rate ${info.fixedRateVaultPct ?? 'n/a'}%`);
console.log(`deposits open: ${info.actions.fixedRateDeposit}`);
for (const warning of info.warnings) console.log(`  ! ${warning}`);

if (info.actions.fixedRateDeposit) {
  for (const amount of ['10', '100']) {
    const quote = await series.fixedRate.quote({ amount });
    console.log(`  deposit ${quote.amountIn.formatted} USDC -> ${quote.payout.formatted} USDC at maturity (${quote.ratePct}%)`);
  }
}

const position = await series.getPosition({ owner });
console.log(`\nreceipts for ${owner}: ${position.fixedRateReceipts.length}`);
for (const r of position.fixedRateReceipts) {
  console.log(
    `  #${r.receiptId}  principal ${r.principal.formatted}, payout ${r.payout.formatted}, still owed ${r.remaining.formatted}` +
      `${r.redeemable ? ', redeemable now' : ', not matured'}`,
  );
}
