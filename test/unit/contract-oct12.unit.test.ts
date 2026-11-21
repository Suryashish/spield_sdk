import { scValToNative } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { MINIMUM_LIQUIDITY } from '../../src/sr-market';
import { SR_LOSS_DUST, StandardizedReturnClient } from '../../src/sr';
import { SrVaultClient } from '../../src/sr-vault';
import { YieldEngineClient } from '../../src/yield-engine';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';
import { blend3Deployment } from '../helpers/series';

/**
 * Low-level behaviour added for the 2026-10-12 contract changes: SR `deposit_checked` and
 * `rate_snapshot`, the engine's `py_index_current`, and the vault's incremental redemption and loss
 * factor. Each read also has to degrade on the older binaries that are still deployed.
 */
const network = blend3Deployment();
const owner = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const other = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const missing = () => new Error('x failed: HostError: Error(WasmVm, MissingValue)');
const notFound = () => new Error('get_receipt failed: HostError: Error(Contract, #60)');
const fake = (answers: Record<string, unknown | ((args: unknown[]) => unknown)>) =>
  new FakeSoroban((method, _contract, args) => {
    if (!(method in answers)) throw missing();
    const a = answers[method];
    const v = typeof a === 'function' ? (a as (x: unknown[]) => unknown)(args.map((x) => scValToNative(x as never))) : a;
    if (v instanceof Error) throw v;
    return v;
  });

describe('StandardizedReturnClient (SR changes)', () => {
  it('reads rate_snapshot and flags a loss only beyond SR dust band', async () => {
    const hw = 1_050_000_000_000n;
    const snap = (real: bigint) => new StandardizedReturnClient(network, fake({ rate_snapshot: [hw, real] }) as never).getRateSnapshot();
    expect(await snap(hw + 5n)).toEqual({ highWater: hw, realizable: hw + 5n, lossRecognized: false });
    expect((await snap(hw - SR_LOSS_DUST))?.lossRecognized).toBe(false);
    expect((await snap(hw - SR_LOSS_DUST - 1n))?.lossRecognized).toBe(true);
    // A venue that reports nothing is "unknown", not a loss.
    expect((await snap(0n))?.lossRecognized).toBe(false);
  });

  it('returns null for rate_snapshot on a binary that predates it', async () => {
    expect(await new StandardizedReturnClient(network, fake({}) as never).getRateSnapshot()).toBeNull();
  });

  it('calls deposit_checked with the four deposit arguments', async () => {
    const rpc = fake({});
    const sr = new StandardizedReturnClient(network, rpc as never, testSigner(owner));
    await sr.depositChecked({ amount: '2', minSharesOut: '1.5' });
    expect(rpc.writes.at(-1)?.method).toBe('deposit_checked');
    expect(rpc.writes.at(-1)?.args.map((a) => scValToNative(a as never))).toEqual([owner, owner, 20_000_000n, 15_000_000n]);
  });

  it('clamps a negative headroom from an older binary and exposes total_principal only where it exists', async () => {
    const base = {
      exchange_rate: 1_050_000_000_000n, total_supply: 1n, total_assets: 34_462_732_696n, max_redeemable: (1n << 127n) - 1n,
      deposit_cap: 1_000_000_000n, deposit_headroom: -33_462_732_696n, is_paused: false,
    };
    const old = await new StandardizedReturnClient(network, fake(base) as never).getState();
    expect(old.depositHeadroom?.raw).toBe(0n);
    expect(old.depositCapReached).toBe(true);
    expect(old.totalPrincipal).toBeNull();
    const current = await new StandardizedReturnClient(network, fake({ ...base, total_principal: 20_002_769n }) as never).getState();
    expect(current.totalPrincipal?.raw).toBe(20_002_769n);
  });
});

describe('YieldEngineClient (py_index_current)', () => {
  it('reads the mutating index by simulation and returns null where it is absent', async () => {
    expect(await new YieldEngineClient(network, fake({ py_index_current: 1_066_705_244_953n }) as never).getPyIndexCurrent())
      .toBe(1_066_705_244_953n);
    expect(await new YieldEngineClient(network, fake({}) as never).getPyIndexCurrent()).toBeNull();
  });
});

describe('SrVaultClient (incremental redemption, loss factor)', () => {
  const receipt = (over: Record<string, unknown> = {}) => ({
    owner, principal: 100_000_000n, payout: 103_000_000n, rate_bps: 300n, maturity: 2_000_000_000n, open: true, collected: 0n, residue: 0n, ...over,
  });

  it('derives remaining and paid from redeem_remaining, since the receipt record has no paid field', async () => {
    const vault = new SrVaultClient(network, fake({ get_receipt: receipt(), redeem_remaining: 43_000_000n }) as never);
    const r = await vault.getReceipt({ receiptId: 3 });
    expect(r?.payout.raw).toBe(103_000_000n);
    expect(r?.remaining.raw).toBe(43_000_000n);
    expect(r?.paid.raw).toBe(60_000_000n);
    expect(r?.collected.raw).toBe(0n);
    expect((await vault.getRedeemRemaining({ receiptId: 3 })).raw).toBe(43_000_000n);
  });

  it('does not count legacy collected USDC twice', async () => {
    const vault = new SrVaultClient(
      network,
      fake({ get_receipt: receipt({ collected: 20_000_000n }), redeem_remaining: 83_000_000n }) as never,
    );
    const r = await vault.getReceipt({ receiptId: 0 });
    expect(r?.paid.raw).toBe(0n);
    expect(r?.remaining.raw).toBe(83_000_000n);
  });

  it('falls back to payout - collected where redeem_remaining is absent, and reports zero once closed', async () => {
    const old = new SrVaultClient(network, fake({ get_receipt: receipt() }) as never);
    expect((await old.getReceipt({ receiptId: 0 }))?.remaining.raw).toBe(103_000_000n);
    const closed = new SrVaultClient(network, fake({ get_receipt: receipt({ open: false }), redeem_remaining: 0n }) as never);
    expect((await closed.getReceipt({ receiptId: 0 }))?.remaining.raw).toBe(0n);
  });

  it('returns null only for a missing receipt (#60) and rethrows everything else', async () => {
    expect(await new SrVaultClient(network, fake({ get_receipt: notFound() }) as never).getReceipt({ receiptId: 9 })).toBeNull();
    await expect(new SrVaultClient(network, fake({ get_receipt: new Error('get_receipt failed: network down') }) as never)
      .getReceipt({ receiptId: 9 })).rejects.toThrow(/network down/);
  });

  it('reads loss_factor, and null on a binary without it', async () => {
    expect(await new SrVaultClient(network, fake({ loss_factor: 950_000_000_000n }) as never).getLossFactor()).toBe(950_000_000_000n);
    expect(await new SrVaultClient(network, fake({}) as never).getLossFactor()).toBeNull();
  });

  it('maps total_residue in stats and tolerates its absence', async () => {
    const stats = { pt_inventory: 1n, yt_inventory: 1n, total_liability: 1n, coupon_capacity: 1n, total_collected: 0n, rate_bps: 300n, maturity: 2_000_000_000n, open_receipts: 1n };
    const with_ = await new SrVaultClient(network, fake({ stats: { ...stats, total_residue: 64n }, is_paused: false }) as never).getStats();
    expect(with_.totalResidue.raw).toBe(64n);
    const without = await new SrVaultClient(network, fake({ stats, is_paused: false }) as never).getStats();
    expect(without.totalResidue.raw).toBe(0n);
  });

  it('scans an owner\'s open receipts in batches and stops after a run of missing ids', async () => {
    const rpc = fake({
      get_receipt: (a: unknown[]) => {
        const id = Number(a[0]);
        if (id === 0) return receipt();
        if (id === 1) return receipt({ owner: other });
        if (id === 2) return receipt({ open: false });
        if (id === 3) return receipt({ principal: 5_000_000n, payout: 5_100_000n });
        throw notFound();
      },
      redeem_remaining: (a: unknown[]) => (Number(a[0]) === 0 ? 103_000_000n : 5_100_000n),
    });
    const vault = new SrVaultClient(network, rpc as never);
    const mine = await vault.getOwnerReceipts({ owner });
    expect(mine.map((r) => r.receiptId)).toEqual([0, 3]);
    // One batch of 16 covers ids 0-15; five consecutive misses end the scan there.
    expect(rpc.reads.filter((r) => r.method === 'get_receipt')).toHaveLength(16);
    // `redeem_remaining` is only fetched for the owner's receipts.
    expect(rpc.reads.filter((r) => r.method === 'redeem_remaining')).toHaveLength(2);
  });
});

describe('SrMarketClient (first LP)', () => {
  it('exports the locked minimum liquidity', () => {
    expect(MINIMUM_LIQUIDITY).toBe(1_000n);
  });
});
