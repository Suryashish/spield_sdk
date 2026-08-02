import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [statePath, outputPath, issuer] = process.argv.slice(2);

if (!statePath || !outputPath || !issuer) {
  throw new Error('Usage: node scripts/create-e2e-manifest.mjs <deploy.state> <output.json> <pt-yt-issuer-address>');
}

const state = await readFile(resolve(statePath), 'utf8');
const required = ['WRAPPER', 'STRATEGY', 'VAULT', 'MARKET', 'PT_SAC', 'YT_SAC'];
const values = Object.fromEntries(
  state.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^([A-Z_]+)=(?:'([^']+)'|([^\s]+))$/);
    return match ? [[match[1], match[2] ?? match[3]]] : [];
  }),
);

for (const key of required) {
  if (!values[key]) throw new Error(`Deployment state is missing ${key}.`);
}

const manifest = {
  key: 'custom',
  networkName: process.env.SPIELD_E2E_NETWORK_NAME ?? 'LOCAL',
  networkPassphrase: process.env.SPIELD_E2E_NETWORK_PASSPHRASE ?? 'Standalone Network ; February 2017',
  rpcUrl: process.env.SPIELD_E2E_RPC_URL ?? 'http://localhost:8000/soroban/rpc',
  horizonUrl: process.env.SPIELD_E2E_HORIZON_URL ?? 'http://localhost:8000',
  explorerUrl: process.env.SPIELD_E2E_EXPLORER_URL ?? 'http://localhost:8000',
  decimals: 7,
  contracts: {
    wrapper: values.WRAPPER,
    strategy: values.STRATEGY,
    vault: values.VAULT,
    market: values.MARKET,
    pt: values.PT_SAC,
    yt: values.YT_SAC,
    usdc: process.env.SPIELD_E2E_USDC_SAC ?? '',
  },
  assets: {
    pt: { code: 'SPLDPT', issuer },
    yt: { code: 'SPLDYT', issuer },
  },
};

if (!manifest.contracts.usdc) throw new Error('Set SPIELD_E2E_USDC_SAC before generating the manifest.');
await writeFile(resolve(outputPath), `${JSON.stringify(manifest, null, 2)}\n`);
