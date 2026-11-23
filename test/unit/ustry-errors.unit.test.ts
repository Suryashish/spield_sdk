import { describe, expect, it } from 'vitest';
import { ustryErrorResolver } from '../../src/ustry/errors';
import { USTRY_CONFIG } from '../helpers/fake-ustry';

const C = USTRY_CONFIG.contracts;
const resolve = ustryErrorResolver(USTRY_CONFIG);

/** A simulation failure whose root-cause event is `code` from `contract` (newest event first, root last). */
const failure = (contract: string, code: number, wrapper?: { contract: string; code: number }) => {
  const root = `[Diagnostic Event] contract:${contract}, topics:[error, Error(Contract, #${code})], data:"escalating error to panic"`;
  const outer = wrapper
    ? `[Diagnostic Event] contract:${wrapper.contract}, topics:[error, Error(Contract, #${wrapper.code})], data:"escalating error to panic"\n   `
    : '';
  return `HostError: Error(Contract, #${wrapper?.code ?? code})\n\nEvent log (newest first):\n   0: ${outer}1: ${root}`;
};

describe('ustryErrorResolver', () => {
  it('maps series errors by code when the series reverted', () => {
    expect(resolve(failure(C.series, 7), 'deposit_split')).toMatch(/NAV is older than the series allows/);
    expect(resolve(failure(C.series, 8), 'finalize')).toMatch(/no NAV sample after expiry/);
    expect(resolve(failure(C.series, 8), 'finalize')).not.toMatch(/by itself/);
    expect(resolve(failure(C.series, 8), 'finalize')).toMatch(/Anyone can finalize it once the grace period ends/);
    expect(resolve(failure(C.series, 16), 'redeem')).toMatch(/Anyone can finalize it/);
    expect(resolve(failure(C.series, 12), 'redeem')).toMatch(/holds less USTRY than it owes.*clawback/);
    expect(resolve(failure(C.series, 15), 'split')).toMatch(/cap is reached.*receipt cap.*split cap/);
    expect(resolve(failure(C.series, 10), 'redeem')).toMatch(/below your minimum/);
    expect(resolve(failure(C.series, 3), 'redeem')).toMatch(/equal amount of YT/);
  });

  it('maps market errors, including the YT-buy refusals the market translates', () => {
    expect(resolve(failure(C.market!, 81), 'swap_exact_asset_for_pt')).toMatch(/slippage limit/);
    expect(resolve(failure(C.market!, 121), 'buy_yt_exact_out')).toMatch(/NAV is stale.*PT trades and YT sales still work/);
    expect(resolve(failure(C.market!, 126), 'swap_exact_pt_for_asset')).toMatch(/pool holds less than its recorded reserves/);
    expect(resolve(failure(C.market!, 101), 'swap_exact_asset_for_pt')).toMatch(/matured/);
    expect(resolve(failure(C.market!, 4), 'sell_yt_exact_in')).toMatch(/paused/);
  });

  it('applies the table of the contract that actually reverted, not the one that was called', () => {
    // #12 inside a USTRY transfer is a token overflow, not the series' Insolvent.
    const sacOverflow = failure(C.asset, 12, { contract: C.market!, code: 128 });
    expect(resolve(sacOverflow, 'buy_yt_exact_out')).not.toMatch(/clawback/);
    expect(resolve(sacOverflow, 'buy_yt_exact_out')).toMatch(/USTRY contract error #12/);
    // The market re-raised the series' #15 as its own #124; the root cause names the series.
    const wrapped = failure(C.series, 15, { contract: C.market!, code: 128 });
    expect(resolve(wrapped, 'buy_yt_exact_out')).toMatch(/split cap/);
  });

  it('turns USTRY token failures into actionable messages', () => {
    expect(resolve(failure(C.asset, 10), 'swap_exact_asset_for_pt')).toMatch(/does not hold enough USTRY/);
    expect(resolve(failure(C.asset, 11), 'redeem')).toMatch(/frozen by the issuer/);
    expect(resolve(failure(C.asset, 13), 'redeem')).toMatch(/ensureTrustlines/);
    expect(resolve('HostError: trustline entry is missing for account', 'claim_yield')).toMatch(/USTRY trustline/);
  });

  it('reads PT/YT token errors from the shared enum', () => {
    expect(resolve(failure(C.pt, 100), 'swap_exact_pt_for_asset')).toMatch(/allowance/);
    expect(resolve(failure(C.yt, 5), 'sell_yt_exact_in')).toMatch(/greater than zero/);
  });

  it('falls back on the called method when the failure names no contract', () => {
    expect(resolve('HostError: Error(Contract, #14)', 'split')).toMatch(/paused for new deposits/);
    expect(resolve('HostError: Error(Contract, #81)', 'swap_exact_asset_for_pt')).toMatch(/slippage/);
  });

  it('reads a bare RPC error the way the live testnet sends it', () => {
    // Captured from simulations against Series 2: no diagnostic events, just the code.
    expect(resolve('HostError: Error(Contract, #5)', 'finalize')).toBe('The series has not matured yet.');
    expect(resolve('HostError: Error(Contract, #3)', 'redeem')).toMatch(/do not hold that much/);
    expect(resolve('HostError: Error(Contract, #13)', 'swap_exact_asset_for_pt')).toMatch(/no USTRY trustline/);
    expect(resolve('HostError: Error(Contract, #13)', 'buy_yt_exact_out')).toMatch(/ensureTrustlines/);
    expect(resolve('HostError: Error(Contract, #13)', 'claim_yield')).toMatch(/ensureTrustlines/);
    expect(resolve('HostError: Error(Contract, #10)', 'sell_yt_exact_in')).toMatch(/does not hold enough USTRY/);
    expect(resolve('HostError: Error(Contract, #10)', 'deposit_split')).toMatch(/or the wallet does not hold enough USTRY/);
    expect(resolve('HostError: Error(Contract, #10)', 'redeem')).toMatch(/below your minimum/);
    // The market's own codes win where they exist.
    expect(resolve('HostError: Error(Contract, #4)', 'swap_exact_pt_for_asset')).toMatch(/market is paused/);
  });

  it('reports unknown codes with their owner and unparseable text generically', () => {
    expect(resolve(failure(C.series, 99), 'redeem')).toBe('redeem failed with series contract error #99.');
    expect(resolve('boom', 'redeem')).toMatch(/redeem simulation failed: boom/);
  });
});
