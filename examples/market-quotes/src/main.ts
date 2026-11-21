/**
 * Quotes every trade on one series at three sizes (0.1, 1 and 10). Read-only: no signer, no transactions.
 *
 *   SERIES_ID=testnet-ustry-2 pnpm start     # pick another series; default is the newest live Blend one
 *
 * Amounts are in the series asset (USDC for Blend). On a USTRY series, PT and YT amounts are USD face.
 */
import { SpieldClient } from '@spield/sdk';

const spield = new SpieldClient();
await spield.loadSeries(); // adds series launched after this SDK version
const series = spield.series(process.env.SERIES_ID || undefined);
const info = await series.getInfo();

const apy = info.impliedApyPct === null ? 'no rate yet' : `${info.impliedApyPct.toFixed(2)}% implied APY`;
console.log(`${series.name} (${series.id}): ${apy}`);
for (const warning of info.warnings) console.log(`  ! ${warning}`);
const open = Object.entries(info.actions).filter(([, on]) => on).map(([name]) => name);
console.log(`open actions: ${open.join(', ') || 'none'}`);

/** A quote that cannot be filled throws; show why instead of crashing the run. */
const show = <T>(label: string, result: PromiseSettledResult<T>, describe: (quote: T) => string) =>
  console.log(
    `  ${label.padEnd(8)}`,
    result.status === 'fulfilled' ? describe(result.value) : `unavailable: ${(result.reason as Error).message}`,
  );

for (const size of ['0.1', '1', '10']) {
  const [buyPt, sellPt, buyYt, sellYt] = await Promise.allSettled([
    series.quoteBuyPt({ amount: size }),
    series.quoteSellPt({ pt: size }),
    series.quoteBuyYt({ yt: size }),
    series.quoteSellYt({ yt: size }),
  ]);
  console.log(`\nsize ${size}`);
  show('buy PT', buyPt, (q) => `${q.amountIn.formatted} ${series.asset} -> ${q.ptOut.formatted} PT, locks ${q.fixedApyPct.toFixed(2)}% APY`);
  show('sell PT', sellPt, (q) => `${q.amountIn.formatted} PT -> ${q.amountOut.formatted} ${series.asset}`);
  show('buy YT', buyYt, (q) => `${q.amountOut.formatted} YT costs ${q.amountIn.formatted} ${series.asset}`);
  show('sell YT', sellYt, (q) => `${q.amountIn.formatted} YT -> ${q.amountOut.formatted} ${series.asset}`);
}
