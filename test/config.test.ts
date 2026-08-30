import { describe, expect, it } from 'vitest';
import { testnet } from '../src/config';
import testnetManifest from './e2e/testnet/deployment-manifest.json';

describe('network config', () => {
  it('ships verified testnet defaults', () => {
    const network = testnet();
    expect(network.networkName).toBe('TESTNET');
    expect(network.rpcUrl).toBe('https://soroban-testnet.stellar.org');
    expect(network.contracts.sr).toBe('CDYAM3NGY5I3SUGPCDQUS25MGCIWT2YOBDSWYT6SJNIPN6A6OOUSSCZY');
    expect(network.decimals).toBe(7);
  });

  it('matches the checked-in Testnet deployment manifest', () => {
    expect(testnet()).toEqual(testnetManifest);
  });
});
