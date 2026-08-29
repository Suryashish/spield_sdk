import { createRequire } from 'node:module';

const esm = await import('../../dist/index.js');
const require = createRequire(import.meta.url);
const cjs = require('../../dist/index.cjs');

const NAMESPACES = ['sr', 'strategy', 'yield', 'market', 'vault', 'router', 'tokens', 'portfolio', 'protocol'];

for (const api of [esm, cjs]) {
  for (const name of ['SpieldClient', 'StandardizedReturnClient', 'YieldEngineClient', 'BlendStrategyClient', 'testnet']) {
    if (typeof api[name] !== 'function') {
      throw new Error(`Built package does not expose ${name}.`);
    }
  }
  const client = new api.SpieldClient({ network: api.testnet() });
  for (const ns of NAMESPACES) {
    if (!client[ns]) throw new Error(`Client namespace "${ns}" is missing from the built package.`);
  }
  if (client.network.key !== 'testnet') {
    throw new Error('Default network is not testnet.');
  }
  // v1 namespaces must be gone.
  for (const gone of ['wrapper', 'current', 'v2']) {
    if (client[gone] !== undefined) throw new Error(`Removed namespace "${gone}" is still exposed.`);
  }
  if (api.mainnetPreview !== undefined) throw new Error('mainnetPreview is still exported.');
  if (api.toBaseUnits('1.5') !== 15000000n) throw new Error('Amount helpers are not wired up.');
}
