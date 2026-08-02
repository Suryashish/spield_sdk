import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { testnet } from '../../../src/config';

describe('Testnet read smoke', () => {
  it('reads deployed vault, market, and protocol state', async () => {
    const client = new SpieldClient({ network: testnet() });
    const [vault, market, solvency] = await Promise.all([
      client.vault.getStats(), client.market.getStats(), client.protocol.getSolvency(),
    ]);
    expect(vault.maturity).toBeGreaterThan(0);
    expect(market.maturity).toBeGreaterThan(0);
    expect(solvency.backing.raw).toBeGreaterThanOrEqual(0n);
  });
});
