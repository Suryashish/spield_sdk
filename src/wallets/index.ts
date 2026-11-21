/**
 * `@spield/sdk/wallets`: let users connect the Stellar wallet they already have.
 *
 * ```ts
 * import { pickWallet, restoreWallet } from '@spield/sdk/wallets';
 *
 * const wallet = (await restoreWallet()) ?? (await pickWallet()); // a ready-made picker dialog
 * if (wallet) spield = new SpieldClient({ signer: wallet });
 * ```
 *
 * Supports Freighter, xBull, LOBSTR, Albedo, Rabet and Hana. Browser only; importing it during
 * server-side rendering is safe, but connecting needs a page.
 */
export type { WalletId } from './adapters';
export { connectWallet, listWallets, restoreWallet } from './core';
export type { ConnectedWallet, WalletInfo, WalletOptions } from './core';
export { pickWallet } from './picker';
export type { PickWalletOptions } from './picker';
