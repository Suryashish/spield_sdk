import { scValToNative, type xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { SrMarketClient } from '../../src/sr-market';
import { SrTokensClient } from '../../src/sr-tokens';
import { SrVaultClient } from '../../src/sr-vault';
import { StandardizedReturnClient } from '../../src/sr';
import { YieldEngineClient } from '../../src/yield-engine';
import { FakeSoroban, testSigner } from '../helpers/fake-soroban';
import { blend3Deployment } from '../helpers/series';

const network = blend3Deployment();
const owner = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const responses: Record<string, unknown> = {
  exchange_rate: 1_055_000_000_000n,
  total_supply: 100_000_000n,
  total_assets: 105_500_000n,
  max_redeemable: (1n << 127n) - 1n,
  deposit_cap: 1_000_000_000n,
  deposit_headroom: 900_000_000n,
  preview_deposit: 9_478_672n,
  preview_redeem: 10_550_000n,
  balance: 10_000_000n,
  assets_of: 10_550_000n,
  is_paused: false,
  solvency: [600_000_000n, 590_000_000n, 10_000_000n],
  total_py: 500_000_000n,
  total_accrued: 1_000_000n,
  py_index: 1_055_000_000_000n,
  yield_fee_bps: 500n,
  expiry: 2_000_000_000n,
  is_expired: false,
  claimable_interest: 500_000n,
  interest_of: { index: 1n, accrued: 2n, withdrawn: 3n },
  reserves: [200_000_000n, 190_000_000n, 200_000_000n],
  pt_price: 988_000_000_000n,
  implied_apy: 50_000_000_000n,
  fee_bps: 30n,
  total_shares: 10n,
  lp_position: [1n, 2n, 3n],
  stats: {
    pt_inventory: 1n, yt_inventory: 2n, total_liability: 3n,
    coupon_capacity: 4n, rate_bps: 500n, maturity: 2_000_000_000n,
  },
  get_receipt: null,
};

const fake = () => new FakeSoroban((method) => responses[method]);
const argOf = (args: unknown[], i: number) => scValToNative(args[i] as xdr.ScVal);

describe('v2 flow integration', () => {
  it('wraps USDC into SR with the arguments the SR contract expects', async () => {
    const rpc = fake();
    const sr = new StandardizedReturnClient(network, rpc as never, testSigner());

    // Read side: 10 USDC at a 1.055 rate.
    expect((await sr.previewDeposit({ amount: '10' })).formatted).toBe('0.9478672');
    const rate = await sr.getExchangeRate();
    expect(sr.underlyingToSr(100_000_000n, rate)).toBe(94_786_729n);
    expect(sr.srToUnderlying(94_786_729n, rate)).toBe(99_999_999n);

    await sr.deposit({ amount: '10', minSharesOut: '9' });
    const call = rpc.writes.at(-1)!;
    expect(call.method).toBe('deposit');
    expect(call.contract).toBe(network.contracts.sr);
    // from, receiver, amount, minSharesOut
    expect(argOf(call.args, 0)).toBe(owner);
    expect(argOf(call.args, 1)).toBe(owner);
    expect(argOf(call.args, 2)).toBe(100_000_000n);
    expect(argOf(call.args, 3)).toBe(90_000_000n);
  });

  it('mints PT + YT from SR through the yield engine', async () => {
    const rpc = fake();
    const engine = new YieldEngineClient(network, rpc as never, testSigner());

    const state = await engine.getState();
    expect(state.solvent).toBe(true);
    expect(state.expired).toBe(false);

    await engine.mintPy({ srIn: '5' });
    const call = rpc.writes.at(-1)!;
    expect(call.method).toBe('mint_py');
    expect(call.contract).toBe(network.contracts.yieldEngine);
    // from, receiver, srIn — PT and YT are both minted to the receiver.
    expect(argOf(call.args, 0)).toBe(owner);
    expect(argOf(call.args, 1)).toBe(owner);
    expect(argOf(call.args, 2)).toBe(50_000_000n);

    // The inverse burns matched PT + YT back into SR.
    await engine.redeemPy({ amount: '5' });
    expect(rpc.writes.at(-1)?.method).toBe('redeem_py');
  });

  it('routes a mint to a different receiver when one is given', async () => {
    const rpc = fake();
    const engine = new YieldEngineClient(network, rpc as never, testSigner());
    const receiver = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    await engine.mintPy({ srIn: '1', receiver });
    const call = rpc.writes.at(-1)!;
    expect(argOf(call.args, 0)).toBe(owner);
    expect(argOf(call.args, 1)).toBe(receiver);
  });

  it('reads balances through the token client and treats a missing PT trustline as a zero balance', async () => {
    const rpc = fake();
    const tokens = new SrTokensClient(
      network,
      rpc as never,
      { getPtTrustline: async () => ({ pt: true, ready: true }) } as never,
    );
    const balances = await tokens.getBalances({ owner });
    expect(balances.usdc.raw).toBe(10_000_000n);
    expect(balances.sr.raw).toBe(10_000_000n);

    const failing = new FakeSoroban((method) => {
      if (method === 'balance') throw new Error('trustline entry is missing');
      return undefined;
    });
    const noTrustline = new SrTokensClient(network, failing as never, { getPtTrustline: async () => ({ pt: false, ready: false }) } as never);
    expect((await noTrustline.getBalance({ token: 'PT', owner })).raw).toBe(0n);
  });

  it('reads an LP position and the vault scan against the same fake', async () => {
    const rpc = fake();
    const market = new SrMarketClient(network, rpc as never, testSigner());
    const vault = new SrVaultClient(network, rpc as never, testSigner());
    expect((await market.getLpPosition({ owner })).shares.raw).toBe(1n);
    // get_receipt answers null: every id looks missing, so the scan stops after five misses.
    expect(await vault.getOwnerReceipts({ owner, maxScan: 64 })).toEqual([]);
  });
});
