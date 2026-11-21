import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { BlendSeriesConfig, SpieldNetwork } from '../../src/config';

export const localManifestPath = () => process.env.SPIELD_E2E_DEPLOYMENT_MANIFEST;

/** A manifest written by `scripts/create-e2e-manifest.mjs`. */
export type LocalManifest = { network: SpieldNetwork; series: BlendSeriesConfig };

export async function loadLocalManifest(): Promise<LocalManifest> {
  const path = localManifestPath();
  if (!path) throw new Error('Set SPIELD_E2E_DEPLOYMENT_MANIFEST to a manifest from scripts/create-e2e-manifest.mjs.');
  return JSON.parse(await readFile(resolve(path), 'utf8')) as LocalManifest;
}
