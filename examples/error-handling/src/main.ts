/**
 * Example: Error Handling
 *
 * Shows how to correctly distinguish and handle every SDK error class:
 *   - SpieldValidationError  – invalid inputs (amounts, ids)
 *   - SpieldSignerError      – missing or misconfigured wallet
 *   - SpieldContractError    – Soroban simulation failure
 *   - SpieldRpcError         – RPC submission / confirmation failure
 *   - SpieldSdkError         – base class for all SDK errors
 *
 * Part 1 runs fully offline (no network) using intentional bad inputs.
 * Part 2 makes read-only network calls against testnet.
 *
 * Run: pnpm --filter spield-error-handling-example start
 */

import {
  SpieldClient,
  SpieldContractError,
  SpieldRpcError,
  SpieldSdkError,
  SpieldSignerError,
  SpieldValidationError,
  fromBaseUnits,
  toBaseUnits,
  testnet,
  FreighterSigner,
  ManualSigner,
} from '@spield/sdk';

// ── Helpers ────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function expect(label: string, condition: boolean) {
  const icon = condition ? '✓' : '✗';
  console.log(`  ${icon}  ${label}`);
  if (condition) passed++; else failed++;
}

function section(title: string) {
  console.log(`\n─── ${title} ${'─'.repeat(Math.max(0, 50 - title.length))}`);
}

// ── PART 1 – Offline error triggering ─────────────────────────────────────────

console.log('\n════ PART 1 – Offline Validation Errors ════════════════════');

// 1a. SpieldValidationError via bad toBaseUnits inputs
section('SpieldValidationError – invalid amount strings');

for (const bad of ['', '.', 'NaN', 'abc', '1e5', '1.12345678']) {
  let err: unknown;
  try { toBaseUnits(bad); } catch (e) { err = e; }
  expect(`toBaseUnits('${bad}') throws SpieldValidationError`,
    err instanceof SpieldValidationError);
  if (err instanceof SpieldValidationError) {
    expect(`  has code='validation_error'`, err.code === 'validation_error');
    expect(`  is instanceof SpieldSdkError`, err instanceof SpieldSdkError);
    expect(`  is instanceof Error`,          err instanceof Error);
  }
}

// 1b. SpieldValidationError via assertPositiveAmount (zero / negative)
section('SpieldValidationError – zero and negative amounts');

// We test zero/negative validation via the vault client,
// which internally calls assertPositiveAmount.
const client = new SpieldClient({ network: testnet() });

// vault.quoteFixedRate will call assertPositiveAmount internally
const zeroError = await client.vault.quoteFixedRate({ amount: '0' }).catch((e) => e);
expect('quoteFixedRate(0) throws SpieldValidationError', zeroError instanceof SpieldValidationError);

const negError = await client.vault.quoteFixedRate({ amount: '-5' }).catch((e) => e);
expect('quoteFixedRate(-5) throws SpieldValidationError', negError instanceof SpieldValidationError);

// 1c. SpieldValidationError via bad receiptId
section('SpieldValidationError – invalid receiptId');

const negIdError = await client.vault.getReceipt({ receiptId: -1 }).catch((e) => e);
expect('getReceipt(-1) throws SpieldValidationError', negIdError instanceof SpieldValidationError);

const floatIdError = await client.vault.getReceipt({ receiptId: 1.5 }).catch((e) => e);
expect('getReceipt(1.5) throws SpieldValidationError', floatIdError instanceof SpieldValidationError);

// 1d. SpieldSignerError via FreighterSigner with no global API
section('SpieldSignerError – FreighterSigner without global freighterApi');

delete (globalThis as Record<string, unknown>).freighterApi;
const freighter = new FreighterSigner();
const freighterErr = await freighter.getAddress().catch((e) => e);
expect('FreighterSigner.getAddress() throws SpieldSignerError', freighterErr instanceof SpieldSignerError);
expect('  has code="signer_error"', freighterErr instanceof SpieldSignerError && freighterErr.code === 'signer_error');

// 1e. SpieldSignerError via FreighterSigner – missing getAddress method
section('SpieldSignerError – FreighterSigner missing getAddress');

const noGetAddress = new FreighterSigner({} as never);
const noGetAddressErr = await noGetAddress.getAddress().catch((e) => e);
expect('missing getAddress() throws SpieldSignerError', noGetAddressErr instanceof SpieldSignerError);

// 1f. SpieldSignerError – FreighterSigner returns empty address
section('SpieldSignerError – FreighterSigner returns empty address');

const emptyAddrApi = { getAddress: async () => ({ address: '' }) };
const emptyAddrSigner = new FreighterSigner(emptyAddrApi as never);
const emptyAddrErr = await emptyAddrSigner.getAddress().catch((e) => e);
expect('empty address throws SpieldSignerError', emptyAddrErr instanceof SpieldSignerError);

// 1g. SpieldSignerError – signTransaction missing
section('SpieldSignerError – FreighterSigner missing signTransaction');

const noSignApi = {
  getAddress: async () => ({ address: 'G...' }),
  // No signTransaction
};
const noSignSigner = new FreighterSigner(noSignApi as never);
const noSignErr = await noSignSigner
  .signTransaction('XDR', { networkPassphrase: 'NET', address: 'G...' })
  .catch((e) => e);
expect('missing signTransaction throws SpieldSignerError', noSignErr instanceof SpieldSignerError);

// 1h. Error without signer (write operations)
section('Error without signer on write operations');

const noSignerClient = new SpieldClient({ network: testnet() }); // no signer

const depositErr = await noSignerClient.vault.deposit({ amount: '1' }).catch((e) => e);
expect('vault.deposit without signer throws', depositErr instanceof Error);

const mintErr = await noSignerClient.wrapper.mint({ amount: '1' }).catch((e) => e);
expect('wrapper.mint without signer throws', mintErr instanceof Error);

const buyPtErr = await noSignerClient.market.buyPt({ usdcIn: '1', minPtOut: '0.9' }).catch((e) => e);
expect('market.buyPt without signer throws', buyPtErr instanceof Error);

// ── PART 2 – Network read errors (testnet) ────────────────────────────────────

console.log('\n════ PART 2 – Network Error Discrimination ══════════════════');

// These are live testnet calls — they should succeed, but we show how to handle errors

section('Successful reads – no error (shows the happy path)');

const statsErr = await client.vault.getStats().catch((e) => e);
expect('vault.getStats() resolves without error', !(statsErr instanceof Error));

const marketStatsErr = await client.market.getStats().catch((e) => e);
expect('market.getStats() resolves without error', !(marketStatsErr instanceof Error));

const solvencyErr = await client.protocol.getSolvency().catch((e) => e);
expect('protocol.getSolvency() resolves without error', !(solvencyErr instanceof Error));

// 2b. Null-returning reads (not errors)
section('Null-returning reads – not errors, just missing data');

const missingReceipt = await client.vault.getReceipt({ receiptId: 999_999 });
expect('getReceipt(999999) returns null (not an error)', missingReceipt === null);

const missingPos = await client.wrapper.getPositionValue({ positionId: 999_999 });
expect('getPositionValue(999999) returns null (not an error)', missingPos === null);

// getLpPosition never throws — it returns null on any contract error.
let lpResult: unknown;
let lpThrew = false;
try {
  lpResult = await client.market.getLpPosition({ owner: 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI' });
} catch { lpThrew = true; }
expect('getLpPosition never throws (returns null or LP object)', !lpThrew);

const missingRate = await client.protocol.getCurrentRate();
expect('getCurrentRate() returns bigint or null (no throw)', missingRate === null || typeof missingRate === 'bigint');

// ── PART 3 – Error class hierarchy ───────────────────────────────────────────

console.log('\n════ PART 3 – Error Hierarchy Checks ═══════════════════════');
section('instanceof hierarchy');

const validation = new SpieldValidationError('test');
const signer     = new SpieldSignerError('test');
const rpc        = new SpieldRpcError('test');
const contract   = new SpieldContractError('test');

for (const [name, err] of [
  ['SpieldValidationError', validation],
  ['SpieldSignerError',     signer],
  ['SpieldRpcError',        rpc],
  ['SpieldContractError',   contract],
] as [string, SpieldSdkError][]) {
  expect(`${name} instanceof SpieldSdkError`, err instanceof SpieldSdkError);
  expect(`${name} instanceof Error`,          err instanceof Error);
  expect(`${name} has correct code`,          typeof err.code === 'string' && err.code.length > 0);
  expect(`${name} has correct name`,          err.name === name);
}

section('cross-class negative checks');
expect('SpieldValidationError is NOT SpieldSignerError', !(validation instanceof SpieldSignerError));
expect('SpieldRpcError is NOT SpieldContractError',      !(rpc instanceof SpieldContractError));

// ── PART 4 – try/catch pattern (canonical usage) ──────────────────────────────

console.log('\n════ PART 4 – Canonical try/catch Pattern ═══════════════════');

async function safeDeposit(amount: string) {
  try {
    // This will throw SpieldValidationError for '0'
    await client.vault.quoteFixedRate({ amount });
    return 'quote ok';
  } catch (error) {
    if (error instanceof SpieldValidationError) {
      return `ValidationError: ${error.message}`;
    } else if (error instanceof SpieldSignerError) {
      return `SignerError: ${error.message}`;
    } else if (error instanceof SpieldContractError) {
      return `ContractError: ${error.message}`;
    } else if (error instanceof SpieldRpcError) {
      return `RpcError: ${error.message}`;
    } else if (error instanceof SpieldSdkError) {
      return `SdkError [${error.code}]: ${error.message}`;
    }
    throw error; // re-throw unexpected
  }
}

const result0 = await safeDeposit('0');
expect(`safeDeposit('0') handled gracefully`, result0.startsWith('ValidationError'));
console.log(`  message: "${result0}"`);

const resultOk = await safeDeposit('100');
expect(`safeDeposit('100') resolves or is a ContractError`, !resultOk.startsWith('ValidationError'));
console.log(`  result: "${resultOk}"`);

// ── Summary ───────────────────────────────────────────────────────────────────

console.log('\n' + '═'.repeat(56));
console.log(`  Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error('\n✗ Some checks failed — see above.');
  process.exit(1);
} else {
  console.log('\n✓ error-handling example complete.\n');
}
