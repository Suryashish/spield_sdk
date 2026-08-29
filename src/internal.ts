import { SpieldSignerError } from './errors';
import type { SpieldSigner } from './signer';

export const signerAddress = async (signer?: SpieldSigner): Promise<string> => {
  if (!signer) throw new SpieldSignerError('A signer is required for this transaction.');
  return signer.getAddress();
};
