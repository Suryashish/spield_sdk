import { createRequire } from 'node:module';

const esm = await import('../../dist/index.js');
const require = createRequire(import.meta.url);
const cjs = require('../../dist/index.cjs');
const localExample = await import('../../examples/fixed-rate-vault/node_modules/@spield/sdk/dist/index.js');

for (const api of [esm, cjs, localExample]) {
  if (typeof api.SpieldClient !== 'function' || typeof api.testnet !== 'function') {
    throw new Error('Built package does not expose its public API.');
  }
  const client = new api.SpieldClient({ network: api.testnet() });
  if (!client.vault || !client.market || !client.protocol) throw new Error('Client namespaces are missing.');
}
