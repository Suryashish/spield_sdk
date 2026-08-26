import { SpieldClient, testnet } from '@spield/sdk';

const owner = process.env.WALLET_ADDRESS ?? 'GDXHBXYT23MUJWOKNZLTRBYJA2H6LDIL2DVHJCVITEFKQK5QUT2LPBJF';
const spield = new SpieldClient({ network: testnet() }).current;
const portfolio = await spield.portfolio.getPortfolio({ owner, maxReceiptScan: 20 });

console.log({
  owner,
  balances: Object.fromEntries(
    Object.entries(portfolio.balances).map(([symbol, amount]) => [symbol, amount.formatted]),
  ),
  srAsUsdc: portfolio.srAsUsdc.formatted,
  claimableYieldSr: portfolio.claimableYield.formatted,
  claimableYieldUsdc: portfolio.claimableYieldAsUsdc.formatted,
  withdrawnYieldSr: portfolio.interest.withdrawn.formatted,
  hasPtTrustline: portfolio.hasPtTrustline,
  lpShares: portfolio.lpPosition.shares.formatted,
  fixedReceipts: portfolio.fixedReceipts.length,
});
