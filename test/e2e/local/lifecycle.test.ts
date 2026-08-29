import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { localManifestPath, loadLocalNetwork } from '../fixture';

const enabled = Boolean(localManifestPath());

describe.skipIf(!enabled)('local deployed Spield lifecycle', () => {
  it('reads every protocol namespace from the deployment manifest', async () => {
    const client = new SpieldClient({ network: await loadLocalNetwork() });
    const [sr, vault, market, engine, solvency] = await Promise.all([
      client.sr.getState(),
      client.vault.getStats(),
      client.market.getStats(),
      client.yield.getState(),
      client.protocol.getSolvency(),
    ]);
    expect(sr.exchangeRate).toBeGreaterThan(0n);
    expect(typeof sr.paused).toBe('boolean');
    expect(vault.maturity).toBeGreaterThan(0);
    // The engine, market and vault must all agree on one series expiry.
    expect(market.expiry).toBe(engine.expiry);
    expect(vault.maturity).toBe(engine.expiry);
    expect(solvency.held.raw).toBeGreaterThanOrEqual(0n);
  });
});
