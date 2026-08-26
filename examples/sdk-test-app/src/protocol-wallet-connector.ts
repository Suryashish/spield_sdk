/**
 * The same lightweight Stellar wallet connector used by the Spield Protocol UI.
 * Kept local to this standalone demo so it can be installed and run independently.
 */
import {
  getAddress,
  getNetwork,
  isAllowed,
  isConnected,
  requestAccess,
  setAllowed,
  signTransaction as freighterSign,
  WatchWalletChanges,
} from '@stellar/freighter-api';
import { Networks } from '@stellar/stellar-sdk';
import type { SpieldSigner } from '@spield/sdk';

export type WalletId = 'freighter' | 'xbull' | 'rabet' | 'hana' | 'lobstr' | 'albedo';
type SignResult = { signedTxXdr: string; error?: { message: string } | null };
type WalletAdapter = {
  id: WalletId;
  name: string;
  installUrl: string;
  webBased?: boolean;
  isInstalled: () => Promise<boolean>;
  connect: () => Promise<string>;
  restore: () => Promise<string | null>;
  getNetwork: () => Promise<string | null>;
  signTransaction: (xdr: string, opts: { networkPassphrase: string; address: string }) => Promise<SignResult>;
  watch?: (onChange: (change: { address: string; network: string }) => void) => () => void;
};

const networkName = (passphrase: string) => passphrase === Networks.PUBLIC ? 'PUBLIC' : 'TESTNET';
const storageKey = 'spield.wallet';

type XBull = {
  connect: (permissions: { canRequestPublicKey?: boolean; canRequestSign?: boolean }) => Promise<unknown>;
  getPublicKey: () => Promise<string>;
  signXDR: (xdr: string, options?: { publicKey?: string; network?: string; networkPassphrase?: string }) => Promise<string>;
};
const xbull = () => (window as unknown as { xBullSDK?: XBull }).xBullSDK;

type RabetResult = { publicKey?: string; signedXDR?: string; xdr?: string };
type Rabet = { connect: () => Promise<RabetResult>; sign: (xdr: string, network: 'mainnet' | 'testnet') => Promise<RabetResult> };
const rabet = () => (window as unknown as { rabet?: Rabet }).rabet;

type Hana = {
  getPublicKey: () => Promise<string | { publicKey: string }>;
  signTransaction: (request: { xdr: string; networkPassphrase?: string; accountToSign?: string }) => Promise<string | { signedXDR?: string; signedTxXdr?: string }>;
};
const hana = () => (window as unknown as { hanaWallet?: { stellar?: Hana } }).hanaWallet?.stellar;

type LobstrApi = { isConnected: () => Promise<boolean>; getPublicKey: () => Promise<string>; signTransaction: (xdr: string) => Promise<string> };
let lobstrApi: Promise<LobstrApi> | undefined;
const loadLobstr = () => lobstrApi ??= import('@lobstrco/signer-extension-api').then((api) => ({
  isConnected: api.isConnected,
  getPublicKey: api.getPublicKey,
  signTransaction: api.signTransaction,
}));

type Albedo = {
  publicKey: (options?: { token?: string }) => Promise<{ pubkey: string }>;
  tx: (options: { xdr: string; pubkey?: string; network?: string }) => Promise<{ signed_envelope_xdr: string }>;
};
let albedoLoader: Promise<Albedo> | undefined;
const loadAlbedo = () => albedoLoader ??= new Promise<Albedo>((resolve, reject) => {
  const existing = (window as unknown as { albedo?: Albedo }).albedo;
  if (existing) return resolve(existing);
  const script = document.createElement('script');
  script.src = 'https://albedo.link/albedo-intent-buttons.js';
  script.async = true;
  script.onload = () => {
    const api = (window as unknown as { albedo?: Albedo }).albedo;
    if (api) resolve(api);
    else reject(new Error('Albedo loaded but its API was not found.'));
  };
  script.onerror = () => {
    albedoLoader = undefined;
    reject(new Error('Could not load Albedo. Check your connection and try again.'));
  };
  document.head.append(script);
});

export const protocolWallets: WalletAdapter[] = [
  {
    id: 'freighter', name: 'Freighter', installUrl: 'https://www.freighter.app/',
    isInstalled: async () => { try { const result = await isConnected(); return !result.error && Boolean(result.isConnected); } catch { return false; } },
    connect: async () => { await setAllowed(); const result = await requestAccess(); if (result.error) throw new Error(result.error.message || 'Connection request was rejected.'); if (!result.address) throw new Error('No account is available in Freighter.'); return result.address; },
    restore: async () => { try { const allowed = await isAllowed(); if (allowed.error || !allowed.isAllowed) return null; const result = await getAddress(); return result.error || !result.address ? null : result.address; } catch { return null; } },
    getNetwork: async () => { try { const result = await getNetwork(); return result.error || !result.network ? null : result.network; } catch { return null; } },
    signTransaction: async (xdr, options) => freighterSign(xdr, options),
    watch: (onChange) => { const watcher = new WatchWalletChanges(); watcher.watch(({ address, network }) => onChange({ address, network })); return () => watcher.stop(); },
  },
  {
    id: 'xbull', name: 'xBull', installUrl: 'https://xbull.app/',
    isInstalled: async () => Boolean(xbull()),
    connect: async () => { const api = xbull(); if (!api) throw new Error('xBull wallet not found. Install the xBull extension to continue.'); await api.connect({ canRequestPublicKey: true, canRequestSign: true }); const address = await api.getPublicKey(); if (!address) throw new Error('No account is available in xBull.'); return address; },
    restore: async () => { try { return await xbull()?.getPublicKey() || null; } catch { return null; } }, getNetwork: async () => null,
    signTransaction: async (xdr, options) => { const api = xbull(); if (!api) return { signedTxXdr: '', error: { message: 'xBull is not available.' } }; try { return { signedTxXdr: await api.signXDR(xdr, { publicKey: options.address, network: networkName(options.networkPassphrase), networkPassphrase: options.networkPassphrase }) }; } catch (error) { return { signedTxXdr: '', error: { message: error instanceof Error ? error.message : 'Transaction was rejected in xBull.' } }; } },
  },
  {
    id: 'rabet', name: 'Rabet', installUrl: 'https://rabet.io/',
    isInstalled: async () => Boolean(rabet()),
    connect: async () => { const api = rabet(); if (!api) throw new Error('Rabet wallet not found. Install the Rabet extension to continue.'); const { publicKey } = await api.connect(); if (!publicKey) throw new Error('Connection request was rejected in Rabet.'); return publicKey; },
    restore: async () => null, getNetwork: async () => null,
    signTransaction: async (xdr, options) => { const api = rabet(); if (!api) return { signedTxXdr: '', error: { message: 'Rabet is not available.' } }; try { const result = await api.sign(xdr, options.networkPassphrase === Networks.PUBLIC ? 'mainnet' : 'testnet'); const signedTxXdr = result.signedXDR || result.xdr || ''; return signedTxXdr ? { signedTxXdr } : { signedTxXdr: '', error: { message: 'Rabet returned no signed transaction.' } }; } catch (error) { return { signedTxXdr: '', error: { message: error instanceof Error ? error.message : 'Transaction was rejected in Rabet.' } }; } },
  },
  {
    id: 'hana', name: 'Hana', installUrl: 'https://www.hanawallet.io/',
    isInstalled: async () => Boolean(hana()),
    connect: async () => { const api = hana(); if (!api) throw new Error('Hana wallet not found. Install the Hana extension to continue.'); const result = await api.getPublicKey(); const address = typeof result === 'string' ? result : result.publicKey; if (!address) throw new Error('No account is available in Hana.'); return address; },
    restore: async () => { try { const result = await hana()?.getPublicKey(); return !result ? null : typeof result === 'string' ? result : result.publicKey || null; } catch { return null; } }, getNetwork: async () => null,
    signTransaction: async (xdr, options) => { const api = hana(); if (!api) return { signedTxXdr: '', error: { message: 'Hana is not available.' } }; try { const result = await api.signTransaction({ xdr, networkPassphrase: options.networkPassphrase, accountToSign: options.address }); const signedTxXdr = typeof result === 'string' ? result : result.signedTxXdr || result.signedXDR || ''; return signedTxXdr ? { signedTxXdr } : { signedTxXdr: '', error: { message: 'Hana returned no signed transaction.' } }; } catch (error) { return { signedTxXdr: '', error: { message: error instanceof Error ? error.message : 'Transaction was rejected in Hana.' } }; } },
  },
  {
    id: 'lobstr', name: 'LOBSTR', installUrl: 'https://lobstr.co/',
    isInstalled: async () => { try { return await (await loadLobstr()).isConnected(); } catch { return false; } },
    connect: async () => { const api = await loadLobstr(); if (!await api.isConnected()) throw new Error('LOBSTR signer not found. Install the LOBSTR Signer extension and try again.'); const address = await api.getPublicKey(); if (!address) throw new Error('Connection request was rejected in LOBSTR.'); return address; },
    restore: async () => { try { const api = await loadLobstr(); return await api.isConnected() ? await api.getPublicKey() : null; } catch { return null; } }, getNetwork: async () => null,
    signTransaction: async (xdr) => { try { const signedTxXdr = await (await loadLobstr()).signTransaction(xdr); return signedTxXdr ? { signedTxXdr } : { signedTxXdr: '', error: { message: 'LOBSTR returned no signed transaction.' } }; } catch (error) { return { signedTxXdr: '', error: { message: error instanceof Error ? error.message : 'Transaction was rejected in LOBSTR.' } }; } },
  },
  {
    id: 'albedo', name: 'Albedo', installUrl: 'https://albedo.link/', webBased: true,
    isInstalled: async () => true,
    connect: async () => { const { pubkey } = await (await loadAlbedo()).publicKey(); if (!pubkey) throw new Error('Albedo did not return an account.'); return pubkey; },
    restore: async () => null, getNetwork: async () => null,
    signTransaction: async (xdr, options) => { try { const { signed_envelope_xdr } = await (await loadAlbedo()).tx({ xdr, pubkey: options.address, network: networkName(options.networkPassphrase).toLowerCase() }); return signed_envelope_xdr ? { signedTxXdr: signed_envelope_xdr } : { signedTxXdr: '', error: { message: 'Albedo returned no signed transaction.' } }; } catch (error) { return { signedTxXdr: '', error: { message: error instanceof Error ? error.message : 'Transaction was rejected in Albedo.' } }; } },
  },
];

const adapterById = new Map(protocolWallets.map((wallet) => [wallet.id, wallet]));
let activeWallet: WalletAdapter | undefined;

export const connectProtocolWallet = async (id: WalletId) => {
  const adapter = adapterById.get(id);
  if (!adapter) throw new Error('Unsupported wallet.');
  const address = await adapter.connect();
  activeWallet = adapter;
  localStorage.setItem(storageKey, id);
  return { address, wallet: adapter };
};

export const disconnectProtocolWallet = () => {
  activeWallet = undefined;
  localStorage.removeItem(storageKey);
};

export const protocolWalletSigner = (address: string): SpieldSigner => ({
  getAddress: async () => address,
  signTransaction: async (xdr, options) => {
    if (!activeWallet) throw new Error('No wallet is connected.');
    const result = await activeWallet.signTransaction(xdr, options);
    if (result.error || !result.signedTxXdr) throw new Error(result.error?.message || 'Wallet did not return a signed transaction.');
    return { signedTxXdr: result.signedTxXdr };
  },
});

export const restoreProtocolWallet = async () => {
  const id = localStorage.getItem(storageKey) as WalletId | null;
  const adapter = id ? adapterById.get(id) : undefined;
  if (!adapter) return null;
  const address = await adapter.restore();
  if (!address) return null;
  activeWallet = adapter;
  return { address, wallet: adapter };
};
