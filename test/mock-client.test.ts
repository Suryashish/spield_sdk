import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../src/client';
import { testnet } from '../src/config';

describe('SpieldClient', () => {
  it('constructs all public namespaces', () => {
    const client = new SpieldClient({ network: testnet() });
    for (const ns of ['sr', 'strategy', 'yield', 'market', 'vault', 'router', 'tokens', 'portfolio', 'protocol'] as const) {
      expect(client[ns], ns).toBeTruthy();
    }
    expect(client.network.key).toBe('testnet');
  });
});
