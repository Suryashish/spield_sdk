// Maintains the hosted, signed series list the SDK loads at startup (`client.loadSeries()`), so a new
// series reaches every app without an SDK release. Run `pnpm run build` first: this reuses the SDK's
// own checks from dist/.
//
//   node scripts/series-registry.mjs add <series.json | manifest.json> [--network mainnet] [--force]
//   node scripts/series-registry.mjs sign [--network mainnet] [--key alias] [--out <file> --any-key] [--force]
//   node scripts/series-registry.mjs verify [--network mainnet] [<file | https url>]
//   node scripts/series-registry.mjs init [--network mainnet]       seed from TESTNET_SERIES / MAINNET_SERIES
//
// Every command works on one network: Testnet (the default) or mainnet (`--network mainnet`). Each
// has its own list, hosted file and signing keys:
//
//   testnet  registry/testnet-series.json  ->  public/sdk/testnet-series.json
//            keys spield_series_registry (backup spield_series_registry_backup)
//   mainnet  registry/mainnet-series.json  ->  public/sdk/mainnet-series.json
//            keys spield_mainnet_series_registry (backup spield_mainnet_series_registry_backup)
//
// `sign` writes the hosted file into the website's public/sdk/; deploy the website to publish it.
// `add` takes the output of create-e2e-manifest.mjs ({ network, series }) or a bare series object.
// `--key env:VAR` reads a secret from an environment variable instead of `stellar keys`.
//
// A published id is permanent: clients never replace an entry they have, and an old signed file can
// be replayed, so changing an id's addresses would let that replay point it back. Fix a series by
// publishing it under a new id. `--force` overrides the checks below; use it only before a deploy.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const adv = await import(resolve(root, 'dist/advanced.js')).catch(() => {
  throw new Error('dist/ is missing: run `pnpm run build` first.');
});
const { MAINNET_SERIES, TESTNET_SERIES, mainnet, testnet } = await import(resolve(root, 'dist/index.js'));

// --- arguments: flags that take a value, boolean flags, and positionals ---
const VALUE_FLAGS = new Set(['key', 'out', 'network']);
const BOOL_FLAGS = new Set(['force', 'any-key']);
const [command, ...rest] = process.argv.slice(2);
const values = {};
const bools = new Set();
const positional = [];
for (let i = 0; i < rest.length; i++) {
  const arg = rest[i];
  if (!arg.startsWith('--')) {
    positional.push(arg);
    continue;
  }
  const name = arg.slice(2);
  if (BOOL_FLAGS.has(name)) bools.add(name);
  else if (VALUE_FLAGS.has(name)) {
    const value = rest[++i];
    if (!value || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    values[name] = value;
  } else throw new Error(`Unknown flag --${name}`);
}
const force = bools.has('force');

const NETWORKS = {
  testnet: {
    label: 'Testnet',
    builtIn: TESTNET_SERIES,
    passphrase: testnet().networkPassphrase,
    keys: adv.TESTNET_REGISTRY_KEYS,
    url: adv.TESTNET_REGISTRY_URL,
    keyAlias: 'spield_series_registry',
  },
  mainnet: {
    label: 'mainnet',
    builtIn: MAINNET_SERIES,
    passphrase: mainnet().networkPassphrase,
    keys: adv.MAINNET_REGISTRY_KEYS,
    url: adv.MAINNET_REGISTRY_URL,
    keyAlias: 'spield_mainnet_series_registry',
  },
};
const networkKey = values.network ?? 'testnet';
const NET = NETWORKS[networkKey];
if (!NET) throw new Error(`--network must be testnet or mainnet, not ${networkKey}`);
const SOURCE = resolve(root, `registry/${networkKey}-series.json`);
const DEFAULT_OUT = resolve(root, `../website/frontendnew/public/sdk/${networkKey}-series.json`);
const PASSPHRASE = NET.passphrase;
const BUILT_IN = NET.builtIn;

// --- helpers ---
const canonical = (v) =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
      : JSON.stringify(v);
/** Everything but the display name: what must never change once an id is published. */
const identity = (s) => canonical({ ...adv.validateSeriesConfig(s), name: undefined });
const describe = (s) => `${s.id} (${s.source}, matures ${new Date(s.expiry * 1000).toISOString().slice(0, 10)})`;
const refuse = (msg) => {
  if (!force) throw new Error(`${msg}\nRe-run with --force only if this list has not been deployed yet.`);
  console.warn(`warning (--force): ${msg}`);
};
const readSource = async () => JSON.parse(await readFile(SOURCE, 'utf8'));
const writeSource = async (series) => {
  series.sort((a, b) => b.expiry - a.expiry);
  await mkdir(dirname(SOURCE), { recursive: true });
  await writeFile(SOURCE, `${JSON.stringify(series, null, 2)}\n`);
};
function secretFor(spec) {
  if (spec.startsWith('env:')) {
    const value = process.env[spec.slice(4)];
    if (!value) throw new Error(`${spec.slice(4)} is not set`);
    return value;
  }
  return execFileSync('stellar', ['keys', 'show', spec], { encoding: 'utf8' }).trim();
}

if (command === 'init') {
  if (existsSync(SOURCE) && !force) throw new Error(`${SOURCE} already exists; init would overwrite it (--force to do so).`);
  const series = BUILT_IN.map((s) => adv.validateSeriesConfig(s));
  await writeSource(series);
  console.log(`Wrote ${SOURCE} with ${series.length} series:\n  ${series.map(describe).join('\n  ')}`);
} else if (command === 'add') {
  if (!positional[0]) throw new Error('Usage: series-registry.mjs add <series.json | manifest.json> [--force]');
  const raw = JSON.parse(await readFile(resolve(positional[0]), 'utf8'));
  if (raw.network?.networkPassphrase && raw.network.networkPassphrase !== PASSPHRASE) {
    throw new Error(`That manifest is for "${raw.network.networkPassphrase}", not ${NET.label}. Pass the matching --network, or set SPIELD_E2E_NETWORK_PASSPHRASE when creating it.`);
  }
  const entry = adv.validateSeriesConfig(raw.series ?? raw);
  if (entry.expiry * 1000 < Date.now()) refuse(`${entry.id} has already matured (${new Date(entry.expiry * 1000).toISOString()}).`);
  const other = Object.entries(NETWORKS).find(([k, n]) => k !== networkKey && n.builtIn.some((s) => s.id === entry.id || s.contracts.sr === entry.contracts.sr && entry.contracts.sr));
  if (other) throw new Error(`${entry.id} is a ${other[1].label} series; it cannot go into the ${NET.label} list.`);
  const builtIn = BUILT_IN.find((s) => s.id === entry.id);
  if (builtIn && identity(builtIn) !== identity(entry)) {
    throw new Error(`${entry.id} is built into the SDK with different contracts; every client would skip this entry. Use a new id.`);
  }
  const series = await readSource();
  const at = series.findIndex((s) => s.id === entry.id);
  if (at >= 0 && identity(series[at]) !== identity(entry)) {
    refuse(`${entry.id} is already in the list with different contracts. A published id never changes: publish the fix under a new id.`);
  }
  if (at >= 0) series[at] = entry;
  else series.push(entry);
  await writeSource(series);
  console.log(`${at >= 0 ? 'Updated' : 'Added'} ${describe(entry)}. Now run: node scripts/series-registry.mjs sign`);
} else if (command === 'sign') {
  if (bools.has('any-key') && !values.out) throw new Error('--any-key needs an explicit --out, so the production file is never overwritten.');
  const series = (await readSource()).map((s) => adv.validateSeriesConfig(s));
  const ids = new Set();
  for (const s of series) {
    if (ids.has(s.id)) throw new Error(`Duplicate id ${s.id} in ${SOURCE}`);
    ids.add(s.id);
  }
  const keypair = Keypair.fromSecret(secretFor(values.key ?? NET.keyAlias));
  if (!NET.keys.includes(keypair.publicKey()) && !bools.has('any-key')) {
    throw new Error(`That key (${keypair.publicKey()}) is not pinned for ${NET.label} in the SDK (${NET.keys.join(', ')}); clients would reject the list. Pass --any-key with --out for a custom registry.`);
  }
  const out = resolve(values.out ?? DEFAULT_OUT);
  // Compare with what is signed now: dropping or altering a published series is almost always a mistake.
  if (existsSync(out)) {
    try {
      const previous = JSON.parse(JSON.parse(await readFile(out, 'utf8')).payload).series;
      for (const old of previous) {
        const now = series.find((s) => s.id === old.id);
        if (!now) refuse(`${old.id} is in the current signed list but not in ${SOURCE}; signing would drop it for new clients.`);
        else if (identity(now) !== identity(old)) refuse(`${old.id} changed contracts since the current signed list.`);
      }
      const added = series.filter((s) => !previous.some((p) => p.id === s.id));
      console.log(added.length ? `New in this list: ${added.map((s) => s.id).join(', ')}` : 'No new series compared with the current signed list.');
    } catch (e) {
      if (/--force/.test(e.message)) throw e;
      console.warn(`Could not read the current ${out} to compare (${e.message}); continuing.`);
    }
  }
  const payload = JSON.stringify({ networkPassphrase: PASSPHRASE, issuedAt: Math.floor(Date.now() / 1000), series });
  const signature = keypair.sign(Buffer.from(payload, 'utf8')).toString('base64');
  const doc = { format: adv.REGISTRY_FORMAT, version: 1, payload, signature };
  adv.verifySeriesRegistry(doc, keypair.publicKey(), PASSPHRASE); // the exact check every client runs
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`Signed ${series.length} ${NET.label} series into ${out}:\n  ${series.map(describe).join('\n  ')}\nDeploy the website to publish it.`);
} else if (command === 'verify') {
  const target = positional[0] ?? NET.url;
  const keys = values.key ? [values.key] : NET.keys;
  let payload;
  if (/^https?:/.test(target)) {
    const head = await fetch(target, { headers: { origin: 'https://example.dapp' } });
    const cors = head.headers.get('access-control-allow-origin');
    console.log(`HTTP ${head.status}; access-control-allow-origin: ${cors ?? 'MISSING'}; cache-control: ${head.headers.get('cache-control')}`);
    if (cors !== '*') {
      console.error('Browsers cannot read this file without access-control-allow-origin: *. Check the header rule in next.config.ts.');
      process.exitCode = 1;
    }
    payload = await adv.fetchSeriesRegistry({ url: target, publicKey: keys }, PASSPHRASE);
  } else {
    payload = adv.verifySeriesRegistry(JSON.parse(await readFile(resolve(target), 'utf8')), keys, PASSPHRASE);
  }
  console.log(`Signature OK. Signed ${new Date(payload.issuedAt * 1000).toISOString()}.`);
  for (const raw of payload.series) {
    try {
      console.log(`  ok    ${describe(adv.validateSeriesConfig(raw))}`);
    } catch (e) {
      console.log(`  SKIP  ${raw?.id ?? '(no id)'}: ${e.message}`);
    }
  }
} else {
  console.log('Usage: node scripts/series-registry.mjs <init | add <file> | sign [--key alias] [--out file] | verify [file|url]> [--network testnet|mainnet] [--force]');
  process.exit(command ? 1 : 0);
}
