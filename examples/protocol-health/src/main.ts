import { SpieldClient, testnet } from '@spield/sdk';

const network = testnet();
const health = await new SpieldClient({ network }).current.protocol.getHealth();

console.log({
  contracts: network.v2?.contracts,
  sr: {
    exchangeRate: health.sr.exchangeRateNumber,
    totalAssetsUsdc: health.sr.totalAssets.formatted,
    paused: health.sr.paused,
  },
  yieldEngine: {
    solvent: health.yieldEngine.solvent,
    heldSr: health.yieldEngine.held.formatted,
    neededSr: health.yieldEngine.needed.formatted,
    yieldFeePct: health.yieldEngine.yieldFeePct,
  },
  market: {
    ptPrice: health.market.ptPriceNumber,
    impliedApyPct: health.market.impliedApyPct,
    ptReserve: health.market.ptReserve.formatted,
    srReserve: health.market.srReserve.formatted,
  },
  vault: {
    ratePct: health.vault.ratePct,
    ptInventory: health.vault.ptInventory.formatted,
    liability: health.vault.totalLiability.formatted,
  },
});
