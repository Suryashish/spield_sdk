/**
 * Unit tests for VaultClient using FakeSoroban.
 * Covers: quoteFixedRate, getStats, getReceipt, getOwnerReceipts,
 *         canRedeemReceipt, deposit, redeemReceipt, harvest,
 *         parseVaultAmount, and validation branches.
 */
import { describe, expect, it } from 'vitest';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { SpieldValidationError } from '../../src/errors';
import { MAX_HARVEST_BATCH, VaultClient, parseVaultAmount } from '../../src/vault';
import { testnet } from '../../src/config';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';

const network = testnet();
const OWNER = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';

const MATURITY_TS = 2_000_000_000; // far future Unix timestamp

const baseResponses: Record<string, unknown> = {
  quote: [10_500_000n, 500_000n, 500n], // payout, coupon, rateBps
  stats: {
    pt_inventory: 1_000_000n,
    yt_inventory: 2_000_000n,
    total_liability: 9_500_000n,
    coupon_capacity: 500_000n,
    rate_bps: 500n,
    maturity: BigInt(MATURITY_TS),
  },
  get_receipt: {
    owner: OWNER,
    principal: 10_000_000n,
    payout: 10_500_000n,
    rate_bps: 500n,
    maturity: BigInt(MATURITY_TS),
    open: true,
  },
};

const makeVault = (overrides: Record<string, unknown> = {}) => {
  const responses = { ...baseResponses, ...overrides };
  const rpc = new FakeSoroban((method) => responses[method]);
  const vault = new VaultClient(network, rpc as never, testSigner(OWNER));
  return { vault, rpc };
};

// ─── quoteFixedRate ───────────────────────────────────────────────────────────

describe('VaultClient.quoteFixedRate', () => {
  it('returns correct input, payout, coupon, rateBps, ratePct', async () => {
    const { vault } = makeVault();
    const q = await vault.quoteFixedRate({ amount: '1' });
    expect(q.inputAmount.raw).toBe(10_000_000n);
    expect(q.payout.raw).toBe(10_500_000n);
    expect(q.coupon.raw).toBe(500_000n);
    expect(q.rateBps).toBe(500);
    expect(q.ratePct).toBeCloseTo(5);
  });

  it('attaches maturity from stats', async () => {
    const { vault } = makeVault();
    const q = await vault.quoteFixedRate({ amount: '1' });
    expect(q.maturity).toBe(MATURITY_TS);
    expect(q.maturityDate).toBeInstanceOf(Date);
    expect(q.maturityDate?.getTime()).toBe(MATURITY_TS * 1000);
  });

  it('gracefully handles missing stats (maturity undefined)', async () => {
    const rpc = new FakeSoroban((method) => {
      if (method === 'quote') return [10_500_000n, 500_000n, 500n];
      throw new Error('stats not found');
    });
    const vault = new VaultClient(network, rpc as never, testSigner(OWNER));
    const q = await vault.quoteFixedRate({ amount: '1' });
    expect(q.maturity).toBeUndefined();
  });

  it('throws SpieldValidationError for zero amount', async () => {
    const { vault } = makeVault();
    await expect(vault.quoteFixedRate({ amount: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('throws SpieldValidationError for negative amount', async () => {
    const { vault } = makeVault();
    await expect(vault.quoteFixedRate({ amount: '-5' })).rejects.toBeInstanceOf(SpieldValidationError);
  });
});

// ─── getStats ────────────────────────────────────────────────────────────────

describe('VaultClient.getStats', () => {
  it('maps all stat fields correctly', async () => {
    const { vault } = makeVault();
    const stats = await vault.getStats();
    expect(stats.ptInventory.raw).toBe(1_000_000n);
    expect(stats.ytInventory.raw).toBe(2_000_000n);
    expect(stats.totalLiability.raw).toBe(9_500_000n);
    expect(stats.couponCapacity.raw).toBe(500_000n);
    expect(stats.rateBps).toBe(500);
    expect(stats.ratePct).toBeCloseTo(5);
    expect(stats.maturity).toBe(MATURITY_TS);
    expect(stats.maturityDate).toBeInstanceOf(Date);
  });

  it('assigns correct token symbols', async () => {
    const { vault } = makeVault();
    const stats = await vault.getStats();
    expect(stats.ptInventory.symbol).toBe('PT');
    expect(stats.ytInventory.symbol).toBe('YT');
    expect(stats.totalLiability.symbol).toBe('USDC');
  });
});

// ─── getReceipt ───────────────────────────────────────────────────────────────

describe('VaultClient.getReceipt', () => {
  it('returns a mapped FixedReceipt for a valid id', async () => {
    const { vault } = makeVault();
    const receipt = await vault.getReceipt({ receiptId: 0 });
    expect(receipt).not.toBeNull();
    expect(receipt!.receiptId).toBe(0);
    expect(receipt!.owner).toBe(OWNER);
    expect(receipt!.principal.raw).toBe(10_000_000n);
    expect(receipt!.payout.formatted).toBe('1.05');
    expect(receipt!.rateBps).toBe(500);
    expect(receipt!.ratePct).toBeCloseTo(5);
    expect(receipt!.open).toBe(true);
    expect(receipt!.maturityDate).toBeInstanceOf(Date);
  });

  it('returns null when the contract throws', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('not found'); });
    const vault = new VaultClient(network, rpc as never, testSigner(OWNER));
    const receipt = await vault.getReceipt({ receiptId: 99 });
    expect(receipt).toBeNull();
  });

  it('throws SpieldValidationError for negative receiptId', async () => {
    const { vault } = makeVault();
    await expect(vault.getReceipt({ receiptId: -1 })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('throws SpieldValidationError for non-integer receiptId', async () => {
    const { vault } = makeVault();
    await expect(vault.getReceipt({ receiptId: 1.5 })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('accepts receiptId = 0', async () => {
    const { vault } = makeVault();
    const receipt = await vault.getReceipt({ receiptId: 0 });
    expect(receipt).not.toBeNull();
  });

  it('handles receipt with no owner (owner field absent)', async () => {
    const { vault } = makeVault({
      get_receipt: {
        // no owner field
        principal: 5_000_000n,
        payout: 5_250_000n,
        rate_bps: 500n,
        maturity: BigInt(MATURITY_TS),
        open: false,
      },
    });
    const receipt = await vault.getReceipt({ receiptId: 1 });
    expect(receipt?.owner).toBeUndefined();
    expect(receipt?.open).toBe(false);
  });
});

// ─── getOwnerReceipts ────────────────────────────────────────────────────────

describe('VaultClient.getOwnerReceipts', () => {
  it('returns only open receipts belonging to the owner', async () => {
    const { vault } = makeVault();
    const receipts = await vault.getOwnerReceipts({ owner: OWNER, maxScan: 3 });
    expect(receipts.length).toBe(3); // maxScan=3, each id returns same owner/open receipt
  });

  it('stops scanning after 5 consecutive misses', async () => {
    let callCount = 0;
    const rpc = new FakeSoroban(() => {
      callCount++;
      throw new Error('not found');
    });
    const vault = new VaultClient(network, rpc as never, testSigner(OWNER));
    const receipts = await vault.getOwnerReceipts({ owner: OWNER, maxScan: 64 });
    // Should stop after 5 consecutive misses
    expect(callCount).toBe(5);
    expect(receipts).toHaveLength(0);
  });

  it('skips receipts belonging to a different owner', async () => {
    const OTHER_OWNER = 'GABC';
    const { vault } = makeVault({
      get_receipt: {
        owner: OTHER_OWNER, // different owner
        principal: 10_000_000n,
        payout: 10_500_000n,
        rate_bps: 500n,
        maturity: BigInt(MATURITY_TS),
        open: true,
      },
    });
    const receipts = await vault.getOwnerReceipts({ owner: OWNER, maxScan: 3 });
    expect(receipts).toHaveLength(0);
  });

  it('skips receipts that are closed (open=false)', async () => {
    const { vault } = makeVault({
      get_receipt: {
        owner: OWNER,
        principal: 10_000_000n,
        payout: 10_500_000n,
        rate_bps: 500n,
        maturity: BigInt(MATURITY_TS),
        open: false, // closed
      },
    });
    const receipts = await vault.getOwnerReceipts({ owner: OWNER, maxScan: 3 });
    expect(receipts).toHaveLength(0);
  });
});

// ─── canRedeemReceipt ────────────────────────────────────────────────────────

describe('VaultClient.canRedeemReceipt', () => {
  const { vault } = makeVault();
  const pastMaturity = { open: true, maturity: 1_000_000 }; // year 2001
  const futureMaturity = { open: true, maturity: 9_999_999_999 }; // far future

  it('returns true when open and matured', () => {
    expect(vault.canRedeemReceipt(pastMaturity)).toBe(true);
  });

  it('returns false when not yet matured', () => {
    expect(vault.canRedeemReceipt(futureMaturity)).toBe(false);
  });

  it('returns false when closed even if matured', () => {
    expect(vault.canRedeemReceipt({ open: false, maturity: 1_000_000 })).toBe(false);
  });

  it('uses the custom `now` parameter', () => {
    const maturity = 2_000_000;
    // now = maturity * 1000 – 1 → not yet
    expect(vault.canRedeemReceipt({ open: true, maturity }, maturity * 1000 - 1)).toBe(false);
    // now = maturity * 1000 → exactly at maturity
    expect(vault.canRedeemReceipt({ open: true, maturity }, maturity * 1000)).toBe(true);
  });
});

// ─── deposit ─────────────────────────────────────────────────────────────────

describe('VaultClient.deposit', () => {
  it('calls write with method=deposit', async () => {
    const { vault, rpc } = makeVault();
    await vault.deposit({ amount: '1' });
    expect(rpc.writes.at(-1)?.method).toBe('deposit');
  });

  it('throws SpieldValidationError when no signer', async () => {
    const rpc = new FakeSoroban((m) => baseResponses[m]);
    const vault = new VaultClient(network, rpc as never); // no signer
    await expect(vault.deposit({ amount: '1' })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('throws for invalid amount', async () => {
    const { vault } = makeVault();
    await expect(vault.deposit({ amount: 'bad' })).rejects.toBeInstanceOf(SpieldValidationError);
  });

  it('accepts a per-call signer override', async () => {
    const rpc = new FakeSoroban(() => undefined);
    const vault = new VaultClient(network, rpc as never); // no global signer
    await vault.deposit({ amount: '1', signer: testSigner(OWNER) });
    expect(rpc.writes.at(-1)?.method).toBe('deposit');
  });
});

// ─── redeemReceipt ────────────────────────────────────────────────────────────

describe('VaultClient.redeemReceipt', () => {
  it('calls write with method=redeem', async () => {
    const { vault, rpc } = makeVault();
    await vault.redeemReceipt({ receiptId: 0 });
    expect(rpc.writes.at(-1)?.method).toBe('redeem');
  });
});

// ─── harvest ─────────────────────────────────────────────────────────────────

describe('VaultClient.harvest', () => {
  it('calls write with method=harvest', async () => {
    const { vault, rpc } = makeVault();
    await vault.harvest();
    expect(rpc.writes.at(-1)?.method).toBe('harvest');
  });

  // Regression: `harvest` used to be called with an empty argument list, but the contract's
  // signature is `harvest(max_positions: u32)` — every such call reverted on chain. Asserting the
  // method name alone did not catch it, so assert the ARGUMENTS.
  it('passes max_positions as a single u32 argument', async () => {
    const { vault, rpc } = makeVault();
    await vault.harvest();
    const args = rpc.writes.at(-1)?.args ?? [];
    expect(args).toHaveLength(1);
    expect(scValToNative(args[0] as xdr.ScVal)).toBe(MAX_HARVEST_BATCH);
    expect((args[0] as xdr.ScVal).switch().name).toBe('scvU32');
  });

  it('defaults max_positions to the contract clamp', async () => {
    const { vault, rpc } = makeVault();
    await vault.harvest();
    expect(scValToNative(rpc.writes.at(-1)?.args[0] as xdr.ScVal)).toBe(3);
  });

  it('forwards an explicit maxPositions', async () => {
    const { vault, rpc } = makeVault();
    await vault.harvest({ maxPositions: 1 });
    expect(scValToNative(rpc.writes.at(-1)?.args[0] as xdr.ScVal)).toBe(1);
  });

  it('rejects a non-positive or non-integer maxPositions', async () => {
    const { vault } = makeVault();
    await expect(vault.harvest({ maxPositions: 0 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(vault.harvest({ maxPositions: -1 })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(vault.harvest({ maxPositions: 1.5 })).rejects.toBeInstanceOf(SpieldValidationError);
  });
});

// ─── parseVaultAmount ────────────────────────────────────────────────────────

describe('parseVaultAmount', () => {
  it('converts amounts correctly', () => {
    expect(parseVaultAmount('1')).toBe(10_000_000n);
    expect(parseVaultAmount('0.5')).toBe(5_000_000n);
  });

  it('respects custom decimals', () => {
    expect(parseVaultAmount('1', 2)).toBe(100n);
  });
});
