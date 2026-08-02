import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { customNetwork, type SpieldNetworkConfig } from '../../src/config';

export const localManifestPath = () => process.env.SPIELD_E2E_DEPLOYMENT_MANIFEST;

export async function loadLocalNetwork(): Promise<SpieldNetworkConfig> {
  const path = localManifestPath();
  if (!path) throw new Error('Set SPIELD_E2E_DEPLOYMENT_MANIFEST to a local deployed Spield network JSON file.');
  const parsed = JSON.parse(await readFile(resolve(path), 'utf8')) as SpieldNetworkConfig;
  return customNetwork(parsed);
}
