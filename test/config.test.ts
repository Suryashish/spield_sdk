import { describe, expect, it } from 'vitest';
import { testnet } from '../src/config';
import testnetManifest from './e2e/testnet/deployment-manifest.json';

describe('network config', () => {
  it('ships verified testnet defaults', () => {
    const network = testnet();
    expect(network.networkName).toBe('TESTNET');
    expect(network.rpcUrl).toBe('https://soroban-testnet.stellar.org');
    expect(network.contracts.sr).toBe('CCOXZUKCZGNJQYNWRLWD3TZFBQH2GNF4SKP65WAN5I63JXEKBAAT7QRX');
    expect(network.decimals).toBe(7);
  });

  it('matches the checked-in Testnet deployment manifest', () => {
    expect(testnet()).toEqual(testnetManifest);
  });
});
