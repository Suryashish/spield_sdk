import { ownerOrSigner } from './internal';
import { tokenAmount } from './amount';
import { TESTNET_SERIES, testnet, type SeriesConfig, type SeriesSource, type SpieldNetwork } from './config';
import { SpieldConfigurationError, SpieldSignerError, SpieldValidationError } from './errors';
import {
  fetchSeriesRegistry,
  validateSeriesConfig,
  type SeriesRegistryOptions,
  type SeriesRegistryStatus,
} from './registry';
import { createBlendSeries } from './series/blend';
import { summarize, type SeriesContext } from './series/context';
import type {
  BlendSeries,
  SeriesAsset,
  SeriesPosition,
  SeriesStatus,
  SeriesSummary,
  SpieldSeries,
  UstrySeries,
} from './series/types';
import { createUstrySeries } from './series/ustry';
import type { SpieldSigner } from './signer';
import { DEFAULT_SIMULATION_SOURCE } from './soroban';
import type { TokenAmount } from './types';

export type SpieldClientOptions = {
  /** Defaults to `testnet()`. */
  network?: SpieldNetwork;
  /** Needed for writes. Reads work without one. */
  signer?: SpieldSigner;
  /**
   * Series to serve. Defaults to every known Testnet series (`TESTNET_SERIES`). Pass your own list
   * (built with `defineSeries`) to add a new deployment or to restrict the client to a few.
   */
  series?: readonly SeriesConfig[];
  /**
   * Series `client.series()` returns when called without an id. Defaults to the newest live Blend
   * series. With the hosted list on (the default) an unknown id is reported by `series()`, since the
   * list may add it; with `registry: false` the constructor throws.
   */
  defaultSeries?: string;
  /**
   * The hosted, signed series list that adds series launched after this SDK version. On by default
   * for Testnet; the client starts loading it as soon as it is created (see `loadSeries()`). Off when
   * you pass your own `series` or a custom network, unless you set this. `false` turns it off.
   */
  registry?: SeriesRegistryOptions | false;
  /** Account used as the source for read-only simulations. */
  simulationSource?: string;
  /** Maximum time to wait for RPC to index a submitted transaction. Defaults to 120 seconds. */
  confirmationTimeoutMs?: number;
  /** Delay between confirmation polls. Defaults to 1 second. */
  confirmationPollIntervalMs?: number;
  /** Deadline for each RPC call, so an unresponsive RPC fails with SpieldRpcError. Defaults to 30 seconds. */
  rpcTimeoutMs?: number;
};

export type ListSeriesFilter = {
  source?: SeriesSource;
  status?: SeriesStatus;
};

export type Portfolio = {
  owner: string;
  /** Only series where the wallet holds something. */
  positions: SeriesPosition[];
  /** `estimatedValue` summed per asset (USDC and USTRY are never added together). */
  totals: Partial<Record<SeriesAsset, TokenAmount>>;
  /** Series that could not be read (RPC hiccup, archived contract). The rest of the portfolio is still valid. */
  errors: { seriesId: string; message: string }[];
};

/**
 * The Spield client.
 *
 * ```ts
 * const spield = new SpieldClient({ signer });
 * spield.listSeries({ status: 'live' });          // pick one
 * const s = spield.series('testnet-blend-3');
 * await s.getInfo();                               // implied APY, liquidity, what's possible
 * await s.buyPt({ amount: '100' });                // lock a fixed rate
 * ```
 */
export class SpieldClient {
  readonly network: SpieldNetwork;
  private readonly configs: SeriesConfig[];
  private readonly context: SeriesContext;
  private readonly defaultSeriesId?: string;
  private readonly handles = new Map<string, SpieldSeries>();
  private readonly registry: SeriesRegistryOptions | null;
  /** Ids the client was created with. The hosted list can add series but never change these. */
  private readonly ownIds: ReadonlySet<string>;
  /** Ids the hosted list added. Once added, an entry is never replaced (a published id never changes). */
  private readonly remoteIds = new Set<string>();
  private registryLoad?: Promise<SeriesRegistryStatus>;
  private registryPending = false;
  private registryError?: string;
  private registryFailedAt = 0;
  /** `issuedAt` of the newest list applied, so a replayed older file is refused. */
  private registryIssuedAt = 0;

  constructor(options: SpieldClientOptions = {}) {
    this.network = options.network ?? testnet();
    this.configs = [...(options.series ?? TESTNET_SERIES)];
    const ids = new Set<string>();
    for (const c of this.configs) {
      if (ids.has(c.id)) throw new SpieldConfigurationError(`Duplicate series id "${c.id}".`);
      ids.add(c.id);
    }
    this.ownIds = ids;
    const registryOn = options.registry === false
      ? false
      : options.registry !== undefined || (!options.series && this.network.key === 'testnet');
    this.registry = registryOn ? (options.registry || {}) : null;
    // With the hosted list on, the default may be a series it adds, so the check waits for `series()`.
    if (options.defaultSeries && !ids.has(options.defaultSeries) && !this.registry) {
      throw new SpieldConfigurationError(`defaultSeries "${options.defaultSeries}" is not in the series list.`);
    }
    this.defaultSeriesId = options.defaultSeries;
    this.context = {
      network: this.network,
      signer: options.signer,
      simulationSource: options.simulationSource ?? DEFAULT_SIMULATION_SOURCE,
      confirmationTimeoutMs: options.confirmationTimeoutMs,
      rpcTimeoutMs: options.rpcTimeoutMs,
      confirmationPollIntervalMs: options.confirmationPollIntervalMs,
    };
    if (this.registry) void this.loadSeries();
  }

  /**
   * Loads the hosted series list, which adds series launched after this SDK version. The client
   * starts this on its own when it is created; await it before `listSeries()` or `series(id)` to be
   * sure a brand-new series is included. Never throws: if the list cannot be fetched or its signature
   * does not verify, the built-in list stays in use and `state` is `'failed'`.
   *
   * Calling it again returns the same result without a new download, except that a failed load is
   * retried once 30 seconds have passed. Pass `{ refresh: true }` to download again, for a
   * long-running process that should notice a series launched while it runs. Only one download
   * runs at a time.
   */
  loadSeries(options: { refresh?: boolean } = {}): Promise<SeriesRegistryStatus> {
    if (!this.registry) return Promise.resolve({ state: 'disabled', added: [], skipped: [] });
    if (this.registryPending && this.registryLoad) return this.registryLoad;
    const retryFailure = !!this.registryError && Date.now() - this.registryFailedAt > RETRY_FAILED_LOAD_MS;
    if (!this.registryLoad || options.refresh || retryFailure) this.registryLoad = this.fetchRegistry(this.registry);
    return this.registryLoad;
  }

  /** Appended to "unknown series" errors so a caller knows the hosted list is involved. */
  private registryHint(): string {
    if (this.registryPending) return ' If it is a newly launched series, the hosted series list is still loading: await spield.loadSeries() first.';
    if (this.registryError) return ` The hosted series list could not be loaded (${this.registryError}).`;
    return '';
  }

  private async fetchRegistry(registry: SeriesRegistryOptions): Promise<SeriesRegistryStatus> {
    this.registryPending = true;
    const skipped: SeriesRegistryStatus['skipped'] = [];
    try {
      const payload = await fetchSeriesRegistry(registry, this.network.networkPassphrase);
      if (payload.issuedAt < this.registryIssuedAt) {
        throw new Error('the list is older than one this client already loaded (a stale cache or a replay)');
      }
      this.registryIssuedAt = payload.issuedAt;
      for (const raw of payload.series) {
        const rawId = (raw as { id?: unknown })?.id;
        let config: SeriesConfig;
        try {
          config = validateSeriesConfig(raw);
        } catch (e) {
          skipped.push({ id: typeof rawId === 'string' ? rawId : '(no id)', reason: (e as Error).message });
          continue;
        }
        const at = this.configs.findIndex((c) => c.id === config.id);
        if (at < 0) {
          this.configs.push(config);
          this.remoteIds.add(config.id);
        } else if (normalized(this.configs[at]) !== canonical(config)) {
          // Never replace an entry: an id's addresses are fixed once published, so an older signed
          // file replayed later cannot point an id somewhere else.
          skipped.push({
            id: config.id,
            reason: this.ownIds.has(config.id)
              ? 'differs from the entry this client was created with, which is kept'
              : 'differs from the entry an earlier list added, which is kept',
          });
        }
      }
      this.registryError = undefined;
      return { state: 'loaded', added: [...this.remoteIds], skipped };
    } catch (e) {
      this.registryError = e instanceof Error ? e.message : String(e);
      this.registryFailedAt = Date.now();
      return { state: 'failed', added: [...this.remoteIds], skipped, error: this.registryError };
    } finally {
      this.registryPending = false;
    }
  }

  /** Every series this client knows, newest maturity first. No network call. */
  listSeries(filter: ListSeriesFilter = {}): SeriesSummary[] {
    const now = Math.floor(Date.now() / 1000);
    return this.configs
      .map((c) => summarize(c, now))
      .filter((s) => (!filter.source || s.source === filter.source) && (!filter.status || s.status === filter.status))
      .sort((a, b) => b.expiry - a.expiry);
  }

  /**
   * A handle for one series. Without an id: `defaultSeries` if you set one, otherwise the newest
   * live Blend series, otherwise the newest live series of any source. Narrow with `s.source === 'blend'` to reach `s.fixedRate`.
   */
  series(id?: string): SpieldSeries {
    const resolved = id ?? this.defaultSeriesId
      ?? this.listSeries({ source: 'blend', status: 'live' })[0]?.id
      ?? this.listSeries({ status: 'live' })[0]?.id;
    if (!resolved) {
      throw new SpieldConfigurationError(`No live series is configured. Pass a series id; see listSeries().${this.registryHint()}`);
    }
    const cached = this.handles.get(resolved);
    if (cached) return cached;
    const config = this.configs.find((c) => c.id === resolved);
    if (!config) {
      const known = this.configs.map((c) => c.id).join(', ');
      throw new SpieldConfigurationError(`Unknown series "${resolved}". Known series: ${known}.${this.registryHint()}`);
    }
    const handle = config.source === 'blend'
      ? createBlendSeries(config, this.context)
      : createUstrySeries(config, this.context);
    this.handles.set(resolved, handle);
    return handle;
  }

  /** Typed shortcut for a Blend series; throws if the id is a USTRY series. */
  blendSeries(id?: string): BlendSeries {
    const resolved = id ?? this.listSeries({ source: 'blend', status: 'live' })[0]?.id;
    if (!resolved) throw new SpieldConfigurationError(`No live Blend series is configured. Pass a series id.${this.registryHint()}`);
    const s = this.series(resolved);
    if (s.source !== 'blend') throw new SpieldConfigurationError(`Series "${s.id}" is not a Blend series.`);
    return s;
  }

  /** Typed shortcut for a USTRY series; defaults to the newest live one. */
  ustrySeries(id?: string): UstrySeries {
    const resolved = id ?? this.listSeries({ source: 'ustry', status: 'live' })[0]?.id;
    if (!resolved) throw new SpieldConfigurationError(`No live USTRY series is configured. Pass a series id.${this.registryHint()}`);
    const s = this.series(resolved);
    if (s.source !== 'ustry') throw new SpieldConfigurationError(`Series "${s.id}" is not a USTRY series.`);
    return s;
  }

  /**
   * Every position a wallet holds, across all series (live and matured), so nothing that is still
   * redeemable is missed. Defaults to the signer's address.
   */
  async getPortfolio(input: { owner?: string; series?: string[] } = {}): Promise<Portfolio> {
    const owner = await ownerOrSigner(input.owner, this.context.signer);
    if (input.series !== undefined && !Array.isArray(input.series)) {
      throw new SpieldValidationError('getPortfolio({ series }) takes an array of series ids.');
    }
    if (!input.series) await this.loadSeries();
    const ids = input.series ?? this.listSeries().map((s) => s.id);
    const settled = await Promise.allSettled(ids.map((id) => this.series(id).getPosition({ owner })));
    const positions: SeriesPosition[] = [];
    const errors: Portfolio['errors'] = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        if (!r.value.isEmpty) positions.push(r.value);
      } else {
        errors.push({ seriesId: ids[i], message: r.reason instanceof Error ? r.reason.message : String(r.reason) });
      }
    });
    const sums: Partial<Record<SeriesAsset, bigint>> = {};
    for (const p of positions) sums[p.asset] = (sums[p.asset] ?? 0n) + p.estimatedValue.raw;
    const totals: Portfolio['totals'] = {};
    for (const [asset, raw] of Object.entries(sums) as [SeriesAsset, bigint][]) {
      totals[asset] = tokenAmount(raw, asset, 7);
    }
    return { owner, positions, totals, errors };
  }
}

const RETRY_FAILED_LOAD_MS = 30_000;

/** `canonical` of an entry as the hosted list would describe it (unknown fields dropped). */
function normalized(config: SeriesConfig): string {
  try {
    return canonical(validateSeriesConfig(config));
  } catch {
    return canonical(config);
  }
}

/** Key-order-independent JSON, to tell whether two series entries describe the same deployment. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => v !== undefined && k !== 'decimals')
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
