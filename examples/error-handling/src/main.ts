import {
  SpieldClient,
  SpieldContractError,
  SpieldRpcError,
  SpieldSignerError,
  SpieldValidationError,
  testnet,
} from '@spield/sdk';

const client = new SpieldClient({ network: testnet() });

try {
  await client.vault.quoteFixedRate({ amount: '0' });
} catch (error) {
  console.log('zero amount is validation error:', error instanceof SpieldValidationError);
}

try {
  await client.sr.deposit({ amount: '1' });
} catch (error) {
  console.log('write without wallet is signer error:', error instanceof SpieldSignerError);
}

try {
  await client.yield.mintPy({ srIn: '-1' });
} catch (error) {
  console.log('negative amount is validation error:', error instanceof SpieldValidationError);
}

try {
  const state = await client.protocol.getHealth();
  console.log('testnet healthy:', state.yieldEngine.solvent);
} catch (error) {
  if (error instanceof SpieldContractError) console.error('contract simulation failed', error.message);
  else if (error instanceof SpieldRpcError) console.error('RPC failed', error.message);
  else throw error;
}
