import { TransactionBuilder } from '@stellar/stellar-sdk';
import { SpieldSdkError, SpieldValidationError } from '../errors';
import type { SpieldSigner } from '../signer';
import { errorText } from '../internal';
import { PREVIEW_SIGNER } from './preview-marker';
import type { ActionPreview, ProgressCallback } from './types';

/** Attached to an onProgress callback, it receives every step name before the first one runs. */
export const PLAN = Symbol('spield.plan');
export type PlanAware = ProgressCallback & { [PLAN]?: (steps: string[]) => void };

/** Thrown by the preview signer at the moment a real signer would be asked to sign. */
class PreviewStop extends SpieldSdkError {
  constructor(readonly contractCall: boolean) {
    super('preview stop', 'preview_stop');
  }
}

/**
 * Run an action for real up to its first signature, with a signer that stops there. Every check the
 * action makes (inputs, balances, series state, quotes) and the network simulation of its first
 * contract call run exactly as they would; nothing is signed or submitted.
 */
export const previewAction = async (
  resolveOwner: () => Promise<string>,
  run: (signer: SpieldSigner, onProgress: ProgressCallback) => Promise<unknown>,
): Promise<ActionPreview> => {
  let steps: string[] = [];
  let owner = '';
  const onProgress: PlanAware = () => undefined;
  onProgress[PLAN] = (names) => {
    steps = names;
  };
  const probe: SpieldSigner & { [PREVIEW_SIGNER]: true } = {
    [PREVIEW_SIGNER]: true,
    getAddress: async () => owner,
    async signTransaction(xdr, opts) {
      let contractCall = false;
      try {
        contractCall = TransactionBuilder.fromXDR(xdr, opts.networkPassphrase).operations.some(
          (op) => op.type === 'invokeHostFunction',
        );
      } catch {
        // unreadable: report it as not simulated
      }
      throw new PreviewStop(contractCall);
    },
  };
  const result = (simulated: boolean): ActionPreview => ({ ok: true, steps, signatures: steps.length, simulated });
  try {
    owner = await resolveOwner(); // no owner and no signer is reported like any other failure
    await run(probe, onProgress);
    return result(false); // finished without needing a signature (nothing to do)
  } catch (err) {
    if (err instanceof PreviewStop) return result(err.contractCall);
    if (err instanceof SpieldSdkError) {
      return { ok: false, steps, signatures: steps.length, simulated: false, reason: err.reason, message: err.message, error: err };
    }
    // Anything else (a bug, an unexpected response) is still a "no", never a throw.
    return { ok: false, steps, signatures: steps.length, simulated: false, message: errorText(err) };
  }
};

const ACTIONS = new Set(['buyPt', 'sellPt', 'buyYt', 'sellYt', 'redeem', 'claimYield', 'fixedRate.deposit', 'fixedRate.redeem']);

/** Call `action` on a series handle with the preview signer and progress hook merged into its input. */
export const dispatchPreview = (
  handle: Record<string, unknown> & { fixedRate?: Record<string, unknown> },
  action: string,
  input: object | undefined,
  signer: SpieldSigner,
  onProgress: ProgressCallback,
): Promise<unknown> => {
  if (!ACTIONS.has(action)) {
    return Promise.reject(new SpieldValidationError(`preview() does not know the action "${action}".`));
  }
  const args = { ...(input ?? {}), signer, onProgress };
  const [owner, method] = action.startsWith('fixedRate.') ? [handle.fixedRate, action.slice(10)] : [handle, action];
  const fn = owner?.[method];
  if (typeof fn !== 'function') {
    return Promise.reject(new SpieldValidationError(`This series has no ${action} action (the fixed-rate vault is on Blend series only).`));
  }
  return (fn as (a: object) => Promise<unknown>).call(owner, args);
};
