/**
 * Lists every series the SDK knows and reads live market data for each one.
 * Read-only: no signer, no transactions.
 */
import { SpieldClient } from '@spield/sdk';

const spield = new SpieldClient();
await spield.loadSeries(); // adds series launched after this SDK version

// listSeries() needs no network call. getInfo() is the live read, so run them in parallel.
const summaries = spield.listSeries();
const reads = await Promise.allSettled(summaries.map((s) => spield.series(s.id).getInfo()));

summaries.forEach((summary, i) => {
  const read = reads[i];
  const days = summary.status === 'live' ? `${summary.daysToMaturity}d left` : 'matured';
  console.log(`\n${summary.name}  (${summary.id}, ${summary.source}, ${summary.asset})`);
  console.log(`  maturity ${summary.maturityDate.toISOString().slice(0, 10)}  ${days}`);

  if (read.status === 'rejected') {
    console.log(`  could not read: ${read.reason instanceof Error ? read.reason.message : read.reason}`);
    return;
  }
  const info = read.value;
  console.log(`  implied fixed APY  ${info.impliedApyPct === null ? 'n/a' : `${info.impliedApyPct.toFixed(2)}%`}`);
  console.log(`  PT price           ${info.ptPrice === null ? 'n/a' : `${info.ptPrice.toFixed(4)} ${summary.asset}`}`);
  console.log(`  market liquidity   ${info.liquidity.formatted} ${summary.asset}`);
  console.log(`  TVL                ${info.tvl.formatted} ${summary.asset}`);
  console.log(`  deposit headroom   ${info.depositHeadroom ? `${info.depositHeadroom.formatted} ${summary.asset}` : 'uncapped'}`);
  if (info.fixedRateVaultPct !== null) console.log(`  fixed-rate vault   ${info.fixedRateVaultPct}%`);

  const open = Object.entries(info.actions).filter(([, on]) => on).map(([name]) => name);
  console.log(`  open actions       ${open.length ? open.join(', ') : 'none'}`);
  for (const warning of info.warnings) console.log(`  ! ${warning}`);
});
