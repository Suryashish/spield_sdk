import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { testnet } from '../../../src/config';
import type { SpieldSigner } from '../../../src/signer';

const secret = process.env.SPIELD_E2E_SECRET;

const signerFromSecret = (value: string): SpieldSigner => {
  const keypair = Keypair.fromSecret(value);
  return {
    getAddress: async () => keypair.publicKey(),
    signTransaction: async (xdr, { networkPassphrase }) => {
      const transaction = TransactionBuilder.fromXDR(xdr, networkPassphrase);
      transaction.sign(keypair);
      return { signedTxXdr: transaction.toXDR() };
    },
  };
};

describe.skipIf(!secret)('Testnet write smoke', () => {
  it('creates the required v2 PT trustline or verifies it already exists', async () => {
    const signer = signerFromSecret(secret!);
    const owner = await signer.getAddress();
    const client = new SpieldClient({ network: testnet(), signer });
    const result = await client.v2.tokens.ensurePtTrustline({ owner });
    const status = await client.v2.tokens.getPtTrustline({ owner });
    expect(status.ready).toBe(true);
    if (result) expect(result.hash).toMatch(/^[a-f0-9]{64}$/i);
  });
});
