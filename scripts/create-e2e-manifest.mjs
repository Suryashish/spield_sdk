// Turn an SR-stack deploy state file (deploy_sr_testnet.sh / deploy_mainnet.sh output) into a
// manifest { network, series } that the SDK can serve. The `series` object is also exactly what
// `defineSeries()` takes, so this is how a new Blend series gets registered.
//
//   node scripts/create-e2e-manifest.mjs <deploy.state> <output.json> [series-id] [series-name]
//
// Network fields come from SPIELD_E2E_* env vars and default to a local quickstart.
// SPIELD_E2E_NETWORK=testnet or =mainnet fills in that network's public endpoints instead.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [statePath, outputPath, id = 'local-blend', name = 'Local Blend USDC Series'] = process.argv.slice(2);
if (!statePath || !outputPath) {
  throw new Error('Usage: node scripts/create-e2e-manifest.mjs <deploy.state> <output.json> [series-id] [series-name]');
}

const values = Object.fromEntries(
  (await readFile(resolve(statePath), 'utf8')).split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^([A-Z_0-9]+)=(?:'([^']*)'|"([^"]*)"|(\S*))$/);
    return match ? [[match[1], match[2] ?? match[3] ?? match[4]]] : [];
  }),
);
const required = ['SAVED_EXPIRY', 'SR', 'STRATEGY', 'YIELD', 'SRMARKET', 'SRVAULT', 'SRROUTER', 'PT_SAC', 'PT_ASSET_ID', 'USDC_SAC'];
for (const key of required) if (!values[key]) throw new Error(`Deployment state is missing ${key}.`);
const [code, issuer] = values.PT_ASSET_ID.split(':');

const PRESETS = {
  testnet: {
    key: 'testnet',
    networkName: 'TESTNET',
    networkPassphrase: 'Test SDF Network ; September 2015',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    explorerUrl: 'https://stellar.expert/explorer/testnet',
  },
  mainnet: {
    key: 'mainnet',
    networkName: 'PUBLIC',
    networkPassphrase: 'Public Global Stellar Network ; September 2015',
    rpcUrl: 'https://mainnet.sorobanrpc.com',
    horizonUrl: 'https://horizon.stellar.org',
    explorerUrl: 'https://stellar.expert/explorer/public',
  },
};
const preset = process.env.SPIELD_E2E_NETWORK ? PRESETS[process.env.SPIELD_E2E_NETWORK] : undefined;
if (process.env.SPIELD_E2E_NETWORK && !preset) throw new Error('SPIELD_E2E_NETWORK must be testnet or mainnet.');

const manifest = {
  network: {
    key: preset?.key ?? 'custom',
    networkName: process.env.SPIELD_E2E_NETWORK_NAME ?? preset?.networkName ?? 'LOCAL',
    networkPassphrase: process.env.SPIELD_E2E_NETWORK_PASSPHRASE ?? preset?.networkPassphrase ?? 'Standalone Network ; February 2017',
    rpcUrl: process.env.SPIELD_E2E_RPC_URL ?? preset?.rpcUrl ?? 'http://localhost:8000/soroban/rpc',
    horizonUrl: process.env.SPIELD_E2E_HORIZON_URL ?? preset?.horizonUrl ?? 'http://localhost:8000',
    explorerUrl: process.env.SPIELD_E2E_EXPLORER_URL ?? preset?.explorerUrl ?? 'http://localhost:8000',
  },
  series: {
    id,
    name,
    source: 'blend',
    expiry: Number(values.SAVED_EXPIRY),
    contracts: {
      sr: values.SR,
      strategy: values.STRATEGY,
      yieldEngine: values.YIELD,
      market: values.SRMARKET,
      vault: values.SRVAULT,
      router: values.SRROUTER,
      pt: values.PT_SAC,
      usdc: values.USDC_SAC,
    },
    ptAsset: { code, issuer },
  },
};
await writeFile(resolve(outputPath), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${outputPath} (${id}, expiry ${new Date(manifest.series.expiry * 1000).toISOString()})`);
