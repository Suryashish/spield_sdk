import { createRequire } from 'node:module';

const esm = await import('../../dist/index.js');
const require = createRequire(import.meta.url);
const cjs = require('../../dist/index.cjs');

for (const api of [esm, cjs]) {
  if (
    typeof api.SpieldClient !== 'function' ||
    typeof api.BlendStrategyClient !== 'function' ||
    typeof api.testnet !== 'function'
  ) {
    throw new Error('Built package does not expose its public API.');
  }
  const client = new api.SpieldClient({ network: api.testnet() });
  if (
    !client.current?.sr ||
    !client.current?.strategy ||
    !client.current?.yield ||
    !client.current?.market ||
    !client.current?.vault ||
    !client.current?.router
  ) {
    throw new Error('Current Spield v2 client namespaces are missing.');
  }
}
