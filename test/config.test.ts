import { describe, expect, it } from 'vitest';
import { TESTNET_SERIES, blendDeployment, testnet, type BlendSeriesConfig } from '../src/config';
import testnetManifest from './e2e/testnet/deployment-manifest.json';

describe('network config', () => {
  it('ships verified testnet defaults', () => {
    const network = testnet();
    expect(network.networkName).toBe('TESTNET');
    expect(network.rpcUrl).toBe('https://soroban-testnet.stellar.org');
  });

  it('builds the low-level deployment shape from a Blend series', () => {
    const series = TESTNET_SERIES.find((s) => s.id === 'testnet-blend-1') as BlendSeriesConfig;
    const deployment = blendDeployment(testnet(), series);
    expect(deployment.contracts.sr).toBe('CDYAM3NGY5I3SUGPCDQUS25MGCIWT2YOBDSWYT6SJNIPN6A6OOUSSCZY');
    expect(deployment.decimals).toBe(7);
  });

  it('keeps the checked-in Testnet deployment manifest equal to Blend series 1', () => {
    const series = TESTNET_SERIES.find((s) => s.id === 'testnet-blend-1') as BlendSeriesConfig;
    expect(blendDeployment(testnet(), series)).toEqual(testnetManifest);
  });
});
