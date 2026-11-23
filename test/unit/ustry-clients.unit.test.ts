import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { SpieldConfigurationError, SpieldContractError, SpieldRpcError, SpieldValidationError } from '../../src/errors';
import { UstryMarketClient } from '../../src/ustry/market-client';
import { UstrySeriesClient, claimableYield, type UstryHolding } from '../../src/ustry/series-client';
import { tokenAmount } from '../../src/amount';
import { FACTOR, OWNER, USTRY_CONFIG, FakeUstryChain } from '../helpers/fake-ustry';
import { testSigner } from '../helpers/fake-soroban';

const C = USTRY_CONFIG.contracts;
const setup = () => {
  const chain = new FakeUstryChain();
  const signer = testSigner(OWNER);
  return {
    chain,
    series: new UstrySeriesClient(USTRY_CONFIG, chain as never, signer),
    market: new UstryMarketClient(USTRY_CONFIG, chain as never, signer),
  };
};

describe('UstrySeriesClient', () => {
  it('parses config, state, status and holdings into typed values', async () => {
    const { series, chain } = setup();
    chain.world.holding = { receipt: 1n, pt: 2n, yt: 3n, factor: 4n, accrued: 5n };
    const cfg = await series.getConfig();
    expect(cfg).toMatchObject({ paused: false, expiry: USTRY_CONFIG.expiry, maxAge: 46_800, grace: 259_200, maxAprBps: 2000 });
    expect(cfg.cap.raw).toBe(10_000_000_000n);
    expect(cfg.splitCap).toBeNull(); // the default fixture is an older, single-cap series
    expect(cfg.tokens).toEqual({ receipt: C.receipt, pt: C.pt, yt: C.yt });
    const status = await series.getStatus();
    expect(status.state.factor).toBe(FACTOR);
    expect(status.state.face.symbol).toBe('PT');
    expect(status).toMatchObject({ oracleOk: true, fresh: true, entryOpen: true, finalizable: false, synced: true });
    expect((await series.getState()).lastObservation.price).toBe(110_827_600n);
    const h = await series.getHolding(OWNER);
    expect([h.receipt.raw, h.pt.raw, h.yt.raw, h.factor, h.accrued.raw]).toEqual([1n, 2n, 3n, 4n, 5n]);
    expect((await series.getClaimBalance(OWNER, 'yt')).raw).toBe(3n);
  });

  it('reads split_cap on a series that has it', async () => {
    const { series, chain } = setup();
    chain.world.cfg.splitCap = 4_000_000_000n;
    const cfg = await series.getConfig();
    expect(cfg.cap.raw).toBe(10_000_000_000n);
    expect(cfg.splitCap?.raw).toBe(4_000_000_000n);
    expect(cfg.splitCap?.symbol).toBe('USTRY');
    expect(chain.reads.map((r) => r.method).sort()).toEqual(['config', 'split_cap']);
  });

  it('maps a missing split_cap function to null, in the host and SDK wordings, but rethrows any other failure', async () => {
    const { series, chain } = setup();
    expect((await series.getConfig()).splitCap).toBeNull(); // fake: Error(WasmVm, MissingValue)
    const read = chain.read.bind(chain);
    const failWith = (make: () => Error) => {
      chain.read = (async (contract: string, method: string, args: unknown[] = []) => {
        if (method === 'split_cap') throw make();
        return read(contract, method, args);
      }) as never;
    };
    // The SDK's own error: a rewritten message with the raw simulation text as `cause`.
    failWith(() => new SpieldContractError('split_cap simulation failed', 'HostError: Error(WasmVm, MissingValue)\n invoking unknown export'));
    expect((await series.getConfig()).splitCap).toBeNull();
    // An outage must not be mistaken for an older series.
    failWith(() => new SpieldRpcError('split_cap: the RPC at https://x failed: 503'));
    await expect(series.getConfig()).rejects.toBeInstanceOf(SpieldRpcError);
    failWith(() => new SpieldContractError('split_cap failed with contract error #14.', 'HostError: Error(Contract, #14)'));
    await expect(series.getConfig()).rejects.toBeInstanceOf(SpieldContractError);
    failWith(() => new Error('socket hang up'));
    await expect(series.getConfig()).rejects.toThrow('socket hang up');
  });

  it('encodes the user-facing writes with the contract argument order', async () => {
    const { series, chain } = setup();
    await series.depositSplit({ amount: '10', minFace: '11' });
    await series.split({ amount: '1' });
    await series.withdrawReceipts({ amount: '2' });
    await series.redeem({ face: '3', minTokens: '2.5' });
    await series.claimYield();
    await series.finalize();
    await series.sync();
    expect(chain.writes.map((w) => [w.method, ...w.args])).toEqual([
      ['deposit_split', OWNER, 100_000_000n, 110_000_000n],
      ['split', OWNER, 10_000_000n, 0n],
      ['withdraw_receipts', OWNER, 20_000_000n],
      ['redeem', OWNER, 30_000_000n, 25_000_000n],
      ['claim_yield', OWNER],
      ['finalize'],
      ['sync'],
    ]);
    expect(new Set(chain.writes.map((w) => w.contract))).toEqual(new Set([C.series]));
  });

  it('moves claims through the token contract, since the series only accepts its bound tokens', async () => {
    const { series, chain } = setup();
    const to = Keypair.random().publicKey();
    await series.transferClaim({ kind: 'yt', to, amount: '1' });
    expect(chain.writes[0]).toMatchObject({ contract: C.yt, method: 'transfer', args: [OWNER, to, 10_000_000n] });
    await series.transferClaim({ kind: 'pt', to, amount: '2' });
    expect(chain.writes[1].contract).toBe(C.pt);
  });

  it('refuses to send claims to any of the series\' own contracts, for every kind', async () => {
    const { series, chain } = setup();
    const targets = { series: C.series, market: C.market!, oracle: C.oracle, receipt: C.receipt, pt: C.pt, yt: C.yt, asset: C.asset };
    for (const [name, to] of Object.entries(targets)) {
      for (const kind of ['receipt', 'pt', 'yt'] as const) {
        const err = await series.transferClaim({ kind, to, amount: '1' }).catch((e) => e);
        expect(err, `${kind} to ${name}`).toBeInstanceOf(SpieldValidationError);
        expect(err.reason).toBe('invalid_input');
        expect(err.message).toMatch(/cannot be recovered/);
      }
    }
    expect(chain.writes).toHaveLength(0);
  });

  it('syncs first when moving YT and the series is behind, but not for PT or receipts', async () => {
    const { series, chain } = setup();
    chain.world.status.synced = false;
    chain.world.statusFactor = chain.world.state.factor - chain.world.state.factor / 1000n;
    const to = Keypair.random().publicKey();
    await series.transferClaim({ kind: 'yt', to, amount: '1' });
    expect(chain.writes.map((w) => [w.contract, w.method])).toEqual([[C.series, 'sync'], [C.yt, 'transfer']]);
    chain.writes.length = 0;
    await series.transferClaim({ kind: 'pt', to, amount: '1' });
    await series.transferClaim({ kind: 'receipt', to, amount: '1' });
    expect(chain.writes.map((w) => w.method)).toEqual(['transfer', 'transfer']);
  });

  it('does not sync a YT transfer when the series is behind but the factor would not move', async () => {
    const { series, chain } = setup();
    chain.world.status.synced = false;
    await series.transferClaim({ kind: 'yt', to: Keypair.random().publicKey(), amount: '1' });
    expect(chain.writes.map((w) => w.method)).toEqual(['transfer']);
  });

  it('does not sync a YT transfer when the series is up to date or finalized', async () => {
    const { series, chain } = setup();
    const to = Keypair.random().publicKey();
    await series.transferClaim({ kind: 'yt', to, amount: '1' });
    expect(chain.writes.map((w) => w.method)).toEqual(['transfer']);
    chain.writes.length = 0;
    chain.world.status.synced = false;
    chain.world.state.finalized = true;
    await series.transferClaim({ kind: 'yt', to, amount: '1' });
    expect(chain.writes.map((w) => w.method)).toEqual(['transfer']);
  });

  it('reads claimable yield on both bases', async () => {
    const { series, chain } = setup();
    chain.world.status.synced = false;
    chain.world.statusFactor = FACTOR - 10n ** 15n;
    chain.world.holding = { receipt: 0n, pt: 0n, yt: 10_000_000_000n, factor: FACTOR, accrued: 7n };
    expect((await series.getClaimableYield(OWNER)).raw).toBe(7n);
    expect((await series.getClaimableYieldAfterSync(OWNER)).raw).toBe(7n + (10_000_000_000n * 10n ** 15n) / 10n ** 18n);
  });

  it('validates amounts before sending anything', async () => {
    const { series, chain } = setup();
    await expect(series.redeem({ face: '0' })).rejects.toBeInstanceOf(SpieldValidationError);
    await expect(series.depositSplit({ amount: '1.12345678' })).rejects.toBeInstanceOf(SpieldValidationError);
    expect(chain.writes).toHaveLength(0);
  });

  it('exposes no admin, governance or oracle-publish methods', () => {
    const names = [...Object.getOwnPropertyNames(UstrySeriesClient.prototype), ...Object.getOwnPropertyNames(UstryMarketClient.prototype)];
    for (const banned of [
      'setPaused', 'setCap', 'bindTokens', 'proposeAdmin', 'acceptAdmin', 'scheduleUpgrade', 'applyUpgrade',
      'setTimelock', 'initialize', 'pause', 'unpause', 'skim', 'setTreasury', 'scheduleFeeParams', 'applyFeeParams',
    ]) {
      expect(names).not.toContain(banned);
    }
  });
});

describe('claimableYield', () => {
  const holding = (over: Partial<Record<'yt' | 'factor' | 'accrued', bigint>>): UstryHolding => ({
    receipt: tokenAmount(0n, 'sUSTRY'), pt: tokenAmount(0n, 'PT'),
    yt: tokenAmount(over.yt ?? 0n, 'YT'), factor: over.factor ?? 0n, accrued: tokenAmount(over.accrued ?? 0n, 'USTRY'),
  });

  it('adds yield accrued since the last settle to what is already credited', () => {
    const h = holding({ yt: 10_000_000_000n, factor: FACTOR + 10n ** 15n, accrued: 7n });
    expect(claimableYield(h, { factor: FACTOR })).toBe(7n + 10_000_000_000n * 10n ** 15n / 10n ** 18n);
  });

  it('ignores a holding that never settled, or a factor that has not fallen', () => {
    expect(claimableYield(holding({ yt: 10n ** 10n, factor: 0n, accrued: 3n }), { factor: FACTOR })).toBe(3n);
    expect(claimableYield(holding({ yt: 10n ** 10n, factor: FACTOR - 1n }), { factor: FACTOR })).toBe(0n);
  });
});

describe('UstryMarketClient', () => {
  it('needs a market contract', () => {
    const config = { ...USTRY_CONFIG, contracts: { ...USTRY_CONFIG.contracts, market: undefined } };
    expect(() => new UstryMarketClient(config, new FakeUstryChain() as never)).toThrow(SpieldConfigurationError);
  });

  it('reads reserves, price, rate, LP and flags', async () => {
    const { market, chain } = setup();
    chain.world.market.lp = [5n, 6n, 7n];
    const reserves = await market.getReserves();
    expect(reserves.ptReserve).toMatchObject({ raw: 2_911_610_017n, symbol: 'PT' });
    expect(reserves.assetReserve).toMatchObject({ raw: 3_105_535_290n, symbol: 'USTRY' });
    expect((await market.getPtPrice()).value).toBeCloseTo(0.99915, 5);
    expect(await market.getImpliedApyPct()).toBeCloseTo(3.391764777, 6);
    expect(await market.isYtEntryOpen()).toBe(true);
    expect(await market.isCustodyOk()).toBe(true);
    expect(await market.isPaused()).toBe(false);
    const lp = await market.getLpPosition(OWNER);
    expect([lp.shares.raw, lp.pt.raw, lp.asset.raw]).toEqual([5n, 6n, 7n]);
  });

  it('treats a zero implied rate as no rate', async () => {
    const { market, chain } = setup();
    chain.world.market.implied_apy = 0n;
    expect(await market.getImpliedApyPct()).toBeNull();
  });

  it('encodes trades and liquidity with the contract argument order, deadline 0 by default', async () => {
    const { market, chain } = setup();
    await market.swapExactAssetForPt({ assetIn: '1', minPtOut: '1.1' });
    await market.swapExactPtForAsset({ ptIn: '2' });
    await market.buyYtExactOut({ ytOut: '3', maxAssetIn: '0.5', deadlineLedger: 99 });
    await market.sellYtExactIn({ ytIn: '4', minAssetOut: '0.1' });
    await market.addLiquidity({ ptIn: '5', assetIn: '4.5' });
    await market.removeLiquidity({ shares: '6', minPtOut: '1' });
    expect(chain.writes.map((w) => [w.method, ...w.args])).toEqual([
      ['swap_exact_asset_for_pt', OWNER, 10_000_000n, 11_000_000n, 0],
      ['swap_exact_pt_for_asset', OWNER, 20_000_000n, 0n, 0],
      ['buy_yt_exact_out', OWNER, 30_000_000n, 5_000_000n, 99],
      ['sell_yt_exact_in', OWNER, 40_000_000n, 1_000_000n, 0],
      ['add_liquidity', OWNER, 50_000_000n, 45_000_000n, 0n],
      ['remove_liquidity', OWNER, 60_000_000n, 10_000_000n, 0n],
    ]);
    expect(new Set(chain.writes.map((w) => w.contract))).toEqual(new Set([C.market]));
  });

  it('simulates the real entry points as the trader with a zero floor', async () => {
    const { market, chain } = setup();
    chain.world.sims.swap_exact_asset_for_pt = 123n;
    expect(await market.simulateBuyPt(OWNER, 10n)).toBe(123n);
    expect(await market.simulateSellPt(OWNER, 10n)).toBeNull();
    await market.simulateBuyYt(OWNER, 5n, 9n);
    await market.simulateSellYt(OWNER, 5n);
    expect(chain.sims.map((c) => [c.method, ...c.args])).toEqual([
      ['swap_exact_asset_for_pt', OWNER, 10n, 0n, 0],
      ['swap_exact_pt_for_asset', OWNER, 10n, 0n, 0],
      ['buy_yt_exact_out', OWNER, 5n, 9n, 0],
      ['sell_yt_exact_in', OWNER, 5n, 0n, 0],
    ]);
  });

  it('returns raw 0 for a size the pool cannot quote', async () => {
    const { market, chain } = setup();
    chain.world.quotes.quote_buy_pt = () => 0n;
    expect((await market.quoteBuyPt('1')).raw).toBe(0n);
  });
});
