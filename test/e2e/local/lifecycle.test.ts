import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../../../src/client';
import { loadLocalManifest, localManifestPath } from '../fixture';

const enabled = Boolean(localManifestPath());

describe.skipIf(!enabled)('local deployed Spield lifecycle', () => {
  it('serves a manifest series through the curated API', async () => {
    const { network, series } = await loadLocalManifest();
    const spield = new SpieldClient({ network, series: [series] });
    expect(spield.listSeries().map((s) => s.id)).toEqual([series.id]);
    const handle = spield.series(series.id);
    const info = await handle.getInfo();
    expect(info.expiry).toBe(series.expiry);
    expect(info.tvl.raw).toBeGreaterThanOrEqual(0n);
    expect(typeof info.paused).toBe('boolean');
    const position = await handle.getPosition({ owner: 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI' });
    expect(position.seriesId).toBe(series.id);
  });
});
