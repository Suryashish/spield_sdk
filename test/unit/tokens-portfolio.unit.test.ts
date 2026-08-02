/**
 * Unit tests for TokensClient and PortfolioClient using FakeSoroban.
 */
import { describe, expect, it } from 'vitest';
import { testnet } from '../../src/config';
import { MarketClient } from '../../src/market';
import { PortfolioClient } from '../../src/portfolio';
import { TokensClient } from '../../src/tokens';
import { VaultClient } from '../../src/vault';
import { WrapperClient } from '../../src/wrapper';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';

const network = testnet();
const OWNER = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const MATURITY_TS = 2_000_000_000;

// ─── TokensClient ─────────────────────────────────────────────────────────────

describe('TokensClient.getBalance', () => {
  const makeTokens = (balanceRaw: bigint) => {
    const rpc = new FakeSoroban(() => balanceRaw);
    const fakeHorizon = {
      getTrustlines: async () => ({ pt: true, yt: true, ready: true }),
      setupTrustlines: async () => null,
    };
    return new TokensClient(network, rpc as never, fakeHorizon as never);
  };

  it('returns USDC balance correctly', async () => {
    const tokens = makeTokens(50_000_000n);
    const bal = await tokens.getBalance({ token: 'USDC', owner: OWNER });
    expect(bal.raw).toBe(50_000_000n);
    expect(bal.symbol).toBe('USDC');
    expect(bal.formatted).toBe('5');
  });

  it('returns PT balance correctly', async () => {
    const tokens = makeTokens(10_000_000n);
    const bal = await tokens.getBalance({ token: 'PT', owner: OWNER });
    expect(bal.symbol).toBe('PT');
    expect(bal.raw).toBe(10_000_000n);
  });

  it('returns YT balance correctly', async () => {
    const tokens = makeTokens(20_000_000n);
    const bal = await tokens.getBalance({ token: 'YT', owner: OWNER });
    expect(bal.symbol).toBe('YT');
    expect(bal.raw).toBe(20_000_000n);
  });

  it('returns zero balance when the contract throws', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('no trustline'); });
    const fakeHorizon = { getTrustlines: async () => ({ pt: false, yt: false, ready: false }) };
    const tokens = new TokensClient(network, rpc as never, fakeHorizon as never);
    const bal = await tokens.getBalance({ token: 'USDC', owner: OWNER });
    expect(bal.raw).toBe(0n);
  });
});

describe('TokensClient.getBalances', () => {
  it('fetches all three balances in parallel', async () => {
    const rpc = new FakeSoroban(() => 7_000_000n);
    const fakeHorizon = { getTrustlines: async () => ({ pt: true, yt: true, ready: true }) };
    const tokens = new TokensClient(network, rpc as never, fakeHorizon as never);
    const bals = await tokens.getBalances({ owner: OWNER });
    expect(bals.usdc.raw).toBe(7_000_000n);
    expect(bals.pt.raw).toBe(7_000_000n);
    expect(bals.yt.raw).toBe(7_000_000n);
  });
});

describe('TokensClient.getTrustlines', () => {
  it('delegates to the HorizonClient', async () => {
    const rpc = new FakeSoroban(() => 0n);
    const fakeHorizon = {
      getTrustlines: async (_addr: string) => ({ pt: true, yt: false, ready: false }),
    };
    const tokens = new TokensClient(network, rpc as never, fakeHorizon as never);
    const tl = await tokens.getTrustlines({ owner: OWNER });
    expect(tl.pt).toBe(true);
    expect(tl.yt).toBe(false);
    expect(tl.ready).toBe(false);
  });
});

describe('TokensClient.ensurePtYtTrustlines', () => {
  it('returns null when trustlines are already set up', async () => {
    const rpc = new FakeSoroban(() => 0n);
    const fakeHorizon = {
      getTrustlines: async () => ({ pt: true, yt: true, ready: true }),
      setupTrustlines: async () => null,
    };
    const tokens = new TokensClient(network, rpc as never, fakeHorizon as never, testSigner(OWNER));
    const result = await tokens.ensurePtYtTrustlines({ owner: OWNER });
    expect(result).toBeNull();
  });

  it('throws when no signer and no owner provided', async () => {
    const rpc = new FakeSoroban(() => 0n);
    const fakeHorizon = {
      getTrustlines: async () => ({ pt: false, yt: false, ready: false }),
      setupTrustlines: async () => null,
    };
    const tokens = new TokensClient(network, rpc as never, fakeHorizon as never); // no signer
    await expect(tokens.ensurePtYtTrustlines({})).rejects.toThrow();
  });
});

// ─── PortfolioClient ─────────────────────────────────────────────────────────

const positionRaw = {
  owner: OWNER,
  principal: 10_000_000n,
  claimable_yield: 200_000n,
  pt_amount: 10_000_000n,
  yt_amount: 10_000_000n,
  open: true,
};

const receiptRaw = {
  owner: OWNER,
  principal: 10_000_000n,
  payout: 10_500_000n,
  rate_bps: 500n,
  maturity: BigInt(MATURITY_TS),
  open: true,
};

const marketResponses: Record<string, unknown> = {
  reserves: [100_000_000n, 200_000_000n],
  pt_price: 900_000_000_000n,
  implied_apy: 50_000_000_000n,
  fee_bps: 30n,
  maturity: BigInt(MATURITY_TS),
  total_shares: 10_000_000n,
  lp_position: [5_000_000n, 6_000_000n, 7_000_000n],
  quote_pt_for_usdc: 8_900_000n,
};

const wrapperResponses: Record<string, unknown> = {
  position_value: positionRaw,
  get_position: positionRaw,
  maturity: BigInt(MATURITY_TS),
};

const vaultResponses: Record<string, unknown> = {
  stats: {
    pt_inventory: 1n,
    yt_inventory: 2n,
    total_liability: 3n,
    coupon_capacity: 4n,
    rate_bps: 500n,
    maturity: BigInt(MATURITY_TS),
  },
  get_receipt: receiptRaw,
};

describe('PortfolioClient.getPortfolio', () => {
  const buildPortfolio = (maxPositionScan = 1, maxReceiptScan = 1) => {
    const wrapRpc = new FakeSoroban((method) => wrapperResponses[method]);
    const vaultRpc = new FakeSoroban((method) => vaultResponses[method]);
    const marketRpc = new FakeSoroban((method) => marketResponses[method]);
    const tokenRpc = new FakeSoroban(() => 7_000_000n);

    const fakeHorizon = { getTrustlines: async () => ({ pt: true, yt: true, ready: true }) };
    const wrapper = new WrapperClient(network, wrapRpc as never, testSigner(OWNER));
    const vault = new VaultClient(network, vaultRpc as never, testSigner(OWNER));
    const market = new MarketClient(network, marketRpc as never, testSigner(OWNER));
    const tokens = new TokensClient(network, tokenRpc as never, fakeHorizon as never);
    return new PortfolioClient(tokens, wrapper, vault, market, 7);
  };

  it('returns the owner address', async () => {
    const portfolio = buildPortfolio();
    const result = await portfolio.getPortfolio({ owner: OWNER, maxPositionScan: 1, maxReceiptScan: 1 });
    expect(result.owner).toBe(OWNER);
  });

  it('aggregates wrapper positions', async () => {
    const portfolio = buildPortfolio(2);
    const result = await portfolio.getPortfolio({ owner: OWNER, maxPositionScan: 2, maxReceiptScan: 1 });
    expect(result.wrapperPositions).toHaveLength(2);
  });

  it('aggregates fixed receipts', async () => {
    const portfolio = buildPortfolio(1, 2);
    const result = await portfolio.getPortfolio({ owner: OWNER, maxPositionScan: 1, maxReceiptScan: 2 });
    expect(result.fixedReceipts).toHaveLength(2);
  });

  it('fetches LP position', async () => {
    const portfolio = buildPortfolio();
    const result = await portfolio.getPortfolio({ owner: OWNER, maxPositionScan: 1, maxReceiptScan: 1 });
    expect(result.lpPosition).not.toBeNull();
    expect(result.lpPosition!.shares.raw).toBe(5_000_000n);
  });

  it('calculates totals correctly', async () => {
    const portfolio = buildPortfolio(1, 1);
    const result = await portfolio.getPortfolio({ owner: OWNER, maxPositionScan: 1, maxReceiptScan: 1 });
    // 1 position with principal=10_000_000n
    expect(result.totals.principal.raw).toBe(10_000_000n);
    // 1 position with claimableYield=200_000n
    expect(result.totals.claimableYield.raw).toBe(200_000n);
    // 1 receipt with payout=10_500_000n
    expect(result.totals.fixedPayout.raw).toBe(10_500_000n);
  });

  it('returns zero totals when no positions or receipts', async () => {
    const emptyWrapRpc = new FakeSoroban(() => { throw new Error('PositionNotFound'); });
    const emptyVaultRpc = new FakeSoroban(() => { throw new Error('no receipt'); });
    const marketRpc = new FakeSoroban((method) => marketResponses[method]);
    const tokenRpc = new FakeSoroban(() => 0n);
    const fakeHorizon = { getTrustlines: async () => ({ pt: true, yt: true, ready: true }) };

    const wrapper = new WrapperClient(network, emptyWrapRpc as never, testSigner(OWNER));
    const vault = new VaultClient(network, emptyVaultRpc as never, testSigner(OWNER));
    const market = new MarketClient(network, marketRpc as never, testSigner(OWNER));
    const tokens = new TokensClient(network, tokenRpc as never, fakeHorizon as never);
    const portfolio = new PortfolioClient(tokens, wrapper, vault, market, 7);

    const result = await portfolio.getPortfolio({ owner: OWNER });
    expect(result.wrapperPositions).toHaveLength(0);
    expect(result.fixedReceipts).toHaveLength(0);
    expect(result.totals.principal.raw).toBe(0n);
    expect(result.totals.claimableYield.raw).toBe(0n);
    expect(result.totals.fixedPayout.raw).toBe(0n);
  });
});

describe('PortfolioClient.getPtReceipts / getYtReceipts', () => {
  it('delegates to wrapper.getPositions', async () => {
    const wrapRpc = new FakeSoroban((method) => wrapperResponses[method]);
    const wrapper = new WrapperClient(network, wrapRpc as never, testSigner(OWNER));
    const portfolio = new PortfolioClient(
      {} as never, wrapper, {} as never, {} as never, 7,
    );
    const pt = await portfolio.getPtReceipts({ owner: OWNER, maxPositionScan: 1 });
    const yt = await portfolio.getYtReceipts({ owner: OWNER, maxPositionScan: 1 });
    expect(pt).toHaveLength(1);
    expect(yt).toHaveLength(1);
  });
});
