import type { SpieldNetworkConfig, SpieldV2NetworkConfig } from './config';
import { SpieldConfigurationError, SpieldSignerError } from './errors';
import type { SpieldSigner } from './signer';

export const requireV2 = (network: SpieldNetworkConfig): SpieldV2NetworkConfig => {
  if (!network.v2) {
    throw new SpieldConfigurationError(
      `The current Spield v2 contracts are not configured for ${network.networkName}.`,
    );
  }
  return network.v2;
};

export const signerAddress = async (signer?: SpieldSigner): Promise<string> => {
  if (!signer) throw new SpieldSignerError('A signer is required for this transaction.');
  return signer.getAddress();
};
