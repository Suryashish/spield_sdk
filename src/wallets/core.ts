/** Connecting, restoring and listing wallets. Re-exported from `@spield/sdk/wallets`. */
import { Keypair, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { STELLAR_NETWORK_PASSPHRASES, type SpieldNetwork } from '../config';
import { SpieldConfigurationError, SpieldSignerError } from '../errors';
import { errorText } from '../soroban';
import { walletFailureReason } from '../internal';
import type { SpieldSigner } from '../signer';
import { ADAPTERS, networkName, type WalletAdapter, type WalletId } from './adapters';


/** A supported wallet and whether this browser has it. */
export type WalletInfo = {
  id: WalletId;
  name: string;
  /** The extension is present (always true for Albedo, a web wallet). */
  installed: boolean;
  /** Where to get it. */
  installUrl: string;
  /** Signs in a popup at the wallet's website; nothing to install. */
  webBased: boolean;
};

export type WalletOptions = {
  /**
   * The network the wallet must be on: pass the client's network (`mainnet()` / `testnet()`), so the
   * wallet and the client can never disagree. Defaults to Testnet.
   */
  network?: Pick<SpieldNetwork, 'networkPassphrase'>;
  /** The same, as a passphrase. `network` wins when both are given. */
  networkPassphrase?: string;
  /** Remember the choice so `restoreWallet()` reconnects after a reload. Default `true`. */
  remember?: boolean;
};

/** A connected wallet. Pass it straight to `new SpieldClient({ signer: wallet })`. */
export interface ConnectedWallet extends SpieldSigner {
  readonly id: WalletId;
  readonly name: string;
  /**
   * The account address (G...) the wallet has selected. For Freighter it follows account switches
   * made inside the wallet (it is refreshed on every `getAddress()`, which every SDK read and write
   * calls, and pushed while `onChange` has subscribers); for the others it is the account chosen at
   * connect. An action already running stays on the account it started with.
   */
  readonly address: string;
  /**
   * Called once per change of account (or network) inside the wallet. Freighter reports it; other
   * wallets do not. `network` is '' when the change was noticed without it. Returns an unsubscribe.
   */
  onChange(handler: (change: { address: string; network: string }) => void): () => void;
  /** Forget the wallet so `restoreWallet()` stops reconnecting it. The wallet keeps its own grant. */
  disconnect(): void;
}

const STORAGE_KEY = 'spield.sdk.wallet';
const PROBE_TIMEOUT_MS = 1_500;

const adapterFor = (id: WalletId): WalletAdapter => {
  const adapter = ADAPTERS.find((a) => a.id === id);
  if (!adapter) {
    throw new SpieldConfigurationError(`Unknown wallet "${String(id)}". Supported: ${ADAPTERS.map((a) => a.id).join(', ')}.`);
  }
  return adapter;
};

const storage = (): Storage | undefined => {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage;
  } catch {
    return undefined; // blocked storage (private mode, sandboxed frame)
  }
};
/** @internal Used by the picker, which remembers a wallet only after a connect the user did not cancel. */
export const remember = (id: WalletId) => {
  try {
    storage()?.setItem(STORAGE_KEY, id);
  } catch {
    // Not persisting only means the user picks again after a reload.
  }
};
const forget = (id: WalletId) => {
  try {
    // Only forget this wallet: another one may have been connected (and remembered) since.
    if (storage()?.getItem(STORAGE_KEY) === id) storage()?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored, nothing to forget.
  }
};

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

/**
 * Every supported wallet and whether this browser has it, in display order. Each check is a quick
 * local probe of the extension (no network); one that does not answer within 1.5 s counts as not
 * installed.
 */
export async function listWallets(): Promise<WalletInfo[]> {
  return Promise.all(
    ADAPTERS.map(async (a) => ({
      id: a.id,
      name: a.name,
      installed: await withTimeout(Promise.resolve().then(() => a.isInstalled()), PROBE_TIMEOUT_MS, false),
      installUrl: a.installUrl,
      webBased: a.webBased,
    })),
  );
}

/** The passphrase the wallet must be on, from the options. */
const passphraseOf = (options: Omit<WalletOptions, 'remember'>) =>
  options.network?.networkPassphrase ?? options.networkPassphrase ?? STELLAR_NETWORK_PASSPHRASES.TESTNET;

/** Wallets name mainnet differently (Freighter `PUBLIC`, Rabet `MAINNET`, some `public`). */
const sameNetwork = (a: string, b: string) => {
  const norm = (n: string) => {
    const up = n.trim().toUpperCase();
    return up === 'MAINNET' || up === 'PUBNET' || up === STELLAR_NETWORK_PASSPHRASES.PUBLIC.toUpperCase()
      ? 'PUBLIC'
      : up === STELLAR_NETWORK_PASSPHRASES.TESTNET.toUpperCase() ? 'TESTNET' : up;
  };
  return norm(a) === norm(b);
};

/** Refuse a wallet that reports a different network, with an instruction the user can act on. */
async function assertNetwork(adapter: WalletAdapter, passphrase: string) {
  const expected = networkName(passphrase);
  const actual = await adapter.getNetwork().catch(() => null);
  if (actual && !sameNetwork(actual, expected)) {
    throw new SpieldSignerError(`${adapter.name} is set to ${actual}. Switch it to ${expected} and try again.`, undefined, 'wrong_network');
  }
}

/**
 * Check, before anything is submitted, that the wallet really signed this transaction for this
 * network with this account. Several wallets sign with whatever account is active, and some take no
 * network, so a mismatch would otherwise surface only as a failed submission (txBAD_AUTH).
 */
function assertSignedBy(adapter: WalletAdapter, signedTxXdr: string, address: string, networkPassphrase: string) {
  let ok = false;
  try {
    const tx = TransactionBuilder.fromXDR(signedTxXdr, networkPassphrase);
    const hash = tx.hash();
    const key = Keypair.fromPublicKey(address);
    ok = tx.signatures.some((sig) => key.verify(hash, sig.signature()));
  } catch {
    ok = false;
  }
  if (!ok) {
    throw new SpieldSignerError(
      `${adapter.name} returned a signature that is not valid for ${short(address)} on ${networkName(networkPassphrase)}. ` +
        `Check that ${adapter.name} is on ${networkName(networkPassphrase)} with account ${short(address)} selected, then try again.`,
      undefined,
      'wrong_account',
    );
  }
}
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

function wrap(adapter: WalletAdapter, address: string, passphrase: string): ConnectedWallet {
  let current = address;
  let lastNetwork = '';
  const handlers = new Set<(change: { address: string; network: string }) => void>();
  let stopWatching: (() => void) | undefined;
  let refreshing: Promise<void> | undefined;
  let generation = 0;
  /** Tell subscribers once per real change; a throwing handler never breaks an SDK call. */
  const notify = (network: string) => {
    for (const h of handlers) {
      try {
        h({ address: current, network });
      } catch {
        // the app's handler failed; the wallet state is still correct
      }
    }
  };
  /** Adopt what the wallet reports. `network` is '' when the report did not include it. */
  const adopt = (next: string, network: string) => {
    if (!next || !StrKey.isValidEd25519PublicKey(next)) return;
    const accountChanged = next !== current;
    const networkChanged = !!network && network !== lastNetwork;
    if (network) lastNetwork = network;
    if (!accountChanged && !networkChanged) return;
    if (accountChanged) {
      current = next;
      generation += 1; // only an account change makes an in-flight refresh stale
    }
    notify(lastNetwork);
  };
  return {
    id: adapter.id,
    name: adapter.name,
    /** The account the wallet has selected, kept current when the user switches accounts. */
    get address() {
      return current;
    },
    async getAddress() {
      // Ask wallets that answer silently which account is selected now, so a switch inside the
      // wallet is followed by every read and write. One request at a time; an answer that arrives
      // after a newer switch was adopted is ignored.
      if (adapter.tracksAccount) {
        refreshing ??= (async () => {
          const seen = generation;
          const next = await withTimeout(adapter.restore(), PROBE_TIMEOUT_MS, null);
          if (next && generation === seen) adopt(next, '');
        })().finally(() => {
          refreshing = undefined;
        });
        await refreshing;
      }
      return current;
    },
    async signTransaction(xdr, opts) {
      const networkPassphrase = opts.networkPassphrase || passphrase;
      await assertNetwork(adapter, networkPassphrase);
      let signedTxXdr: string;
      try {
        signedTxXdr = await adapter.sign(xdr, opts);
      } catch (err) {
        throw new SpieldSignerError(`${adapter.name} did not sign the transaction: ${errorText(err, 'it gave no reason')}`, err, walletFailureReason(err));
      }
      assertSignedBy(adapter, signedTxXdr, opts.address || current, networkPassphrase);
      return { signedTxXdr };
    },
    onChange(handler) {
      handlers.add(handler);
      // Freighter pushes changes; start its watcher only while someone is listening.
      if (adapter.watch && !stopWatching) {
        stopWatching = adapter.watch(({ address: next, network }) => adopt(next, network));
      }
      return () => {
        handlers.delete(handler);
        if (handlers.size === 0) {
          stopWatching?.();
          stopWatching = undefined;
        }
      };
    },
    disconnect: () => {
      handlers.clear();
      stopWatching?.();
      stopWatching = undefined;
      forget(adapter.id);
    },
  };
}

/**
 * Connect one wallet by id. Prompts the user in that wallet, checks it is on the right network,
 * and returns a signer. Throws `SpieldSignerError` with a readable reason when the wallet is
 * missing, the user declines, or the wallet is on another network.
 */
export async function connectWallet(id: WalletId, options: WalletOptions = {}): Promise<ConnectedWallet> {
  const adapter = adapterFor(id);
  if (typeof (globalThis as { window?: unknown }).window === 'undefined') {
    throw new SpieldConfigurationError('Browser wallets need a browser page. In Node, sign with KeypairSigner.', undefined, 'browser_required');
  }
  const passphrase = passphraseOf(options);
  if (!adapter.webBased && !(await withTimeout(adapter.isInstalled(), PROBE_TIMEOUT_MS, false))) {
    throw new SpieldSignerError(`${adapter.name} is not installed in this browser. Get it at ${adapter.installUrl}`, undefined, 'wallet_not_installed');
  }
  let address: string;
  try {
    address = await adapter.connect();
  } catch (err) {
    throw new SpieldSignerError(`${adapter.name} did not connect: ${errorText(err, 'it gave no reason')}`, err);
  }
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new SpieldSignerError(`${adapter.name} returned "${address}", which is not a Stellar account address.`, undefined, 'invalid_input');
  }
  await assertNetwork(adapter, passphrase);
  if (options.remember !== false) remember(adapter.id);
  return wrap(adapter, address, passphrase);
}

/**
 * Reconnect the wallet the user chose last time, without a prompt, or `null` when there is none
 * (nothing remembered, the wallet no longer grants access, or it is on another network). Call it
 * on page load. Albedo, LOBSTR and Rabet always ask again, so they never restore; xBull restores
 * only on its older builds.
 */
export async function restoreWallet(options: Omit<WalletOptions, 'remember'> = {}): Promise<ConnectedWallet | null> {
  let id: string | null | undefined;
  try {
    id = storage()?.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  const adapter = ADAPTERS.find((a) => a.id === id);
  if (!adapter) return null;
  const address = await withTimeout(adapter.restore(), PROBE_TIMEOUT_MS * 2, null);
  if (!address || !StrKey.isValidEd25519PublicKey(address)) return null;
  const passphrase = passphraseOf(options);
  try {
    await assertNetwork(adapter, passphrase);
  } catch {
    return null;
  }
  return wrap(adapter, address, passphrase);
}
