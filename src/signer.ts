import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { SpieldSignerError } from './errors';
import { walletFailureReason } from './internal';

export type SpieldSigner = {
  getAddress(): Promise<string>;
  signTransaction(
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ): Promise<{ signedTxXdr: string }>;
};

type FreighterApi = {
  getAddress?: () => Promise<{ address?: string } | string>;
  signTransaction?: (
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ) => Promise<{ signedTxXdr?: string; error?: unknown } | string>;
};

const describe = (e: unknown) =>
  typeof e === 'string' ? e : (e as { message?: string })?.message ?? JSON.stringify(e);

export class FreighterSigner implements SpieldSigner {
  constructor(private readonly api?: FreighterApi) {}

  private get freighter(): FreighterApi {
    const injected = this.api ?? (globalThis as { freighterApi?: FreighterApi }).freighterApi;
    if (!injected) throw new SpieldSignerError('Freighter API is not available.', undefined, 'wallet_not_installed');
    return injected;
  }

  async getAddress(): Promise<string> {
    const getAddress = this.freighter.getAddress;
    if (!getAddress) throw new SpieldSignerError('Freighter getAddress() is not available.');
    const result = await getAddress();
    const address = typeof result === 'string' ? result : result.address;
    if (!address) throw new SpieldSignerError('Freighter did not return an address.');
    return address;
  }

  async signTransaction(
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ): Promise<{ signedTxXdr: string }> {
    const signTransaction = this.freighter.signTransaction;
    if (!signTransaction) throw new SpieldSignerError('Freighter signTransaction() is not available.');
    const result = await signTransaction(xdr, opts);
    const signedTxXdr = typeof result === 'string' ? result : result.signedTxXdr;
    if (!signedTxXdr) {
      // Freighter reports a rejection as `{ error }` rather than throwing.
      const reason = typeof result === 'object' && result.error ? `: ${describe(result.error)}` : '.';
      const cause = typeof result === 'object' ? result.error : undefined;
      throw new SpieldSignerError(`Freighter did not sign the transaction${reason}`, cause, walletFailureReason(cause));
    }
    return { signedTxXdr };
  }
}

export class ManualSigner implements SpieldSigner {
  constructor(
    private readonly address: string,
    private readonly sign: SpieldSigner['signTransaction'],
  ) {}

  async getAddress(): Promise<string> {
    return this.address;
  }

  async signTransaction(
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ): Promise<{ signedTxXdr: string }> {
    return this.sign(xdr, opts);
  }
}

/**
 * Sign with a secret key, for scripts, bots and backends. Never use this in a browser with a key
 * that holds real funds; use a wallet signer there.
 */
export class KeypairSigner implements SpieldSigner {
  private readonly keypair: Keypair;

  constructor(secretOrKeypair: string | Keypair) {
    if (!secretOrKeypair) {
      throw new SpieldSignerError('KeypairSigner needs a Stellar secret key (S...). Is the environment variable set?', undefined, 'bad_config');
    }
    try {
      this.keypair = typeof secretOrKeypair === 'string' ? Keypair.fromSecret(secretOrKeypair) : secretOrKeypair;
    } catch (cause) {
      throw new SpieldSignerError('KeypairSigner needs a valid Stellar secret key (S...).', cause, 'bad_config');
    }
  }

  async getAddress(): Promise<string> {
    return this.keypair.publicKey();
  }

  async signTransaction(
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ): Promise<{ signedTxXdr: string }> {
    const tx = TransactionBuilder.fromXDR(xdr, opts.networkPassphrase);
    tx.sign(this.keypair);
    return { signedTxXdr: tx.toXDR() };
  }
}
