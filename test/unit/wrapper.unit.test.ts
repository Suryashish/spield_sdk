/**
 * Unit tests for WrapperClient using FakeSoroban.
 * Covers: getPositionValue, getPositions, getSolvency, getMaturity,
 *         getCurrentRate, isPaused, canRedeemPt, mint, claimYield,
 *         redeemPt, combineAndRedeem — all branches including error paths.
 */
import { describe, expect, it } from 'vitest';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { testnet } from '../../src/config';
import { WrapperClient } from '../../src/wrapper';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';

const network = testnet();
const OWNER = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const MATURITY_TS = 2_000_000_000; // far-future

const positionRaw = {
  owner: OWNER,
  principal: 10_000_000n,
  claimable_yield: 200_000n,
  pt_amount: 10_000_000n,
  yt_amount: 10_000_000n,
  open: true,
};

const baseResponses: Record<string, unknown> = {
  position_value: positionRaw,
  get_position: positionRaw,
  maturity: BigInt(MATURITY_TS),
  solvency: [10_000_000n, 8_000_000n, 2_000_000n], // backing, principal, unclaimed
  current_rate: 1_000_000_000_000n,
  is_paused: false,
};

const makeWrapper = (overrides: Record<string, unknown> = {}) => {
  const responses = { ...baseResponses, ...overrides };
  const rpc = new FakeSoroban((method) => responses[method]);
  const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
  return { wrapper, rpc };
};

// ─── getPositionValue ─────────────────────────────────────────────────────────

describe('WrapperClient.getPositionValue', () => {
  it('maps all position fields correctly', async () => {
    const { wrapper } = makeWrapper();
    const pos = await wrapper.getPositionValue({ positionId: 0 });
    expect(pos).not.toBeNull();
    expect(pos!.positionId).toBe(0);
    expect(pos!.principal.raw).toBe(10_000_000n);
    expect(pos!.claimableYield.raw).toBe(200_000n);
    expect(pos!.ptAmount.raw).toBe(10_000_000n);
    expect(pos!.ytAmount.raw).toBe(10_000_000n);
    expect(pos!.open).toBe(true);
  });

  it('sets redeemable=false for far-future maturity', async () => {
    const { wrapper } = makeWrapper();
    const pos = await wrapper.getPositionValue({ positionId: 0 });
    // MATURITY_TS is 2_000_000_000 (year ~2033), should not yet be redeemable
    expect(pos!.redeemable).toBe(false);
  });

  it('returns null for PositionNotFound error', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('PositionNotFound'); });
    const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
    expect(await wrapper.getPositionValue({ positionId: 99 })).toBeNull();
  });

  it('returns null for Error(Contract, #20) error', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('Error(Contract, #20)'); });
    const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
    expect(await wrapper.getPositionValue({ positionId: 99 })).toBeNull();
  });

  it('re-throws unexpected errors', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('SomeOtherError'); });
    const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
    await expect(wrapper.getPositionValue({ positionId: 0 })).rejects.toThrow('SomeOtherError');
  });
});

// ─── getPositions ─────────────────────────────────────────────────────────────

describe('WrapperClient.getPositions', () => {
  it('returns positions owned by the given address', async () => {
    const { wrapper } = makeWrapper();
    const positions = await wrapper.getPositions({ owner: OWNER, maxScan: 2 });
    expect(positions).toHaveLength(2);
  });

  it('skips positions owned by a different address', async () => {
    const { wrapper } = makeWrapper({
      get_position: { ...positionRaw, owner: 'GABC' },
    });
    const positions = await wrapper.getPositions({ owner: OWNER, maxScan: 5 });
    expect(positions).toHaveLength(0);
  });

  it('stops after missStreakLimit consecutive PositionNotFound errors', async () => {
    let calls = 0;
    const rpc = new FakeSoroban(() => {
      calls++;
      throw new Error('PositionNotFound');
    });
    const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
    await wrapper.getPositions({ owner: OWNER, maxScan: 128, missStreakLimit: 3 });
    expect(calls).toBe(3);
  });

  it('re-throws unexpected errors during scan', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('BrokenRPC'); });
    const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
    await expect(wrapper.getPositions({ owner: OWNER, maxScan: 5 })).rejects.toThrow('BrokenRPC');
  });
});

// ─── getSolvency ─────────────────────────────────────────────────────────────

describe('WrapperClient.getSolvency', () => {
  it('returns solvent=true when backing >= principal', async () => {
    const { wrapper } = makeWrapper();
    const s = await wrapper.getSolvency();
    expect(s.solvent).toBe(true); // 10 >= 8
    expect(s.backing.raw).toBe(10_000_000n);
    expect(s.principal.raw).toBe(8_000_000n);
    expect(s.unclaimed.raw).toBe(2_000_000n);
  });

  it('returns solvent=false when backing < principal', async () => {
    const { wrapper } = makeWrapper({
      solvency: [5_000_000n, 10_000_000n, 0n], // backing < principal
    });
    const s = await wrapper.getSolvency();
    expect(s.solvent).toBe(false);
  });

  it('returns backingRatio correctly', async () => {
    const { wrapper } = makeWrapper();
    const s = await wrapper.getSolvency();
    expect(s.backingRatio).toBeCloseTo(10 / 8);
  });

  it('returns backingRatio=null when principal is 0', async () => {
    const { wrapper } = makeWrapper({ solvency: [10n, 0n, 0n] });
    const s = await wrapper.getSolvency();
    expect(s.backingRatio).toBeNull();
  });

  it('assigns USDC as the token symbol for all fields', async () => {
    const { wrapper } = makeWrapper();
    const s = await wrapper.getSolvency();
    expect(s.backing.symbol).toBe('USDC');
    expect(s.principal.symbol).toBe('USDC');
    expect(s.unclaimed.symbol).toBe('USDC');
  });
});

// ─── getMaturity ─────────────────────────────────────────────────────────────

describe('WrapperClient.getMaturity', () => {
  it('returns the maturity timestamp as a number', async () => {
    const { wrapper } = makeWrapper();
    expect(await wrapper.getMaturity()).toBe(MATURITY_TS);
  });
});

// ─── getCurrentRate ───────────────────────────────────────────────────────────

describe('WrapperClient.getCurrentRate', () => {
  it('returns the current rate as bigint', async () => {
    const { wrapper } = makeWrapper();
    expect(await wrapper.getCurrentRate()).toBe(1_000_000_000_000n);
  });

  it('returns null when the strategy contract throws', async () => {
    const rpc = new FakeSoroban(() => { throw new Error('not found'); });
    const wrapper = new WrapperClient(network, rpc as never, testSigner(OWNER));
    expect(await wrapper.getCurrentRate()).toBeNull();
  });
});

// ─── isPaused ─────────────────────────────────────────────────────────────────

describe('WrapperClient.isPaused', () => {
  it('returns false when protocol is active', async () => {
    const { wrapper } = makeWrapper();
    expect(await wrapper.isPaused()).toBe(false);
  });

  it('returns true when protocol is paused', async () => {
    const { wrapper } = makeWrapper({ is_paused: true });
    expect(await wrapper.isPaused()).toBe(true);
  });
});

// ─── redeemPtBearer (the AMM buyer's exit) ───────────────────────────────────

describe('WrapperClient.redeemPtBearer', () => {
  it('writes redeem_pt_bearer with (holder, amount)', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.redeemPtBearer({ holder: OWNER, amount: '40' });
    const call = rpc.writes.at(-1);
    expect(call?.method).toBe('redeem_pt_bearer');
    expect(call?.args).toHaveLength(2);
    expect(scValToNative(call?.args[1] as xdr.ScVal)).toBe(400_000_000n); // 40 USDC, 7 decimals
  });

  it('rejects a non-positive amount before signing', async () => {
    const { wrapper } = makeWrapper();
    await expect(wrapper.redeemPtBearer({ holder: OWNER, amount: '0' })).rejects.toBeTruthy();
    await expect(wrapper.redeemPtBearer({ holder: OWNER, amount: '-1' })).rejects.toBeTruthy();
  });

  it('reads the bearer-redeemed total used for PT conservation', async () => {
    const { wrapper } = makeWrapper({ bearer_redeemed: 500_000_000n });
    expect((await wrapper.getBearerRedeemed()).raw).toBe(500_000_000n);
  });
});

// ─── splitPosition / transferPosition (selling part of a holding) ────────────

describe('WrapperClient.splitPosition', () => {
  it('writes split_position with (positionId, amount)', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.splitPosition({ positionId: 3, amount: '25' });
    const call = rpc.writes.at(-1);
    expect(call?.method).toBe('split_position');
    expect(call?.args).toHaveLength(2);
    expect(scValToNative(call?.args[0] as xdr.ScVal)).toBe(3n);
    expect(scValToNative(call?.args[1] as xdr.ScVal)).toBe(250_000_000n); // 25 USDC, 7 decimals
  });

  it('rejects a non-positive or unparseable amount before signing', async () => {
    const { wrapper } = makeWrapper();
    await expect(wrapper.splitPosition({ positionId: 1, amount: '0' })).rejects.toBeTruthy();
    await expect(wrapper.splitPosition({ positionId: 1, amount: '-5' })).rejects.toBeTruthy();
    await expect(wrapper.splitPosition({ positionId: 1, amount: 'abc' })).rejects.toBeTruthy();
  });
});

describe('WrapperClient.transferPosition', () => {
  it('writes transfer_position with (positionId, to)', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.transferPosition({ positionId: 7, to: OWNER });
    const call = rpc.writes.at(-1);
    expect(call?.method).toBe('transfer_position');
    expect(call?.args).toHaveLength(2);
    expect(scValToNative(call?.args[0] as xdr.ScVal)).toBe(7n);
  });

  it('supports the split-then-transfer flow as two calls', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.splitPosition({ positionId: 3, amount: '25' });
    await wrapper.transferPosition({ positionId: 4, to: OWNER });
    expect(rpc.writes.map((c) => c.method)).toEqual(['split_position', 'transfer_position']);
  });
});

describe('WrapperClient.getOpenPositions', () => {
  it('reads the open-position count backing the dust band', async () => {
    const { wrapper } = makeWrapper({ open_positions: 5n });
    expect(await wrapper.getOpenPositions()).toBe(5);
  });
});

// ─── maturity rate (the YT yield ceiling) ────────────────────────────────────

describe('WrapperClient maturity rate', () => {
  it('returns null while the term is still running (nothing pinned yet)', async () => {
    const { wrapper } = makeWrapper({ maturity_rate: null });
    expect(await wrapper.getMaturityRate()).toBeNull();
  });

  it('returns the pinned ceiling once stamped', async () => {
    const { wrapper } = makeWrapper({ maturity_rate: 1_124_000_000_000n });
    expect(await wrapper.getMaturityRate()).toBe(1_124_000_000_000n);
  });

  it('stampMaturityRate writes with no arguments (the contract takes none)', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.stampMaturityRate();
    expect(rpc.writes.at(-1)?.method).toBe('stamp_maturity_rate');
    expect(rpc.writes.at(-1)?.args).toHaveLength(0);
  });
});

// ─── canRedeemPt ─────────────────────────────────────────────────────────────

describe('WrapperClient.canRedeemPt', () => {
  const { wrapper } = makeWrapper();
  const openPos = { open: true };

  it('returns true when open and past maturity', () => {
    expect(wrapper.canRedeemPt(openPos, 1_000_000, 1_000_000 * 1000 + 1)).toBe(true);
  });

  it('returns false when before maturity', () => {
    expect(wrapper.canRedeemPt(openPos, 9_999_999_999, Date.now())).toBe(false);
  });

  it('returns false when position is closed', () => {
    expect(wrapper.canRedeemPt({ open: false }, 1_000_000, Date.now())).toBe(false);
  });

  it('returns true exactly at maturity boundary', () => {
    const maturity = 2_000_000;
    expect(wrapper.canRedeemPt(openPos, maturity, maturity * 1000)).toBe(true);
  });
});

// ─── mint ─────────────────────────────────────────────────────────────────────

describe('WrapperClient.mint', () => {
  it('calls write with method=mint', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.mint({ amount: '1' });
    expect(rpc.writes.at(-1)?.method).toBe('mint');
  });

  it('throws when no signer', async () => {
    const rpc = new FakeSoroban(() => undefined);
    const wrapper = new WrapperClient(network, rpc as never); // no signer
    await expect(wrapper.mint({ amount: '1' })).rejects.toThrow();
  });

  it('throws SpieldValidationError for negative amount', async () => {
    const { wrapper } = makeWrapper();
    const { SpieldValidationError } = await import('../../src/errors');
    await expect(wrapper.mint({ amount: '-1' })).rejects.toBeInstanceOf(SpieldValidationError);
  });
});

// ─── claimYield ───────────────────────────────────────────────────────────────

describe('WrapperClient.claimYield', () => {
  it('calls write with method=claim_yield', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.claimYield({ positionId: 0 });
    expect(rpc.writes.at(-1)?.method).toBe('claim_yield');
  });
});

// ─── redeemPt ────────────────────────────────────────────────────────────────

describe('WrapperClient.redeemPt', () => {
  it('calls write with method=redeem_pt', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.redeemPt({ positionId: 0, amount: '1' });
    expect(rpc.writes.at(-1)?.method).toBe('redeem_pt');
  });
});

// ─── combineAndRedeem ─────────────────────────────────────────────────────────

describe('WrapperClient.combineAndRedeem', () => {
  it('calls write with method=combine_and_redeem', async () => {
    const { wrapper, rpc } = makeWrapper();
    await wrapper.combineAndRedeem({ positionId: 0, amount: '1' });
    expect(rpc.writes.at(-1)?.method).toBe('combine_and_redeem');
  });
});
