import { describe, expect, it } from 'vitest';
import { testnet } from '../../src/config';
import { MarketClient } from '../../src/market';
import { PortfolioClient } from '../../src/portfolio';
import { TokensClient } from '../../src/tokens';
import { VaultClient } from '../../src/vault';
import { WrapperClient } from '../../src/wrapper';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';

const network = testnet();
const owner = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const responses: Record<string, unknown> = {
  quote: [105000000n, 5000000n, 500],
  stats: { pt_inventory: 1n, yt_inventory: 2n, total_liability: 3n, coupon_capacity: 4n, rate_bps: 500n, maturity: 2_000_000_000n },
  get_receipt: { owner, principal: 10000000n, payout: 10500000n, rate_bps: 500n, maturity: 2_000_000_000n, open: true },
  position_value: { principal: 10000000n, claimable_yield: 2n, pt_amount: 10000000n, yt_amount: 10000000n, open: true },
  get_position: { owner, principal: 10000000n, claimable_yield: 2n, pt_amount: 10000000n, yt_amount: 10000000n, open: true },
  maturity: 2_000_000_000n,
  solvency: [10n, 8n, 2n],
  current_rate: 1_000_000_000_000n,
  is_paused: false,
  reserves: [100n, 200n], pt_price: 900_000_000_000n, implied_apy: 50_000_000_000n, fee_bps: 30n, total_shares: 10n,
  quote_usdc_for_pt: 90n, quote_pt_for_usdc: 80n,
  lp_position: [1n, 2n, 3n], balance: 7n,
};

const fake = () => new FakeSoroban((method) => responses[method]);

describe('client namespace integration', () => {
  it('maps vault reads and write arguments', async () => {
    const rpc = fake();
    const vault = new VaultClient(network, rpc as never, testSigner());
    expect((await vault.quoteFixedRate({ amount: '1' })).ratePct).toBe(5);
    expect((await vault.getReceipt({ receiptId: 0 }))?.payout.formatted).toBe('1.05');
    await vault.deposit({ amount: '1' });
    expect(rpc.writes.at(-1)?.method).toBe('deposit');
  });

  it('maps wrapper and market reads and write methods', async () => {
    const rpc = fake();
    const wrapper = new WrapperClient(network, rpc as never, testSigner());
    const market = new MarketClient(network, rpc as never, testSigner());
    expect((await wrapper.getSolvency()).solvent).toBe(true);
    expect((await wrapper.getCurrentRate())).toBe(1_000_000_000_000n);
    await wrapper.mint({ amount: '1' });
    await wrapper.claimYield({ positionId: 0 });
    await wrapper.redeemPt({ positionId: 0, amount: '1' });
    await wrapper.combineAndRedeem({ positionId: 0, amount: '1' });
    expect(rpc.writes.map((call) => call.method)).toEqual(['mint', 'claim_yield', 'redeem_pt', 'combine_and_redeem']);
    expect((await market.getStats()).impliedApyPct).toBe(5);
    expect((await market.previewBuyYt({ usdcIn: '1' })).netCost.raw).toBe(9999920n);
    await market.buyPt({ usdcIn: '1', minPtOut: '0.1' });
    await market.sellPt({ ptIn: '1', minUsdcOut: '0.1' });
    expect(rpc.writes.slice(-2).map((call) => call.method)).toEqual(['swap_exact_usdc_for_pt', 'swap_exact_pt_for_usdc']);
  });

  it('aggregates portfolio values through public clients', async () => {
    const rpc = fake();
    const wrapper = new WrapperClient(network, rpc as never, testSigner());
    const vault = new VaultClient(network, rpc as never, testSigner());
    const market = new MarketClient(network, rpc as never, testSigner());
    const tokens = new TokensClient(network, rpc as never, { getTrustlines: async () => ({ pt: true, yt: true, ready: true }) } as never);
    const portfolio = new PortfolioClient(tokens, wrapper, vault, market, 7);
    const result = await portfolio.getPortfolio({ owner, maxPositionScan: 1, maxReceiptScan: 1 });
    expect(result.balances.usdc.raw).toBe(7n);
    expect(result.wrapperPositions).toHaveLength(1);
    expect(result.fixedReceipts).toHaveLength(1);
    expect(result.lpPosition?.shares.raw).toBe(1n);
  });
});
