import { scValToNative } from '@stellar/stellar-sdk';
import { testnet, TESTNET_SERIES, type UstrySeriesConfig } from '../../src/config';
import type { SeriesContext } from '../../src/series/context';
import type { UstryInternals } from '../../src/series/ustry';
import type { TransactionResult } from '../../src/types';
import { testSigner } from './fake-soroban';

export const USTRY_CONFIG = TESTNET_SERIES.find((s) => s.id === 'testnet-ustry-2') as UstrySeriesConfig;
export const OWNER = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';
const C = USTRY_CONFIG.contracts;

/** Numbers close to the live Series 2 on 2026-11-19: NAV 1.108276, factor ~0.9023, PT at ~0.99915 of face. */
export const FACTOR = 902_302_314_585_897_376n;
export const START = USTRY_CONFIG.expiry - 10 * 86_400;

export type World = {
  now: number;
  /** `splitCap: null` models an older series with no `split_cap` view: reading it fails as a missing function. */
  cfg: { paused: boolean; cap: bigint; splitCap: bigint | null; expiry: number; max_age: bigint; grace: bigint };
  state: {
    finalized: boolean; factor: bigint; high_water: bigint; receipts: bigint; backing: bigint; face: bigint;
    total_yt: bigint; obsPrice: bigint; obsAt: number;
  };
  status: { oracle_ok: boolean; fresh: boolean; entry_open: boolean; finalizable: boolean; synced: boolean };
  /** When set, `status().state.factor` is this (a simulated fold ahead of the stored state). */
  statusFactor?: bigint;
  holding: { receipt: bigint; pt: bigint; yt: bigint; factor: bigint; accrued: bigint };
  custody: bigint;
  /** `null` = no trustline: the asset contract reverts with #13 on a balance read. */
  walletUstry: bigint | null;
  market: {
    reserves: [bigint, bigint]; pt_price: bigint; implied_apy: bigint; yt_entry_open: boolean;
    custody_ok: boolean; paused: boolean; lp: [bigint, bigint, bigint];
  };
  /** Quote views keyed by method; receive the (raw) amount. */
  quotes: Record<string, (amount: bigint) => bigint>;
  /** Simulated real entry points keyed by method; `null` = the simulation cannot run. */
  sims: Record<string, bigint | null>;
  /** Methods that should throw when read. */
  failing: Set<string>;
  /** Run after each write, so a test can model finalize changing state. */
  onWrite?: (method: string, args: unknown[], world: World) => void;
};

export const defaultWorld = (): World => ({
  now: START,
  cfg: { paused: false, cap: 10_000_000_000n, splitCap: null, expiry: USTRY_CONFIG.expiry, max_age: 46_800n, grace: 259_200n },
  state: {
    finalized: false, factor: FACTOR, high_water: 110_827_600n,
    receipts: 387_068_936n, backing: 3_040_977_007n, face: 3_370_162_498n, total_yt: 3_370_162_498n,
    obsPrice: 110_827_600n, obsAt: START - 3_600,
  },
  status: { oracle_ok: true, fresh: true, entry_open: true, finalizable: false, synced: true },
  holding: { receipt: 0n, pt: 0n, yt: 0n, factor: 0n, accrued: 0n },
  custody: 387_068_936n + 3_040_977_007n,
  walletUstry: 1_000_000_000n,
  market: {
    reserves: [2_911_610_017n, 3_105_535_290n], pt_price: 999_149_312_323n, implied_apy: 33_917_647_770n,
    yt_entry_open: true, custody_ok: true, paused: false, lp: [0n, 0n, 0n],
  },
  quotes: {
    quote_buy_pt: (a) => (a * 11_091_899n) / 10_000_000n,
    quote_sell_pt: (a) => (a * 9_015_108n) / 10_000_000n,
    quote_buy_yt: (a) => (a * 7_916n) / 10_000_000n,
    quote_buy_yt_face: (a) => a,
    quote_sell_yt: (a) => (a * 7_436n) / 10_000_000n,
  },
  sims: {},
  failing: new Set(),
});

const stateObj = (w: World) => ({
  total_yt: w.state.total_yt, high_water: w.state.high_water, factor: w.state.factor,
  last_observation: { price: w.state.obsPrice, timestamp: BigInt(w.state.obsAt) },
  anchor: { price: 110_690_200n, timestamp: BigInt(w.state.obsAt - 86_400) },
  finalized: w.state.finalized, receipts: w.state.receipts, face: w.state.face, backing: w.state.backing,
});

export type Call = { contract: string; method: string; args: unknown[] };

/** A SorobanClient stand-in that answers reads from a `World`, records writes and simulations. */
export class FakeUstryChain {
  readonly reads: Call[] = [];
  readonly writes: Call[] = [];
  readonly sims: Call[] = [];
  private n = 0;
  constructor(readonly world: World = defaultWorld()) {}

  private decode = (args: unknown[]) => args.map((a) => scValToNative(a as never));

  async read<T>(contract: string, method: string, args: unknown[] = []): Promise<T> {
    const w = this.world;
    const native = this.decode(args);
    this.reads.push({ contract, method, args: native });
    if (w.failing.has(method)) throw new Error(`${method} failed: simulated outage`);
    const amount = native[0] as bigint;
    if (contract === C.asset) {
      if (method === 'name') return 'USTRY:GC3CW7EDYRTWQ635VDIGY6S4ZUF5L6TQ7AA4MWS7LEQDBLUSZXV7UPS4' as T;
      if (method === 'balance') {
        if (native[0] === C.series) return w.custody as T;
        if (w.walletUstry === null) throw new Error('balance failed: HostError: Error(Contract, #13)');
        return w.walletUstry as T;
      }
    }
    if (contract === C.series) {
      switch (method) {
        case 'config':
          return {
            admin: 'GDXHBXYT23MUJWOKNZLTRBYJA2H6LDIL2DVHJCVITEFKQK5QUT2LPBJF', asset: C.asset, oracle: C.oracle,
            tokens: [C.receipt, C.pt, C.yt], paused: w.cfg.paused, cap: w.cfg.cap, expiry: BigInt(w.cfg.expiry),
            max_age: w.cfg.max_age, grace: w.cfg.grace, max_apr_bps: 2000, window: 16,
          } as T;
        case 'split_cap':
          if (w.cfg.splitCap === null) throw new Error('split_cap failed: HostError: Error(WasmVm, MissingValue)');
          return w.cfg.splitCap as T;
        case 'state': return stateObj(w) as T;
        case 'status':
          return {
            state: w.statusFactor === undefined ? stateObj(w) : { ...stateObj(w), factor: w.statusFactor },
            boundary_seen: false, ...w.status,
          } as T;
        case 'balance': return { ...w.holding } as T;
        case 'claim_balance': return ([w.holding.receipt, w.holding.pt, w.holding.yt][Number(native[1])]) as T;
      }
    }
    if (contract === C.market) {
      const m = w.market;
      switch (method) {
        case 'reserves': return m.reserves as T;
        case 'pt_price': return m.pt_price as T;
        case 'implied_apy': return m.implied_apy as T;
        case 'yt_entry_open': return m.yt_entry_open as T;
        case 'custody_ok': return m.custody_ok as T;
        case 'is_paused': return m.paused as T;
        case 'lp_position': return m.lp as T;
        default: if (w.quotes[method]) return w.quotes[method](amount) as T;
      }
    }
    throw new Error(`FakeUstryChain: unhandled read ${contract.slice(0, 4)}.${method}`);
  }

  async simulateAs(owner: string, contract: string, method: string, args: unknown[] = []): Promise<bigint | null> {
    this.sims.push({ contract, method, args: [owner, ...this.decode(args).slice(1)] });
    return this.world.sims[method] ?? null;
  }

  async write(contract: string, method: string, args: unknown[] = []): Promise<TransactionResult> {
    const native = this.decode(args);
    this.writes.push({ contract, method, args: native });
    this.world.onWrite?.(method, native, this.world);
    this.n += 1;
    const hash = this.n.toString(16).padStart(64, '0');
    return { hash, status: 'success', explorerUrl: `https://example.test/tx/${hash}` };
  }
}

export type Setup = ReturnType<typeof setup>;

/** Build a USTRY series handle over a fake chain. `now` follows `chain.world.now`. */
export const setup = (
  mutate?: (w: World) => void,
  opts: { config?: UstrySeriesConfig; missingTrustline?: boolean } = {},
) => {
  const chain = new FakeUstryChain();
  mutate?.(chain.world);
  const trustlineCalls = { missing: 0, ensure: 0 };
  const internals: UstryInternals = {
    soroban: chain as never,
    now: () => chain.world.now,
    trustlines: {
      missing: async (_n, _o, assets) => {
        trustlineCalls.missing += 1;
        return opts.missingTrustline ? assets : [];
      },
      ensure: async () => {
        trustlineCalls.ensure += 1;
        return { hash: 'f'.repeat(64), status: 'success', explorerUrl: 'https://example.test/tx/trust' };
      },
    },
  };
  const ctx: SeriesContext = { network: testnet(), signer: testSigner(OWNER), simulationSource: OWNER };
  return { chain, internals, ctx, trustlineCalls, config: opts.config ?? USTRY_CONFIG };
};

export const lastWrite = (chain: FakeUstryChain) => chain.writes.at(-1)!;
