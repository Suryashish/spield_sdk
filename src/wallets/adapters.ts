/**
 * One small adapter per browser wallet, all behind the same shape. Ported from the Spield dApp's
 * wallet layer: each talks to the wallet's own injected API instead of a large multi-wallet kit.
 *
 * Nothing here touches `window` or loads a wallet package at import time, so importing
 * `@spield/sdk/wallets` is safe during server-side rendering. Freighter, LOBSTR and Albedo load
 * their (small, official) packages on first use; xBull, Rabet and Hana are injected globals.
 */

import { errorText } from '../soroban';

export type WalletId = 'freighter' | 'xbull' | 'lobstr' | 'albedo' | 'rabet' | 'hana';

export type WalletAdapter = {
  id: WalletId;
  name: string;
  /** Where to send a user who does not have the wallet. */
  installUrl: string;
  /** A web wallet that signs in a popup and needs no extension (always "installed"). */
  webBased: boolean;
  isInstalled(): Promise<boolean>;
  /** Prompt the user and return the account address. Throws with a readable message. */
  connect(): Promise<string>;
  /** The already-authorized address without a prompt, or null. */
  restore(): Promise<string | null>;
  /**
   * True when `restore()` reliably returns the account the wallet has selected right now, without a
   * prompt, so a connected wallet can follow account switches. Freighter does.
   */
  tracksAccount?: boolean;
  /** The wallet's network name (`TESTNET`, `PUBLIC`) when it can report one. */
  getNetwork(): Promise<string | null>;
  /** Returns the signed XDR. Throws when the user rejects or the wallet fails. */
  sign(xdr: string, opts: { networkPassphrase: string; address: string }): Promise<string>;
  /** Account and network changes, where the wallet reports them. Returns an unsubscribe. */
  watch?(onChange: (change: { address: string; network: string }) => void): () => void;
};

const TESTNET = 'Test SDF Network ; September 2015';
const PUBLIC = 'Public Global Stellar Network ; September 2015';
export const networkName = (passphrase: string) =>
  passphrase === PUBLIC ? 'PUBLIC' : passphrase === TESTNET ? 'TESTNET' : passphrase;

const injected = <T>(path: string[]): T | undefined => {
  let value: unknown = globalThis;
  for (const key of path) value = (value as Record<string, unknown> | undefined)?.[key];
  return value as T | undefined;
};
/**
 * Extensions inject their page API asynchronously after load (Rabet notably late), so a probe
 * right at startup can miss one that is installed. Poll briefly before calling it absent.
 */
const appears = async (path: string[], ms = 500): Promise<boolean> => {
  const deadline = Date.now() + ms;
  for (;;) {
    if (injected(path)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
};
/** Load a wallet package once; a failed load (offline, blocked) is retried on the next call. */
const lazy = <T>(load: () => Promise<T>) => {
  let pending: Promise<T> | undefined;
  return () => (pending ??= load().catch((err) => {
    pending = undefined;
    throw err;
  }));
};
const message = (err: unknown, fallback: string) => errorText(err, fallback);
/**
 * A CommonJS package's API arrives at the top level in some bundlers and under `default` in
 * others. Take whichever carries `key` as a function (reading a missing export may throw).
 */
const interop = <T>(mod: unknown, key: string): T => {
  const has = (o: unknown) => {
    try {
      return typeof (o as Record<string, unknown> | undefined)?.[key] === 'function';
    } catch {
      return false;
    }
  };
  if (has(mod)) return mod as T;
  try {
    const fallback = (mod as { default?: unknown }).default;
    if (has(fallback)) return fallback as T;
  } catch {
    // no default export
  }
  throw new Error(`The wallet package did not load correctly (no ${key}()).`);
};

// ---------------------------------------------------------------- Freighter

type FreighterApi = {
  isConnected(): Promise<{ isConnected: boolean; error?: unknown }>;
  isAllowed(): Promise<{ isAllowed: boolean; error?: unknown }>;
  setAllowed(): Promise<unknown>;
  requestAccess(): Promise<{ address: string; error?: unknown }>;
  getAddress(): Promise<{ address: string; error?: unknown }>;
  getNetwork(): Promise<{ network: string; error?: unknown }>;
  signTransaction(xdr: string, opts: { networkPassphrase: string; address: string }): Promise<{ signedTxXdr: string; error?: unknown }>;
  WatchWalletChanges: new () => { watch(cb: (c: { address: string; network: string }) => void): void; stop(): void };
};
const freighter = lazy(() => import('@stellar/freighter-api').then((m) => interop<FreighterApi>(m, 'isConnected')));

const freighterAdapter: WalletAdapter = {
  id: 'freighter',
  name: 'Freighter',
  installUrl: 'https://www.freighter.app/',
  webBased: false,
  tracksAccount: true,
  async isInstalled() {
    try {
      const { isConnected, error } = await (await freighter()).isConnected();
      return !error && Boolean(isConnected);
    } catch {
      return false;
    }
  },
  async connect() {
    const api = await freighter();
    await api.setAllowed();
    const { address, error } = await api.requestAccess();
    if (error) throw new Error(message(error, 'The connection request was rejected.'));
    if (!address) throw new Error('No account is available in Freighter.');
    return address;
  },
  async restore() {
    try {
      const api = await freighter();
      const allowed = await api.isAllowed();
      if (allowed.error || !allowed.isAllowed) return null;
      const { address, error } = await api.getAddress();
      return error || !address ? null : address;
    } catch {
      return null;
    }
  },
  async getNetwork() {
    try {
      const { network, error } = await (await freighter()).getNetwork();
      return error || !network ? null : network;
    } catch {
      return null;
    }
  },
  async sign(xdr, opts) {
    const { signedTxXdr, error } = await (await freighter()).signTransaction(xdr, opts);
    if (error || !signedTxXdr) throw new Error(message(error, 'Freighter returned no signed transaction.'));
    return signedTxXdr;
  },
  watch(onChange) {
    let stopped = false;
    let watcher: { stop(): void } | undefined;
    freighter().then(
      (api) => {
        if (stopped) return;
        const w = new api.WatchWalletChanges();
        // Freighter reports empty fields when one of its own reads fails; that is not a change.
        w.watch(({ address, network }) => {
          if (address) onChange({ address, network });
        });
        watcher = w;
      },
      () => undefined, // Freighter's package failed to load: there is nothing to watch
    );
    return () => {
      stopped = true;
      watcher?.stop();
    };
  },
};

// ---------------------------------------------------------------- xBull

/**
 * xBull's current API follows SEP-43 (`getAddress`, `signTransaction`, `getNetwork`), which resolves
 * `{ error }` instead of throwing. Older builds only have the legacy `connect`/`getPublicKey`/`signXDR`,
 * where `network` is the network passphrase.
 */
type XBullError = { error?: { message?: string; code?: number } | string };
type XBull = {
  getAddress?(): Promise<{ address?: string } & XBullError>;
  signTransaction?(req: { xdr: string; opts?: { networkPassphrase?: string; address?: string } }): Promise<{ signedTxXdr?: string } & XBullError>;
  getNetwork?(): Promise<{ network?: string; networkPassphrase?: string } & XBullError>;
  connect?(perms: { canRequestPublicKey?: boolean; canRequestSign?: boolean }): Promise<unknown>;
  getPublicKey?(): Promise<string>;
  signXDR?(xdr: string, opts?: { publicKey?: string; network?: string }): Promise<string>;
};
const xbull = () => injected<XBull>(['xBullSDK']);
const failIf = (res: XBullError | undefined, fallback: string) => {
  if (res?.error) throw new Error(errorText(res.error, fallback));
};

const xbullAdapter: WalletAdapter = {
  id: 'xbull',
  name: 'xBull',
  installUrl: 'https://xbull.app/',
  webBased: false,
  isInstalled: () => appears(['xBullSDK']),
  async connect() {
    const x = xbull();
    if (!x) throw new Error('xBull was not found. Install the xBull extension to continue.');
    let key: string | undefined;
    if (x.getAddress) {
      const res = await x.getAddress();
      failIf(res, 'xBull did not share an account.');
      key = res.address;
    } else {
      await x.connect?.({ canRequestPublicKey: true, canRequestSign: true });
      key = await x.getPublicKey?.();
    }
    if (!key) throw new Error('No account is available in xBull.');
    return key;
  },
  // Only the legacy call answers without a prompt (it throws when access was never granted).
  async restore() {
    try {
      return (await xbull()?.getPublicKey?.()) || null;
    } catch {
      return null;
    }
  },
  async getNetwork() {
    try {
      const res = await xbull()?.getNetwork?.();
      if (!res || res.error) return null;
      return res.networkPassphrase ? networkName(res.networkPassphrase) : res.network || null;
    } catch {
      return null;
    }
  },
  async sign(xdr, opts) {
    const x = xbull();
    if (!x) throw new Error('xBull is not available.');
    if (x.signTransaction) {
      const res = await x.signTransaction({ xdr, opts: { networkPassphrase: opts.networkPassphrase, address: opts.address } });
      failIf(res, 'xBull did not sign.');
      if (!res.signedTxXdr) throw new Error('xBull returned no signed transaction.');
      return res.signedTxXdr;
    }
    const signed = await x.signXDR?.(xdr, { publicKey: opts.address, network: opts.networkPassphrase });
    if (!signed) throw new Error('xBull returned no signed transaction.');
    return signed;
  },
};

// ---------------------------------------------------------------- LOBSTR

type Lobstr = {
  isConnected(): Promise<boolean>;
  getPublicKey(): Promise<string>;
  signTransaction(xdr: string): Promise<string>;
};
const lobstr = lazy(() => import('@lobstrco/signer-extension-api').then((m) => interop<Lobstr>(m, 'getPublicKey')));

const lobstrAdapter: WalletAdapter = {
  id: 'lobstr',
  name: 'LOBSTR',
  installUrl: 'https://lobstr.co/',
  webBased: false,
  async isInstalled() {
    try {
      return Boolean(await (await lobstr()).isConnected());
    } catch {
      return false;
    }
  },
  async connect() {
    const api = await lobstr();
    if (!(await api.isConnected())) {
      throw new Error('The LOBSTR signer was not found. Install the LOBSTR Signer extension to continue.');
    }
    const key = await api.getPublicKey();
    if (!key) throw new Error('The connection request was rejected in LOBSTR.');
    return key;
  },
  // LOBSTR's getPublicKey can prompt, so there is no silent restore: the user connects again.
  restore: async () => null,
  // LOBSTR's API takes no network. The SDK verifies every signature against the expected network
  // and account after signing, so a signature made for another network is caught before submission.
  getNetwork: async () => null,
  async sign(xdr) {
    const signed = await (await lobstr()).signTransaction(xdr);
    if (!signed) throw new Error('LOBSTR returned no signed transaction.');
    return signed;
  },
};

// ---------------------------------------------------------------- Albedo

type Albedo = {
  publicKey(opts?: { token?: string }): Promise<{ pubkey: string }>;
  tx(opts: { xdr: string; pubkey?: string; network?: string }): Promise<{ signed_envelope_xdr: string }>;
};
const albedo = lazy(() => import('@albedo-link/intent').then((m) => interop<Albedo>(m, 'publicKey')));

const albedoAdapter: WalletAdapter = {
  id: 'albedo',
  name: 'Albedo',
  installUrl: 'https://albedo.link/',
  webBased: true,
  // A web wallet: it opens a popup at albedo.link, so there is nothing to install.
  isInstalled: async () => true,
  async connect() {
    const { pubkey } = await (await albedo()).publicKey();
    if (!pubkey) throw new Error('Albedo did not return an account.');
    return pubkey;
  },
  // Albedo keeps no grant between page loads; the user connects again through the popup.
  restore: async () => null,
  getNetwork: async () => null,
  async sign(xdr, opts) {
    const { signed_envelope_xdr: signed } = await (await albedo()).tx({
      xdr,
      pubkey: opts.address,
      // Albedo takes 'public' / 'testnet', or a full passphrase for any other network.
      network: networkName(opts.networkPassphrase) === opts.networkPassphrase
        ? opts.networkPassphrase
        : networkName(opts.networkPassphrase).toLowerCase(),
    });
    if (!signed) throw new Error('Albedo returned no signed transaction.');
    return signed;
  },
};

// ---------------------------------------------------------------- Rabet

type RabetResult = { publicKey?: string; signedXDR?: string; xdr?: string };
type Rabet = {
  connect(): Promise<RabetResult>;
  sign(xdr: string, network: 'mainnet' | 'testnet'): Promise<RabetResult>;
  /** Newer builds only: `{ network: 'MAINNET' | 'TESTNET', passphrase }`. */
  getNetwork?(): Promise<{ network?: string; passphrase?: string }>;
};
const rabet = () => injected<Rabet>(['rabet']);

const RABET_ERRORS: Record<string, string> = {
  'user-rejected': 'The request was rejected in Rabet.',
  'invalid-xdr': 'Rabet could not read or approve this transaction (Rabet also reports this when its window is closed).',
  'not-connected': 'This site is not connected in Rabet.',
  'no-user-logged': 'Rabet is locked. Unlock it and try again.',
};

const rabetAdapter: WalletAdapter = {
  id: 'rabet',
  name: 'Rabet',
  installUrl: 'https://rabet.io/',
  webBased: false,
  isInstalled: () => appears(['rabet']),
  async connect() {
    const r = rabet();
    if (!r) throw new Error('Rabet was not found. Install the Rabet extension to continue.');
    const { publicKey } = await r.connect();
    if (!publicKey) throw new Error('The connection request was rejected in Rabet.');
    return publicKey;
  },
  // Rabet always prompts on connect, so there is no silent restore.
  restore: async () => null,
  async getNetwork() {
    // Older Rabet builds have no getNetwork(); never let the check hang or throw.
    const r = rabet();
    if (typeof r?.getNetwork !== 'function') return null;
    try {
      const res = await Promise.race([r.getNetwork(), new Promise<null>((ok) => setTimeout(() => ok(null), 1_000))]);
      if (!res) return null;
      if (res.passphrase) return networkName(res.passphrase);
      return res.network === 'MAINNET' ? 'PUBLIC' : res.network || null;
    } catch {
      return null;
    }
  },
  async sign(xdr, opts) {
    const r = rabet();
    if (!r) throw new Error('Rabet is not available.');
    let res: RabetResult;
    try {
      res = await r.sign(xdr, opts.networkPassphrase === PUBLIC ? 'mainnet' : 'testnet');
    } catch (err) {
      const code = (err as { error?: unknown })?.error;
      throw new Error(typeof code === 'string' && RABET_ERRORS[code] ? RABET_ERRORS[code] : errorText(err, 'Rabet did not sign.'));
    }
    const signed = res.signedXDR || res.xdr;
    if (!signed) throw new Error('Rabet returned no signed transaction.');
    return signed;
  },
};

// ---------------------------------------------------------------- Hana

type Hana = {
  getPublicKey(): Promise<string | { publicKey: string }>;
  signTransaction(req: { xdr: string; networkPassphrase?: string; accountToSign?: string }): Promise<
    string | { signedXDR?: string; signedTxXdr?: string }
  >;
};
const hana = () => injected<Hana>(['hanaWallet', 'stellar']);
const keyOf = (v: string | { publicKey: string }) => (typeof v === 'string' ? v : v?.publicKey);

const hanaAdapter: WalletAdapter = {
  id: 'hana',
  name: 'Hana',
  installUrl: 'https://www.hanawallet.io/',
  webBased: false,
  isInstalled: () => appears(['hanaWallet', 'stellar']),
  async connect() {
    const h = hana();
    if (!h) throw new Error('Hana was not found. Install the Hana extension to continue.');
    const key = keyOf(await h.getPublicKey());
    if (!key) throw new Error('No account is available in Hana.');
    return key;
  },
  async restore() {
    try {
      const h = hana();
      return h ? keyOf(await h.getPublicKey()) || null : null;
    } catch {
      return null;
    }
  },
  getNetwork: async () => null,
  async sign(xdr, opts) {
    const h = hana();
    if (!h) throw new Error('Hana is not available.');
    const res = await h.signTransaction({ xdr, networkPassphrase: opts.networkPassphrase, accountToSign: opts.address });
    const signed = typeof res === 'string' ? res : res.signedTxXdr || res.signedXDR;
    if (!signed) throw new Error('Hana returned no signed transaction.');
    return signed;
  },
};

/** Every supported wallet, in picker order. */
export const ADAPTERS: readonly WalletAdapter[] = [
  freighterAdapter,
  xbullAdapter,
  lobstrAdapter,
  albedoAdapter,
  rabetAdapter,
  hanaAdapter,
];
