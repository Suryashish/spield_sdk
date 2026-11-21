import { Asset, Horizon, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { classicFee } from './trustline';
import type { SpieldNetworkConfig } from './config';
import { explorerTx } from './config';
import { SpieldSignerError } from './errors';
import type { SpieldSigner } from './signer';
import type { TransactionResult } from './types';

/**
 * PT is the protocol's only classic asset, so it is the only trustline a wallet needs.
 * YT is a contract token issued by the yield engine and requires none.
 */
export type PtTrustlineStatus = { pt: boolean; ready: boolean };

export class HorizonClient {
  readonly horizon: Horizon.Server;

  constructor(private readonly network: SpieldNetworkConfig) {
    this.horizon = new Horizon.Server(network.horizonUrl, { allowHttp: network.horizonUrl.startsWith('http://') });
  }

  async getPtTrustline(address: string): Promise<PtTrustlineStatus> {
    const { code, issuer } = this.network.assets.pt;
    try {
      const account = await this.horizon.loadAccount(address);
      const pt = account.balances.some(
        (balance) =>
          'asset_code' in balance &&
          balance.asset_code === code &&
          'asset_issuer' in balance &&
          balance.asset_issuer === issuer,
      );
      return { pt, ready: pt };
    } catch {
      return { pt: false, ready: false };
    }
  }

  async setupPtTrustline(address: string, signer?: SpieldSigner): Promise<TransactionResult | null> {
    if (!signer) throw new SpieldSignerError('A signer is required to setup the PT trustline.', undefined, 'no_signer');
    if ((await this.getPtTrustline(address)).ready) return null;

    const { code, issuer } = this.network.assets.pt;
    const account = await this.horizon.loadAccount(address);
    const tx = new TransactionBuilder(account, {
      fee: await classicFee(this.horizon),
      networkPassphrase: this.network.networkPassphrase,
    })
      .addOperation(Operation.changeTrust({ asset: new Asset(code, issuer) }))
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
