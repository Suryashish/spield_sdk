import { Account, Asset, Contract, Networks, Operation, TransactionBuilder, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { vi } from 'vitest';
import { createBlendSeries } from '../../src/series/blend';
import type { SeriesContext } from '../../src/series/context';
import type { SpieldSigner } from '../../src/signer';
import type { TransactionResult } from '../../src/types';
import { testnet, type BlendSeriesConfig } from '../../src/config';
import { testSigner } from './fake-soroban';
import { blend3 } from './series';

export const OWNER = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';

/** What a real write hands its signer: a contract call (Soroban) or, for a trustline, a classic tx. */
const unsignedTx = (contractCall: boolean) => {
  const builder = new TransactionBuilder(new Account(OWNER, '1'), { fee: '100', networkPassphrase: Networks.TESTNET });
  builder.addOperation(contractCall
    ? new Contract(blend3.contracts.market).call('noop')
    : Operation.changeTrust({ asset: new Asset(blend3.ptAsset.code, blend3.ptAsset.issuer) }));
  return builder.setTimeout(300).build().toXDR();
};
const sign = (signer: SpieldSigner | undefined, contractCall: boolean) =>
  signer?.signTransaction(unsignedTx(contractCall), { networkPassphrase: Networks.TESTNET, address: OWNER });
export const NOW = 1_790_000_000; // a fixed "now", well before blend-3's expiry
export const HASH = (c: string) => c.repeat(64);

type Role = 'sr' | 'strategy' | 'yieldEngine' | 'market' | 'vault' | 'router' | 'pt' | 'usdc';
/** A canned answer: a value, a function of the decoded args, or an Error to throw. */
export type Answer = unknown | ((args: unknown[]) => unknown);
export type Scenario = Record<string, Answer>;

export type Call = { role: Role; method: string; args: unknown[] };

/**
 * A scripted stand-in for `SorobanClient`. Keys are `role.method` (e.g. `router.quote_buy_pt_with_usdc`);
 * a method with no answer throws the same `MissingValue` error an older binary produces, so leaving a
 * key out is how a test models a deployment that lacks that entry point.
 */
export class ScriptedSoroban {
  readonly reads: Call[] = [];
  readonly writes: Call[] = [];
  /** Answers for `simulateAs`; absent means "cannot simulate", so the router falls back to its quote. */
  simulations: Record<string, bigint> = {};
  /** Side effects of a successful write, keyed `role.method`. */
  onWrite: Record<string, (args: unknown[]) => void> = {};
  /** Shared order log across reads-free events: writes and trustline calls. */
  log: string[] = [];
  private seq = 0;

  constructor(
    private readonly config: BlendSeriesConfig,
    public scenario: Scenario,
  ) {}

  private roleOf(contract: string): Role {
    const entry = Object.entries(this.config.contracts).find(([, id]) => id === contract);
    if (!entry) throw new Error(`unknown contract ${contract}`);
    return entry[0] as Role;
  }

  async read<T>(contract: string, method: string, args: xdr.ScVal[] = []): Promise<T> {
    const role = this.roleOf(contract);
    const native = args.map((a) => scValToNative(a));
    this.reads.push({ role, method, args: native });
    const key = `${role}.${method}`;
    if (!(key in this.scenario)) {
      throw new Error(`${method} failed: HostError: Error(WasmVm, MissingValue)`);
    }
    const answer = this.scenario[key];
    const value = typeof answer === 'function' ? (answer as (a: unknown[]) => unknown)(native) : answer;
    if (value instanceof Error) throw value;
    return value as T;
  }

  async simulateAs(_invoker: string, contract: string, method: string): Promise<bigint | null> {
    return this.simulations[`${this.roleOf(contract)}.${method}`] ?? null;
  }

  /** The account each write's signer reported, i.e. the account the transaction was built for. */
  signerAddresses: string[] = [];

  async write(contract: string, method: string, args: xdr.ScVal[] = [], signer?: SpieldSigner): Promise<TransactionResult> {
    if (signer) this.signerAddresses.push(await signer.getAddress()); // the real client builds for this account
    await sign(signer, true); // like the real client: simulate, then ask the signer, then submit
    const role = this.roleOf(contract);
    const native = args.map((a) => scValToNative(a));
    this.writes.push({ role, method, args: native });
    this.log.push(`${role}.${method}`);
    this.onWrite[`${role}.${method}`]?.(native);
    const hash = HASH((++this.seq).toString(16).slice(-1));
    return { hash, status: 'success', explorerUrl: `https://example.test/tx/${hash}` };
  }

  readsOf(method: string) {
    return this.reads.filter((r) => r.method === method);
  }
}

const e6 = (n: number) => BigInt(Math.round(n * 1e7));

/** A healthy, current-binary, liquid series. Tests override single keys. */
export const healthy = (): Scenario => ({
  'sr.total_assets': e6(2000),
  'sr.deposit_cap': e6(5000),
  'sr.deposit_headroom': e6(3000),
  'sr.is_paused': false,
  'sr.exchange_rate': 1_050_000_000_000n,
  'sr.rate_snapshot': [1_050_000_000_000n, 1_052_000_000_000n],
  'sr.realizable_rate': 1_052_000_000_000n,
  'sr.total_principal': e6(1900),
  'sr.balance': 0n,
  'sr.preview_redeem': (a: unknown[]) => ((a[0] as bigint) * 1_050_000_000_000n) / 10n ** 12n,
  'yieldEngine.is_paused': false,
  'yieldEngine.py_index_current': 1_050_000_000_000n,
  'yieldEngine.balance': 0n,
  'yieldEngine.claimable_interest': 0n,
  'yieldEngine.yield_fee_bps': 500n,
  'market.reserves': [e6(1000), e6(950)],
  'market.asset_reserve': e6(997.5),
  'market.pt_price': 990_000_000_000n,
  'market.implied_apy': 50_000_000_000n,
  'market.is_paused': false,
  'market.lp_position': [0n, 0n, 0n],
  'market.quote_buy_yt': e6(0.02),
  'market.quote_sell_yt': e6(0.015),
  'router.is_paused': false,
  'router.quote_buy_pt_with_usdc': (a: unknown[]) => ((a[0] as bigint) * 101n) / 100n,
  'router.quote_sell_pt_for_usdc': (a: unknown[]) => ((a[0] as bigint) * 98n) / 100n,
  'router.quote_buy_yt_with_usdc': e6(0.021),
  'router.quote_sell_yt_for_usdc': e6(0.0155),
  'router.quote_redeem_py_for_usdc': (a: unknown[]) => ((a[0] as bigint) * 1_050_000_000_000n) / 10n ** 12n,
  'router.quote_claim_yield': 0n,
  'vault.stats': {
    pt_inventory: e6(900), yt_inventory: e6(900), total_liability: e6(100), coupon_capacity: e6(790),
    total_residue: 0n, total_collected: 0n, rate_bps: 300, maturity: BigInt(blend3.expiry), open_receipts: 1n,
  },
  'vault.is_paused': false,
  // No receipts by default: every id is "not found" (#60), exactly as on chain.
  'vault.get_receipt': new Error('get_receipt failed: HostError: Error(Contract, #60)'),
  'vault.loss_factor': 10n ** 12n,
  'vault.quote': (a: unknown[]) => [(a[0] as bigint) + (a[0] as bigint) / 100n, (a[0] as bigint) / 100n, 300],
  // A funded wallet by default, so write tests reach the contract; the no-USDC case sets its own.
  'usdc.balance': 10_000_000_000_000n,
  'usdc.name': 'USDC:GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56',
  'pt.balance': 0n,
});

export type Harness = ReturnType<typeof makeSeries>;

export const makeSeries = (
  opts: {
    scenario?: Scenario;
    config?: BlendSeriesConfig;
    now?: number;
    signer?: SpieldSigner | null;
    needsTrustline?: boolean;
  } = {},
) => {
  const config = opts.config ?? blend3;
  const soroban = new ScriptedSoroban(config, opts.scenario ?? healthy());
  const state = { needsTrustline: opts.needsTrustline ?? false, now: opts.now ?? NOW };
  const ensure = vi.fn(async (_owner?: string, _assets?: unknown, signer?: SpieldSigner): Promise<TransactionResult> => {
    await sign(signer, false);
    soroban.log.push('trustline');
    state.needsTrustline = false;
    return { hash: HASH('f'), status: 'success', explorerUrl: 'https://example.test/tx/trustline' };
  });
  const missing = vi.fn(async () => (state.needsTrustline ? [config.ptAsset] : []));
  const signer = opts.signer === null ? undefined : (opts.signer ?? testSigner(OWNER));
  const ctx: SeriesContext = { network: testnet(), signer, simulationSource: OWNER };
  const series = createBlendSeries(config, ctx, {
    soroban: soroban as never,
    trustlines: { missing, ensure },
    now: () => state.now,
  });
  return { series, soroban, state, ensure, missing, config };
};
