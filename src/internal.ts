import { StrKey } from '@stellar/stellar-sdk';
import { SpieldConfigurationError, SpieldSignerError, SpieldValidationError } from './errors';
import type { SpieldSigner } from './signer';

/** Readable text for anything thrown: an Error, a string, or a plain object (never "[object Object]"). */
export const errorText = (err: unknown, fallback = 'unknown error'): string => {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  if (err && typeof err === 'object') {
    for (const key of ['message', 'error', 'reason', 'description', 'detail']) {
      const value = (err as Record<string, unknown>)[key];
      if (typeof value === 'string' && value) return value;
      if (value && typeof value === 'object') {
        const nested = errorText(value, '');
        if (nested) return nested;
      }
    }
    try {
      const json = JSON.stringify(err);
      if (json && json !== '{}') return json.length > 300 ? `${json.slice(0, 300)}…` : json;
    } catch {
      // circular: fall through
    }
  }
  return fallback;
};

/**
 * A Stellar account (G...) or contract (C...) address, checked before any request starts. A secret
 * key passed by mistake is never echoed back into the message.
 */
export const assertAddress = (value: unknown, what = 'owner'): string => {
  if (typeof value === 'string' && (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))) return value;
  const shown = typeof value !== 'string'
    ? `a ${value === null ? 'null' : typeof value}`
    : /^S[A-Z2-7]{55}$/.test(value)
      ? 'a secret key (never pass a secret where an address belongs)'
      : `"${value.length > 12 ? `${value.slice(0, 12)}…` : value}"`;
  throw new SpieldValidationError(`The ${what} must be a Stellar address (G... or C...), not ${shown}.`);
};

/** The signer's address, with a broken or missing signer reported as a SpieldSignerError. */
export const signerAddress = async (signer?: SpieldSigner): Promise<string> => {
  if (!signer) throw new SpieldSignerError('A signer is required for this action. Pass one to SpieldClient or to the call.', undefined, 'no_signer');
  if (typeof signer.getAddress !== 'function' || typeof signer.signTransaction !== 'function') {
    throw new SpieldConfigurationError('A signer needs getAddress() and signTransaction(xdr, opts) methods.');
  }
  let address: unknown;
  try {
    address = await signer.getAddress();
  } catch (err) {
    throw new SpieldSignerError(`The wallet did not provide its address: ${errorText(err, 'it gave no reason')}`, err);
  }
  try {
    return assertAddress(address, 'signer address');
  } catch (err) {
    throw new SpieldSignerError((err as Error).message, err, 'invalid_input');
  }
};

/** `owner` if given (validated), else the signer's address. */
export const ownerOrSigner = async (owner: unknown, signer?: SpieldSigner): Promise<string> => {
  if (owner !== undefined && owner !== '') return assertAddress(owner);
  if (!signer) throw new SpieldSignerError('Pass an owner address or configure a signer.', undefined, 'no_signer');
  return signerAddress(signer);
};

/** Words wallets use when the user, not the wallet, said no. */
const DECLINED = /declin|reject|cancel|denied|refus|user (closed|aborted)/i;
/** `wallet_rejected` when the user declined, `wallet_error` when the wallet failed. */
export const walletFailureReason = (err: unknown): 'wallet_rejected' | 'wallet_error' =>
  DECLINED.test(errorText(err, '')) || (err as { code?: unknown })?.code === -4 ? 'wallet_rejected' : 'wallet_error';

/**
 * The signer, pinned to the account an action started with. Its checks (balances, trustlines,
 * quotes) were made for `owner`, so every later step must build for and sign as `owner` too; if the
 * user switches accounts in the wallet mid-action, the signature check fails with `wrong_account`
 * instead of a later step quietly running for the other account.
 */
export const pinSigner = (signer: SpieldSigner, owner: string): SpieldSigner => ({
  getAddress: async () => owner,
  signTransaction: (xdr, opts) => signer.signTransaction(xdr, { ...opts, address: owner }),
});
