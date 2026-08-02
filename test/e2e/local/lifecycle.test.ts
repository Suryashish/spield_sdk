import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { localManifestPath, loadLocalNetwork } from '../fixture';

const enabled = Boolean(localManifestPath());

describe.skipIf(!enabled)('local deployed Spield lifecycle', () => {
  it('reads every protocol namespace from the deployment manifest', async () => {
    const client = new SpieldClient({ network: await loadLocalNetwork() });
    const [vault, market, solvency, paused] = await Promise.all([
      client.vault.getStats(), client.market.getStats(), client.protocol.getSolvency(), client.protocol.isPaused(),
    ]);
    expect(vault.maturity).toBeGreaterThan(0);
    expect(market.maturity).toBeGreaterThan(0);
    expect(solvency.backing.raw).toBeGreaterThanOrEqual(0n);
    expect(typeof paused).toBe('boolean');
  });
});
