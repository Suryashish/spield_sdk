/**
 * How the SDK reports problems, and how to catch them by class. Nothing here sends a transaction:
 * every case is rejected locally, before a network write.
 */
import {
  KeypairSigner,
  SpieldClient,
  SpieldConfigurationError,
  SpieldContractError,
  SpieldPartialActionError,
  SpieldRpcError,
  SpieldSdkError,
  SpieldSignerError,
  SpieldValidationError,
  toBaseUnits,
} from '@spield/sdk';

/** Order matters only for the subclasses; SpieldSdkError is the base of all of them. */
const classify = (error: unknown): string => {
  // A multi-step action (trustline then buy, wrap then buy) that stops after an earlier step
  // confirmed: `failedStep` names the step that failed, `completedSteps` the ones that went through.
  if (error instanceof SpieldPartialActionError) {
    return `partial (stopped at ${error.failedStep}; ${error.completedSteps.length} step(s) already confirmed)`;
  }
  if (error instanceof SpieldValidationError) return 'validation (fix the input)';
  if (error instanceof SpieldSignerError) return 'signer (no signer, or the wallet refused)';
  if (error instanceof SpieldConfigurationError) return 'configuration (unknown series id, bad client options)';
  if (error instanceof SpieldContractError) return 'contract (the call would revert; the message says why)';
  if (error instanceof SpieldRpcError) return 'rpc (submission or confirmation failed)';
  if (error instanceof SpieldSdkError) return `sdk error with code "${error.code}"`;
  return 'not an SDK error';
};

const attempt = async (label: string, run: () => unknown) => {
  try {
    await run();
    console.log(`${label}\n  no error`);
  } catch (error) {
    const e = error as Error & { code?: string };
    console.log(`${label}\n  ${classify(error)}${e.code ? `, code ${e.code}` : ''}\n  "${e.message}"`);
  }
};

const spield = new SpieldClient(); // no signer: reads only
await spield.loadSeries();
const live = spield.series('testnet-blend-3');

await attempt('1. malformed amount string', () => toBaseUnits('ten'));
await attempt('2. too many decimals (Spield tokens have 7)', () => toBaseUnits('1.12345678'));
await attempt('3. zero amount', () => live.quoteBuyPt({ amount: '0' }));
await attempt('4. slippage out of range', () => live.buyPt({ amount: '1', slippageBps: 20_000 }));
await attempt('5. write without a signer', () => live.buyPt({ amount: '1' }));
await attempt('6. position without an owner or signer', () => live.getPosition());
await attempt('7. trading on a matured series', () => spield.series('testnet-blend-1').quoteBuyPt({ amount: '1' }));
await attempt('8. unknown series id', () => spield.series('testnet-blend-99'));
// With the hosted series list on, an unknown default is reported when it is used, after loadSeries().
await attempt('9. bad defaultSeries', () => new SpieldClient({ defaultSeries: 'nope', registry: false }));
await attempt('10. invalid secret key', () => new KeypairSigner('not a secret key'));
await attempt('11. wrong series type', () => spield.blendSeries('testnet-ustry-2'));
