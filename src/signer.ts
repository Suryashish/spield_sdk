import { SpieldSignerError } from './errors';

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
  ) => Promise<{ signedTxXdr?: string } | string>;
};

export class FreighterSigner implements SpieldSigner {
  constructor(private readonly api?: FreighterApi) {}

  private get freighter(): FreighterApi {
    const injected = this.api ?? (globalThis as { freighterApi?: FreighterApi }).freighterApi;
    if (!injected) throw new SpieldSignerError('Freighter API is not available.');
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
    if (!signedTxXdr) throw new SpieldSignerError('Freighter did not return a signed transaction.');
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
