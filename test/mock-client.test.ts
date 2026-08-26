import { describe, expect, it } from 'vitest';
import { SpieldClient } from '../src/client';
import { testnet } from '../src/config';

describe('SpieldClient', () => {
  it('constructs all public namespaces', () => {
    const client = new SpieldClient({ network: testnet() });
    expect(client.vault).toBeTruthy();
    expect(client.wrapper).toBeTruthy();
    expect(client.market).toBeTruthy();
    expect(client.tokens).toBeTruthy();
    expect(client.portfolio).toBeTruthy();
    expect(client.protocol).toBeTruthy();
    expect(client.v2).toBeTruthy();
    expect(client.current).toBe(client.v2);
    expect(client.v2.sr).toBeTruthy();
    expect(client.v2.yield).toBeTruthy();
    expect(client.v2.router).toBeTruthy();
  });
});
