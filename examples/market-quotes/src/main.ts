import { SpieldClient, testnet } from '@spield/sdk';

const market = new SpieldClient({ network: testnet() }).current.market;
const stats = await market.getStats();

console.log({
  ptReserve: stats.ptReserve.formatted,
  srReserve: stats.srReserve.formatted,
  assetReserveUsdc: stats.assetReserve.formatted,
  ptPrice: stats.ptPriceNumber,
  impliedApyPct: stats.impliedApyPct,
  expiry: stats.expiryDate.toISOString(),
});

for (const amount of ['1', '10', '100']) {
  const [buyPt, sellPt, buyYt, sellYt] = await Promise.all([
    market.quoteBuyPt({ srIn: amount }),
    market.quoteSellPt({ ptIn: amount }),
    market.quoteBuyYt({ ytOut: amount }),
    market.quoteSellYt({ ytIn: amount }),
  ]);
  console.log({
    amount,
    ptForSr: buyPt.output.formatted,
    srForPt: sellPt.output.formatted,
    srCostForYt: buyYt.output.formatted,
    srForYt: sellYt.output.formatted,
  });
}
