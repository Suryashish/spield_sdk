import {
  SpieldClient,
  SpieldConfigurationError,
  SpieldContractError,
  SpieldRpcError,
  SpieldSignerError,
  SpieldValidationError,
  mainnetPreview,
  testnet,
} from '@spield/sdk';

const client = new SpieldClient({ network: testnet() });

try {
  await client.current.vault.quoteFixedRate({ amount: '0' });
} catch (error) {
  console.log('zero amount is validation error:', error instanceof SpieldValidationError);
}

try {
  await client.current.sr.deposit({ amount: '1' });
} catch (error) {
  console.log('write without wallet is signer error:', error instanceof SpieldSignerError);
}

try {
  await new SpieldClient({ network: mainnetPreview() }).current.sr.getState();
} catch (error) {
  console.log('missing v2 deployment is configuration error:', error instanceof SpieldConfigurationError);
}

try {
  const state = await client.current.protocol.getHealth();
  console.log('testnet healthy:', state.yieldEngine.solvent);
} catch (error) {
  if (error instanceof SpieldContractError) console.error('contract simulation failed', error.message);
  else if (error instanceof SpieldRpcError) console.error('RPC failed', error.message);
  else throw error;
}
