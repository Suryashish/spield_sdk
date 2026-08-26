import { Asset, BASE_FEE, Horizon, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import type { SpieldNetworkConfig } from './config';
import { explorerTx } from './config';
import { SpieldSignerError } from './errors';
import type { SpieldSigner } from './signer';
import type { TransactionResult } from './types';

export type TrustlineStatus = {
  pt: boolean;
  yt: boolean;
  ready: boolean;
};

export type PtTrustlineStatus = { pt: boolean; ready: boolean };

export class HorizonClient {
  readonly horizon: Horizon.Server;

  constructor(private readonly network: SpieldNetworkConfig) {
    this.horizon = new Horizon.Server(network.horizonUrl);
  }

  async getTrustlines(address: string): Promise<TrustlineStatus> {
    try {
      const account = await this.horizon.loadAccount(address);
      const has = (code: string, issuer: string) =>
        account.balances.some(
          (balance) =>
            'asset_code' in balance &&
            balance.asset_code === code &&
            'asset_issuer' in balance &&
            balance.asset_issuer === issuer,
        );
      const pt = has(this.network.assets.pt.code, this.network.assets.pt.issuer);
      const yt = has(this.network.assets.yt.code, this.network.assets.yt.issuer);
      return { pt, yt, ready: pt && yt };
    } catch {
      return { pt: false, yt: false, ready: false };
    }
  }

  async setupTrustlines(address: string, signer?: SpieldSigner): Promise<TransactionResult | null> {
    if (!signer) throw new SpieldSignerError('A signer is required to setup trustlines.');
    const status = await this.getTrustlines(address);
    if (status.ready) return null;

    const account = await this.horizon.loadAccount(address);
    const builder = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.network.networkPassphrase,
    });
    if (!status.pt) {
      builder.addOperation(
        Operation.changeTrust({
          asset: new Asset(this.network.assets.pt.code, this.network.assets.pt.issuer),
        }),
      );
    }
    if (!status.yt) {
      builder.addOperation(
        Operation.changeTrust({
          asset: new Asset(this.network.assets.yt.code, this.network.assets.yt.issuer),
        }),
      );
    }

    const tx = builder.setTimeout(120).build();
    const { signedTxXdr } = await signer.signTransaction(tx.toXDR(), {
      networkPassphrase: this.network.networkPassphrase,
      address,
    });
    const signed = TransactionBuilder.fromXDR(signedTxXdr, this.network.networkPassphrase);
    const result = await this.horizon.submitTransaction(
      signed as Parameters<typeof this.horizon.submitTransaction>[0],
    );
    return { hash: result.hash, status: 'success', explorerUrl: explorerTx(this.network, result.hash) };
  }

  async getPtTrustline(address: string): Promise<PtTrustlineStatus> {
    const v2 = this.network.v2;
    if (!v2) return { pt: false, ready: false };
    try {
      const account = await this.horizon.loadAccount(address);
      const pt = account.balances.some(
        (balance) =>
          'asset_code' in balance &&
          balance.asset_code === v2.assets.pt.code &&
          'asset_issuer' in balance &&
          balance.asset_issuer === v2.assets.pt.issuer,
      );
      return { pt, ready: pt };
    } catch {
      return { pt: false, ready: false };
    }
  }

  async setupPtTrustline(address: string, signer?: SpieldSigner): Promise<TransactionResult | null> {
    if (!signer) throw new SpieldSignerError('A signer is required to setup the PT trustline.');
    const v2 = this.network.v2;
    if (!v2) throw new SpieldSignerError('Spield v2 is not configured for this network.');
    if ((await this.getPtTrustline(address)).ready) return null;

    const account = await this.horizon.loadAccount(address);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.network.networkPassphrase,
    })
      .addOperation(Operation.changeTrust({ asset: new Asset(v2.assets.pt.code, v2.assets.pt.issuer) }))
      .setTimeout(120)
      .build();
    const { signedTxXdr } = await signer.signTransaction(tx.toXDR(), {
      networkPassphrase: this.network.networkPassphrase,
      address,
    });
    const signed = TransactionBuilder.fromXDR(signedTxXdr, this.network.networkPassphrase);
    const result = await this.horizon.submitTransaction(
      signed as Parameters<typeof this.horizon.submitTransaction>[0],
    );
    return { hash: result.hash, status: 'success', explorerUrl: explorerTx(this.network, result.hash) };
  }
}
