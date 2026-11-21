import { SpieldPartialActionError, SpieldSdkError } from '../errors';
import type { TransactionResult } from '../types';
import type { ActionResult, ProgressCallback } from './types';
import { PLAN, type PlanAware } from './preview';

/** One signature in a multi-step action. Return `null` to skip (e.g. a trustline already present). */
export type ActionStep = { name: string; run: () => Promise<TransactionResult | null> };

/**
 * Run steps in order, reporting progress before each signature, and fold the confirmed transactions
 * into one `ActionResult`. Steps that resolve to `null` are dropped. If a later step fails, the error
 * says which earlier steps already confirmed, so nothing is silently half-done.
 */
export const runSteps = async (steps: ActionStep[], onProgress?: ProgressCallback): Promise<ActionResult> => {
  (onProgress as PlanAware | undefined)?.[PLAN]?.(steps.map((s) => s.name)); // preview() reads the plan
  const done: TransactionResult[] = [];
  for (let i = 0; i < steps.length; i++) {
    onProgress?.(steps[i].name, i + 1, steps.length);
    try {
      const result = await steps[i].run();
      if (result) done.push(result);
    } catch (err) {
      if (done.length === 0) throw err;
      const prior = done.map((d) => d.hash).join(', ');
      const reason = err instanceof Error ? err.message : String(err);
      throw new SpieldPartialActionError(
        `Step "${steps[i].name}" failed after ${done.length} earlier step(s) confirmed (${prior}): ${reason}`,
        steps[i].name,
        done.map(({ hash, explorerUrl }) => ({ hash, explorerUrl })),
        err,
      );
    }
  }
  const last = done.at(-1);
  if (!last) throw new SpieldSdkError('The action produced no transaction.', 'empty_action', undefined, 'nothing_to_redeem');
  return { ...last, steps: done };
};

/**
 * Prepend an automatic-trustline step when needed, so callers don't have to remember it.
 * `check` returns true when a trustline must be added.
 */
export const withTrustline = (
  needed: boolean,
  ensure: () => Promise<TransactionResult | null>,
  steps: ActionStep[],
): ActionStep[] => (needed ? [{ name: 'trustline', run: ensure }, ...steps] : steps);
