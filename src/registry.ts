import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { builtInNetworkKey, type BlendSeriesConfig, type SeriesConfig, type UstrySeriesConfig } from './config';

/**
 * The hosted series list. Spield publishes every series here as it deploys, so a client picks up a
 * series launched after its SDK version was released, without an SDK upgrade.
 */
export const TESTNET_REGISTRY_URL = 'https://www.spield.live/sdk/testnet-series.json';

/**
 * The keys that may sign the hosted list: the one in use, then a backup kept offline so losing the
 * first does not need an SDK release. They are pinned in the SDK, so whoever controls the web host
 * still cannot add a series: only a list signed by one of these keys is accepted.
 */
export const TESTNET_REGISTRY_KEYS: readonly string[] = [
  'GBLAXCJQSIMAX7ZNHSMYYAZQQXBEY2RX3FZTDBWH2KWRLXHP4JVFY6EZ',
  'GAW52VU4TT7UMYBNM73LYBU6HSKHBAYRTKPNI75QFRGBEVANRDLC4K76',
];

/** The hosted mainnet series list. Same format as Testnet's, signed by separate keys. */
export const MAINNET_REGISTRY_URL = 'https://www.spield.live/sdk/mainnet-series.json';

/**
 * The keys that may sign the mainnet list (in use, then offline backup). Deliberately not the
 * Testnet keys: a Testnet signing key is used often and could leak, and must never be able to add a
 * mainnet series.
 */
export const MAINNET_REGISTRY_KEYS: readonly string[] = [
  'GCH7N5NMZBYLFO7WPDM5Z2FO2Y2BTF3JM3C2FN236YSNI67NRNR3WH3N',
  'GB6TRSD55PLMCXQGMYGGX5FEE6XDIBRQBY6FZAJFN3ZIAKQZOT7K776F',
];

/**
 * The default hosted list (URL and pinned keys) for a network passphrase, or `undefined` for a
 * network Spield publishes no list for.
 */
export const defaultRegistryFor = (networkPassphrase: string): { url: string; publicKeys: readonly string[] } | undefined => {
  const key = builtInNetworkKey(networkPassphrase);
  if (key === 'testnet') return { url: TESTNET_REGISTRY_URL, publicKeys: TESTNET_REGISTRY_KEYS };
  if (key === 'mainnet') return { url: MAINNET_REGISTRY_URL, publicKeys: MAINNET_REGISTRY_KEYS };
  return undefined;
};

export const REGISTRY_FORMAT = 'spield-series-registry';
const REGISTRY_VERSION = 1;
const DEFAULT_TIMEOUT_MS = 5_000;
/** The list is a few KB; refuse anything absurdly large rather than parse it. */
const MAX_BYTES = 1_000_000;

/** Where to load the hosted series list from. Pass `registry: false` to the client to turn it off. */
export type SeriesRegistryOptions = {
  /**
   * Defaults to the network's list: `TESTNET_REGISTRY_URL` or `MAINNET_REGISTRY_URL`. Required on
   * any other network. Must be https (http is allowed only for localhost).
   */
  url?: string;
  /**
   * The Stellar public key(s) (G...) allowed to sign the list. Defaults to the network's pinned keys
   * (`TESTNET_REGISTRY_KEYS` or `MAINNET_REGISTRY_KEYS`), so a custom `url` without keys must serve a
   * list Spield signed (a mirror). Required on a network Spield publishes no list for.
   */
  publicKey?: string | readonly string[];
  /** Give up after this long and keep the built-in list. Default 5000 ms. */
  timeoutMs?: number;
  /** A `fetch` implementation, for runtimes without a global one. */
  fetch?: typeof fetch;
};

/** What `client.loadSeries()` found. */
export type SeriesRegistryStatus = {
  /**
   * `loaded`: the hosted list was fetched and its signature verified. `failed`: it could not be (see
   * `error`) and the built-in list is in use. `disabled`: the client was created with `registry: false`,
   * its own `series` list, or a custom network.
   */
  state: 'loaded' | 'failed' | 'disabled';
  /** Every series the hosted list has added to this client, beyond the ones it was created with. */
  added: string[];
  /** Entries that were not used, and why (an unknown kind from a newer SDK, a bad field, an id clash). */
  skipped: { id: string; reason: string }[];
  error?: string;
};

/** The file Spield hosts: a JSON payload plus an ed25519 signature over its exact bytes. */
export type SignedSeriesRegistry = {
  format: typeof REGISTRY_FORMAT;
  version: number;
  /** A JSON string of `SeriesRegistryPayload`. Signed as-is, so no canonical JSON is needed. */
  payload: string;
  /** Base64 ed25519 signature of the UTF-8 bytes of `payload`. */
  signature: string;
};

export type SeriesRegistryPayload = {
  networkPassphrase: string;
  /** Unix seconds when the list was signed. */
  issuedAt: number;
  series: unknown[];
};

const fail = (reason: string): never => {
  throw new Error(reason);
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const BLEND_CONTRACTS = ['sr', 'strategy', 'yieldEngine', 'market', 'vault', 'router', 'pt', 'usdc'] as const;
const USTRY_CONTRACTS = ['series', 'oracle', 'receipt', 'pt', 'yt', 'asset'] as const;

function contractIds(raw: unknown, required: readonly string[], optional: readonly string[] = []) {
  if (!isRecord(raw)) return fail('contracts must be an object');
  const out: Record<string, string> = {};
  for (const key of [...required, ...optional]) {
    const value = raw[key];
    if ((value === undefined || value === null) && optional.includes(key)) continue;
    if (typeof value !== 'string' || !StrKey.isValidContract(value)) fail(`contracts.${key} is not a contract id (C...)`);
    out[key] = value as string;
  }
  return out;
}

function classicAsset(raw: unknown, field: string) {
  if (!isRecord(raw)) return fail(`${field} must be an object`);
  const { code, issuer } = raw;
  if (typeof code !== 'string' || !/^[A-Za-z0-9]{1,12}$/.test(code)) fail(`${field}.code is not an asset code`);
  if (typeof issuer !== 'string' || !StrKey.isValidEd25519PublicKey(issuer)) fail(`${field}.issuer is not an account (G...)`);
  return { code: code as string, issuer: issuer as string };
}

/**
 * Checks one entry of a series list and returns a clean `SeriesConfig` (unknown fields dropped).
 * Throws an `Error` whose message says what is wrong.
 */
export function validateSeriesConfig(raw: unknown): SeriesConfig {
  if (!isRecord(raw)) return fail('entry is not an object');
  const { id, name, source, expiry, decimals } = raw;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) fail('id must be lowercase letters, digits and dashes');
  if (typeof name !== 'string' || name.length === 0 || name.length > 80) fail('name must be 1 to 80 characters');
  if (!Number.isSafeInteger(expiry) || (expiry as number) < 1_600_000_000 || (expiry as number) > 4_000_000_000) {
    fail('expiry must be a unix timestamp in seconds');
  }
  if (decimals !== undefined && (!Number.isInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 18)) {
    fail('decimals must be a whole number from 0 to 18');
  }
  const base = { id: id as string, name: name as string, expiry: expiry as number, ...(decimals !== undefined ? { decimals: decimals as number } : {}) };
  if (source === 'blend') {
    return {
      ...base,
      source,
      contracts: contractIds(raw.contracts, BLEND_CONTRACTS) as BlendSeriesConfig['contracts'],
      ptAsset: classicAsset(raw.ptAsset, 'ptAsset'),
    };
  }
  if (source === 'ustry') {
    return {
      ...base,
      source,
      contracts: contractIds(raw.contracts, USTRY_CONTRACTS, ['market']) as UstrySeriesConfig['contracts'],
      assetTrustline: classicAsset(raw.assetTrustline, 'assetTrustline'),
    };
  }
  return fail(`source "${String(source)}" is not supported by this SDK version`);
}

const base64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/**
 * Verifies a signed registry document and returns its payload. Throws when the format, signature or
 * network is wrong; individual bad entries are not checked here (see `validateSeriesConfig`).
 */
export function verifySeriesRegistry(
  doc: unknown,
  publicKeys: string | readonly string[],
  networkPassphrase: string,
): SeriesRegistryPayload {
  if (!isRecord(doc) || doc.format !== REGISTRY_FORMAT) fail('not a Spield series registry');
  const d = doc as Record<string, unknown>;
  if (d.version !== REGISTRY_VERSION) fail(`registry version ${String(d.version)} is not supported by this SDK version`);
  if (typeof d.payload !== 'string' || typeof d.signature !== 'string') fail('registry is missing its payload or signature');
  let signature: Uint8Array;
  try {
    signature = base64ToBytes(d.signature as string);
  } catch {
    return fail('registry signature is not base64');
  }
  const data = new TextEncoder().encode(d.payload as string);
  // stellar-base verifies with noble ed25519, which takes plain Uint8Arrays (no Node Buffer needed).
  const keys = typeof publicKeys === 'string' ? [publicKeys] : publicKeys;
  const signedByPinnedKey = signature.length === 64 && keys.some((key) => {
    const verifier = Keypair.fromPublicKey(key) as unknown as { verify(data: Uint8Array, sig: Uint8Array): boolean };
    return verifier.verify(data, signature);
  });
  if (!signedByPinnedKey) fail('registry signature does not match a pinned key');
  let payload: unknown;
  try {
    payload = JSON.parse(d.payload as string);
  } catch {
    return fail('registry payload is not JSON');
  }
  if (!isRecord(payload) || !Array.isArray(payload.series)) fail('registry payload has no series list');
  const p = payload as SeriesRegistryPayload;
  if (p.networkPassphrase !== networkPassphrase) fail('registry is for a different network');
  if (!Number.isSafeInteger(p.issuedAt) || p.issuedAt <= 0) fail('registry issuedAt is not a unix timestamp');
  return p;
}

function checkUrl(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fail(`registry url "${url}" is not a URL`);
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) fail('registry url must use https');
  return parsed.toString();
}

/** Downloads and verifies the hosted list. Throws on any failure; the client catches and falls back. */
export async function fetchSeriesRegistry(options: SeriesRegistryOptions, networkPassphrase: string): Promise<SeriesRegistryPayload> {
  const defaults = defaultRegistryFor(networkPassphrase);
  if (!defaults && (!options.url || !options.publicKey)) {
    fail('Spield publishes no series list for this network; pass registry.url and registry.publicKey');
  }
  // A custom url without keys is a mirror of Spield's list, still checked against Spield's keys.
  const url = checkUrl(options.url ?? defaults!.url);
  const raw = options.publicKey ?? defaults!.publicKeys;
  const keys = typeof raw === 'string' ? [raw] : raw;
  if (keys.length === 0 || !keys.every((k) => StrKey.isValidEd25519PublicKey(k))) {
    fail('registry publicKey must be Stellar account keys (G...)');
  }
  const doFetch = options.fetch ?? globalThis.fetch;
  if (typeof doFetch !== 'function') fail('no fetch() in this runtime; pass registry.fetch');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The race is the real deadline: it holds even if a custom fetch ignores the abort signal.
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('registry request timed out'));
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    // Never keep a Node process alive just to wait for the list.
    (timer as { unref?: () => void }).unref?.();
  });
  const download = (async () => {
    const response = await doFetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!response.ok) fail(`registry request failed with HTTP ${response.status}`);
    if (Number(response.headers?.get?.('content-length') ?? 0) > MAX_BYTES) fail('registry response is too large');
    const text = await response.text();
    if (text.length > MAX_BYTES) fail('registry response is too large');
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      return fail('registry response is not JSON');
    }
    return verifySeriesRegistry(doc, keys, networkPassphrase);
  })();
  download.catch(() => undefined); // settled by the race; never an unhandled rejection
  try {
    return await Promise.race([download, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
