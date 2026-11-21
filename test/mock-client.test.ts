import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../src/client';
import { testnet } from '../src/config';

describe('SpieldClient', () => {
  it('lists every registry series and serves a Blend handle without a network call', () => {
    const client = new SpieldClient({ network: testnet(), registry: false });
    expect(client.network.key).toBe('testnet');
    const ids = client.listSeries().map((s) => s.id);
    expect(ids).toContain('testnet-blend-3');
    const s = client.blendSeries('testnet-blend-3');
    expect(s.source).toBe('blend');
    expect(typeof s.fixedRate.deposit).toBe('function');
    expect(client.series('testnet-blend-3')).toBe(s);
  });
});
