import { readFileSync } from 'node:fs';
import { xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { blendDeployment, testnet } from '../../src/config';
import { genericContractError, parseContractError, simulationErrorText } from '../../src/soroban';
import { blend3 } from '../helpers/series';

// RPC returns only "HostError: Error(Contract, #13)" in `error`; the contract that failed is in `events`.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/vault-deposit-no-usdc-trustline.json', import.meta.url), 'utf8'));
const sim = { error: fixture.error as string, events: (fixture.events as string[]).map((e) => xdr.DiagnosticEvent.fromXDR(e, 'base64')) };

describe('simulation errors', () => {
  it('keeps the failing contract and its words from the diagnostic events', () => {
    expect(sim.error).toBe('HostError: Error(Contract, #13)');
    const text = simulationErrorText(sim);
    // Newest first: the vault's escalations, then the USDC SAC's root failure last.
    expect(text).toMatch(new RegExp(`contract:${blend3.contracts.usdc}, topics:\\[error, Error\\(Contract, #13\\)\\], data:"trustline entry is missing for account"$`));
  });

  it('turns a token #13 into a plain trustline message instead of "contract error #13"', () => {
    const deployment = blendDeployment(testnet(), blend3);
    expect(parseContractError(sim.error, 'deposit', deployment)).toBe('deposit failed with contract error #13.');
    expect(parseContractError(simulationErrorText(sim), 'deposit', deployment)).toBe(
      'The wallet needs a USDC trustline (and a USDC balance) for this transaction.',
    );
  });

  it('works without a global Buffer, as in a browser', () => {
    const g = globalThis as { Buffer?: unknown };
    const saved = g.Buffer;
    delete g.Buffer;
    try {
      expect(simulationErrorText(sim)).toContain(`contract:${blend3.contracts.usdc}`);
    } finally {
      g.Buffer = saved;
    }
  });

  it('skips the host boilerplate and names the root cause', () => {
    const text = simulationErrorText(sim);
    expect(text).not.toMatch(/escalating error to VM trap|contract call failed/);
    expect(genericContractError(text, 'deposit')).toBe('The wallet is missing a required asset trustline for this transaction.');
    const nested = [
      'HostError: Error(Contract, #4)',
      'Event log (newest first):',
      'contract:CB, topics:[error, Error(Contract, #4)], data:[',
      'contract:CA, topics:[error, Error(Contract, #4)], data:"oracle price is stale"',
    ].join('\n');
    expect(genericContractError(nested, 'deposit_split')).toBe('deposit_split failed: oracle price is stale');
  });

  it('returns the plain error when there are no events', () => {
    expect(simulationErrorText({ error: 'HostError: x' })).toBe('HostError: x');
    expect(simulationErrorText({ error: 'HostError: x', events: [] })).toBe('HostError: x');
  });
});
