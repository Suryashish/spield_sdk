// Imports the BUILT bundles (ESM and CJS, both entry points) the way a consumer would, and checks
// the public surface: the curated API is at the root, per-contract clients only under /advanced.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const builds = [
  ['esm', await import('../../dist/index.js'), await import('../../dist/advanced.js'), await import('../../dist/wallets.js')],
  ['cjs', require('../../dist/index.cjs'), require('../../dist/advanced.cjs'), require('../../dist/wallets.cjs')],
];
const WALLET_FUNCTIONS = ['pickWallet', 'connectWallet', 'restoreWallet', 'listWallets'];

const ROOT_FUNCTIONS = [
  'SpieldClient', 'testnet', 'mainnet', 'customNetwork', 'defineSeries',
  'FreighterSigner', 'KeypairSigner', 'ManualSigner', 'toBaseUnits', 'fromBaseUnits',
  'SpieldSdkError', 'SpieldValidationError', 'SpieldSignerError', 'SpieldContractError',
  'SpieldRpcError', 'SpieldConfigurationError',
];
const ADVANCED_ONLY = [
  'StandardizedReturnClient', 'BlendStrategyClient', 'YieldEngineClient', 'SrMarketClient',
  'SrVaultClient', 'SrRouterClient', 'SrTokensClient', 'SrProtocolClient', 'SorobanClient',
  'UstrySeriesClient', 'UstryMarketClient', 'verifySeriesRegistry', 'validateSeriesConfig', 'fetchSeriesRegistry',
];
const SERIES_VERBS = [
  'summary', 'getInfo', 'getPosition', 'ensureTrustlines', 'quoteBuyPt', 'buyPt', 'quoteSellPt',
  'sellPt', 'quoteBuyYt', 'buyYt', 'quoteSellYt', 'sellYt', 'redeem', 'claimYield',
];

for (const [kind, root, advanced, wallets] of builds) {
  const fail = (msg) => { throw new Error(`[${kind}] ${msg}`); };
  // /wallets: its four calls, nothing else, and nothing wallet-specific leaking into the root.
  for (const name of WALLET_FUNCTIONS) {
    if (typeof wallets[name] !== 'function') fail(`/wallets does not export ${name}`);
    if (root[name] !== undefined) fail(`${name} leaked into the root export; it belongs in /wallets`);
  }
  // Importing /wallets in Node is safe (SSR), and its errors are the root's classes.
  try { await wallets.connectWallet('nope'); fail('connectWallet(unknown) did not throw'); } catch (e) {
    if (!(e instanceof root.SpieldConfigurationError)) fail('a /wallets error is not instanceof the root error classes');
  }
  if ((await wallets.restoreWallet()) !== null) fail('restoreWallet() without a browser must resolve null');
  for (const name of ROOT_FUNCTIONS) if (typeof root[name] !== 'function') fail(`root does not export ${name}`);
  for (const name of ADVANCED_ONLY) {
    if (root[name] !== undefined) fail(`${name} leaked into the root export; it belongs in /advanced`);
    if (typeof advanced[name] !== 'function') fail(`/advanced does not export ${name}`);
  }
  // Errors thrown by /advanced clients must be the root's classes, not a second bundled copy.
  try { advanced.assertPositiveAmount('0'); fail('assertPositiveAmount(0) did not throw'); } catch (e) {
    if (!(e instanceof root.SpieldValidationError) || !(e instanceof root.SpieldSdkError)) {
      fail('an /advanced error is not instanceof the root error classes (duplicated bundle)');
    }
  }
  if (advanced.SpieldSdkError !== root.SpieldSdkError) fail('/advanced re-exports a different SpieldSdkError');
  if (!Array.isArray(root.TESTNET_SERIES) || root.TESTNET_SERIES.length < 1) fail('TESTNET_SERIES is missing');
  if (root.toBaseUnits('1.5') !== 15000000n) fail('amount helpers are not wired up');

  const client = new root.SpieldClient({ registry: false }); // offline: the hosted list has its own unit tests
  if (client.network.key !== 'testnet') fail('default network is not testnet');
  for (const m of ['getAllInfo', 'redeemMatured', 'getPortfolio', 'loadSeries']) {
    if (typeof client[m] !== 'function') fail(`client.${m} is missing`);
  }
  const reasoned = new root.SpieldRpcError('x', undefined, 'rpc_timeout');
  if (reasoned.reason !== 'rpc_timeout' || reasoned.retryable !== true) fail('error reason / retryable are not wired');
  if (new root.SpieldValidationError('x').reason !== 'invalid_input') fail('default error reason is missing');
  if ((await client.loadSeries()).state !== 'disabled') fail('loadSeries() with registry: false must report disabled');
  if (!/^https:\/\//.test(advanced.TESTNET_REGISTRY_URL)) fail('TESTNET_REGISTRY_URL must be https');
  if (!/^https:\/\//.test(advanced.MAINNET_REGISTRY_URL)) fail('MAINNET_REGISTRY_URL must be https');
  const main = new root.SpieldClient({ network: root.mainnet(), registry: false });
  if (main.network.networkPassphrase !== 'Public Global Stellar Network ; September 2015') fail('mainnet() has the wrong passphrase');
  if (main.listSeries().length !== root.MAINNET_SERIES.length || root.MAINNET_SERIES.length < 1) fail('a mainnet client does not serve MAINNET_SERIES');
  for (const summary of main.listSeries()) if (typeof main.series(summary.id).redeem !== 'function') fail(`${summary.id} lacks redeem()`);
  const listed = client.listSeries();
  if (listed.length !== root.TESTNET_SERIES.length) fail('listSeries does not cover the registry');
  for (const summary of listed) {
    const handle = client.series(summary.id);
    for (const verb of SERIES_VERBS) if (typeof handle[verb] !== 'function') fail(`${summary.id} lacks ${verb}()`);
    if (handle.source === 'blend' && typeof handle.fixedRate?.deposit !== 'function') fail(`${summary.id} lacks fixedRate`);
    if (handle.source === 'ustry' && typeof handle.getNav !== 'function') fail(`${summary.id} lacks getNav()`);
    if (typeof handle.preview !== 'function') fail(`${summary.id} lacks preview()`);
  }
  let threw = false;
  try { client.series('no-such-series'); } catch (e) { threw = e instanceof root.SpieldConfigurationError; }
  if (!threw) fail('an unknown series id must throw SpieldConfigurationError');
  // The old per-contract namespaces must be gone from the client.
  for (const gone of ['sr', 'strategy', 'yield', 'market', 'vault', 'router', 'tokens', 'portfolio', 'protocol']) {
    if (client[gone] !== undefined) fail(`removed namespace client.${gone} is still exposed`);
  }
}

// The root bundle must not pull in any wallet package: Node bots and servers never load them.
const { readFileSync } = await import('node:fs');
for (const file of ['index.js', 'index.cjs', 'advanced.js', 'advanced.cjs']) {
  const code = readFileSync(new URL(`../../dist/${file}`, import.meta.url), 'utf8');
  if (/freighter-api|signer-extension-api|albedo-link/.test(code)) throw new Error(`dist/${file} references a wallet package`);
}

console.log('Package consumer check passed for ESM and CJS: root, /advanced and /wallets.');
