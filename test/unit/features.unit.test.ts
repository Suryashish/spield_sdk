import { readFileSync } from 'node:fs';
import { xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { blendClassifier, rootFailure, ustryClassifier } from '../../src/error-reasons';
import { SpieldContractError, SpieldPartialActionError, SpieldRpcError, SpieldSdkError, SpieldValidationError } from '../../src/errors';
import { runSteps } from '../../src/series/actions';
import { simulationErrorText } from '../../src/soroban';
import { OWNER, healthy, makeSeries } from '../helpers/fake-blend';
import { blend3 } from '../helpers/series';

const AFTER_EXPIRY = blend3.expiry + 1;
const reasonOf = (p: Promise<unknown>) => p.then(() => 'no error', (e: SpieldSdkError) => e.reason);

describe('machine-readable reasons on errors', () => {
  it('tags the common failures an app branches on', async () => {
    const poor = makeSeries({ scenario: { ...healthy(), 'usdc.balance': 0n } });
    expect(await reasonOf(poor.series.buyPt({ amount: '1' }))).toBe('insufficient_balance');
    const dry = makeSeries({ scenario: { ...healthy(), 'usdc.balance': 10n ** 12n, 'router.quote_buy_pt_with_usdc': 0n } });
    expect(await reasonOf(dry.series.buyPt({ amount: '1' }))).toBe('no_liquidity');
    expect(await reasonOf(makeSeries({ now: AFTER_EXPIRY }).series.quoteBuyPt({ amount: '1' }))).toBe('series_matured');
    expect(await reasonOf(makeSeries().series.sellPt({ pt: '1' }))).toBe('insufficient_balance');
    expect(await reasonOf(makeSeries().series.buyPt({ amount: 'ten' }))).toBe('invalid_input');
    expect(await reasonOf(makeSeries({ signer: null }).series.buyPt({ amount: '1' }))).toBe('no_signer');
    const rich = makeSeries({ scenario: { ...healthy(), 'usdc.balance': 10n ** 12n } });
    expect(await reasonOf(rich.series.buyPt({ amount: '1', minPtOut: '1000' }))).toBe('slippage');
  });

  it('classifies contract reverts by the contract that raised them, with its code', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/vault-deposit-no-usdc-trustline.json', import.meta.url), 'utf8'));
    const raw = simulationErrorText({ error: fixture.error, events: fixture.events.map((e: string) => xdr.DiagnosticEvent.fromXDR(e, 'base64')) });
    expect(rootFailure(raw)).toMatchObject({ contract: blend3.contracts.usdc, code: 13 });
    expect(blendClassifier(blend3.contracts)(raw, 'deposit')).toEqual({ reason: 'trustline_missing', contractCode: 13, contract: blend3.contracts.usdc });
    // Spield's own codes: #107 deposit cap, #81 slippage, from the series' contracts.
    const own = (code: number) => `HostError\nEvent log (newest first):\ncontract:${blend3.contracts.sr}, topics:[error, Error(Contract, #${code})], data:[`;
    expect(blendClassifier(blend3.contracts)(own(107), 'deposit').reason).toBe('cap_reached');
    expect(blendClassifier(blend3.contracts)(own(81), 'buy').reason).toBe('slippage');
    // The same number means different things in different contracts: #10 is slippage in the USTRY
    // series and an insufficient balance in a token.
    const ustry = { series: 'CBIY37UHTXL3QJZFRL2QYWSUTCLQCEIK5JFEG4F342SN5T6LLSUWR4FJ', asset: 'CCUGMX7HX6CH6T4XNPALQ7HCVU37RLUNHAYNSAIALTPFHFQVIRIHALBC' };
    const at = (c: string, code: number) => `HostError\nEvent log (newest first):\ncontract:${c}, topics:[error, Error(Contract, #${code})], data:[`;
    expect(ustryClassifier(ustry)(at(ustry.series, 10), 'deposit_split').reason).toBe('slippage');
    expect(ustryClassifier(ustry)(at(ustry.asset, 10), 'deposit_split').reason).toBe('insufficient_balance');
    expect(ustryClassifier(ustry)(at(ustry.series, 7), 'deposit_split').reason).toBe('nav_stale');
  });

  it('says what is safe to retry, and what a partial action failed on', async () => {
    expect(new SpieldRpcError('x', undefined, 'rpc_timeout').retryable).toBe(true);
    expect(new SpieldContractError('x', undefined, 'timing_race').retryable).toBe(true);
    expect(new SpieldValidationError('x', undefined, 'insufficient_balance').retryable).toBe(false);
    const ok = { hash: 'a'.repeat(64), status: 'success' as const, explorerUrl: 'x' };
    const err = await runSteps([
      { name: 'trustline', run: async () => ok },
      { name: 'buy', run: async () => { throw new SpieldValidationError('poor', undefined, 'insufficient_balance'); } },
    ]).catch((e: SpieldPartialActionError) => e);
    expect(err).toMatchObject({ reason: 'partial_action', failedReason: 'insufficient_balance', failedStep: 'buy' });
  });
});

describe('preview(): a dry run up to the first signature', () => {
  const funded = () => ({ ...healthy(), 'usdc.balance': 10n ** 12n });

  it('reports the steps and signatures, and sends nothing', async () => {
    const h = makeSeries({ scenario: funded(), needsTrustline: true });
    expect(await h.series.preview('buyPt', { amount: '1' })).toEqual({ ok: true, steps: ['trustline', 'buy'], signatures: 2, simulated: false });
    expect(h.soroban.writes).toHaveLength(0);
    const ready = makeSeries({ scenario: funded() });
    expect(await ready.series.preview('buyPt', { amount: '1' })).toEqual({ ok: true, steps: ['buy'], signatures: 1, simulated: true });
    expect(await ready.series.preview('buyYt', { yt: '1' })).toMatchObject({ ok: true, steps: ['wrap', 'buy'], signatures: 2 });
    expect(ready.soroban.writes).toHaveLength(0);
  });

  it('returns the reason the action would fail with, instead of throwing', async () => {
    const p = await makeSeries().series.preview('sellPt', { pt: '1' });
    expect(p).toMatchObject({ ok: false, reason: 'insufficient_balance', message: 'The wallet holds 0 PT, less than the 1 PT to sell.' });
    expect(p.error).toBeInstanceOf(SpieldValidationError);
    expect(await makeSeries().series.preview('nope' as never)).toMatchObject({ ok: false, reason: 'invalid_input' });
  });

  it('previews for any owner without a signer, and covers the fixed-rate vault', async () => {
    const watcher = makeSeries({ scenario: funded(), signer: null });
    expect(await watcher.series.preview('buyPt', { amount: '1' }, { owner: OWNER })).toMatchObject({ ok: true, steps: ['buy'] });
    expect(await watcher.series.preview('buyPt', { amount: '1' })).toMatchObject({ ok: false, reason: 'no_signer' });
    const vault = makeSeries({ scenario: funded() });
    if (vault.series.source !== 'blend') throw new Error('expected Blend');
    expect(await vault.series.preview('fixedRate.deposit', { amount: '1' })).toMatchObject({ ok: true, steps: ['deposit'], signatures: 1 });
  });
});

describe('fixes from the second review', () => {
  it('an action stays on the account it started with, even if the wallet switches mid-action', async () => {
    const other = 'GAW52VU4TT7UMYBNM73LYBU6HSKHBAYRTKPNI75QFRGBEVANRDLC4K76';
    let calls = 0;
    const signedFor: string[] = [];
    const switching = {
      getAddress: async () => (calls++ === 0 ? OWNER : other), // the user switches after the action starts
      signTransaction: async (x: string, o: { address: string }) => {
        signedFor.push(o.address);
        return { signedTxXdr: x };
      },
    };
    const h = makeSeries({ scenario: { ...healthy(), 'usdc.balance': 10n ** 12n }, signer: switching, needsTrustline: true });
    await h.series.buyPt({ amount: '1' }); // two signatures: trustline, then buy
    expect(signedFor).toEqual([OWNER, OWNER]);
    expect(h.soroban.signerAddresses).toEqual([OWNER]); // the buy was built for the starting account
    expect(calls).toBe(1);
  });

  it('retryable is false when the outcome is unknown or the network refused the transaction', () => {
    expect(new SpieldRpcError('x', undefined, 'unconfirmed').retryable).toBe(false);
    expect(new SpieldRpcError('x', undefined, 'submit_failed').retryable).toBe(false);
    expect(new SpieldRpcError('x').retryable).toBe(true); // rpc_unavailable: a read or simulation
  });

  it('tells a user who declined apart from a wallet that failed', async () => {
    const { walletFailureReason } = await import('../../src/internal');
    expect(walletFailureReason(new Error('User declined access'))).toBe('wallet_rejected');
    expect(walletFailureReason({ error: 'user-rejected' })).toBe('wallet_rejected');
    expect(walletFailureReason({ message: 'Action request was rejected by the user.', code: -4 })).toBe('wallet_rejected');
    expect(walletFailureReason(new Error('Freighter is locked'))).toBe('wallet_error');
  });

  it('never borrows a token meaning for a Spield contract code, and knows the USTRY claim tokens', () => {
    const bare = (code: number) => `HostError: Error(Contract, #${code})`;
    expect(blendClassifier(blend3.contracts)(bare(6), 'buy').reason).toBe('contract_reverted'); // not unfunded_account
    const u = { series: 'CBIY37UHTXL3QJZFRL2QYWSUTCLQCEIK5JFEG4F342SN5T6LLSUWR4FJ', asset: 'CCUGMX7HX6CH6T4XNPALQ7HCVU37RLUNHAYNSAIALTPFHFQVIRIHALBC', pt: 'CBBDBP64N6UCSD7ML7RC6VLERDK46PMHUBCI4JI5HGVAFEVUH66JDXL4' };
    const at = (c: string, code: number) => `HostError\nEvent log (newest first):\ncontract:${c}, topics:[error, Error(Contract, #${code})], data:[`;
    expect(ustryClassifier(u)(at(u.pt, 5), 'swap').reason).toBe('invalid_input');
    expect(ustryClassifier(u)(bare(3), 'swap_exact_pt_for_asset').reason).toBe('insufficient_balance');
  });
});
