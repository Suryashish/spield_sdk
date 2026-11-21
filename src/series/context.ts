import type { SeriesConfig, SpieldNetwork } from '../config';
import type { SpieldSigner } from '../signer';
import type { SeriesAsset, SeriesSummary } from './types';

/** Everything a series handle needs from the client that created it. */
export type SeriesContext = {
  network: SpieldNetwork;
  signer?: SpieldSigner;
  simulationSource: string;
  confirmationTimeoutMs?: number;
  confirmationPollIntervalMs?: number;
  rpcTimeoutMs?: number;
  inclusionFee?: number | 'auto';
  maxInclusionFee?: number;
  rpcConcurrency?: number;
};

export const seriesAsset = (config: SeriesConfig): SeriesAsset => (config.source === 'blend' ? 'USDC' : 'USTRY');

export const summarize = (config: SeriesConfig, nowSecs = Math.floor(Date.now() / 1000)): SeriesSummary => {
  const matured = nowSecs >= config.expiry;
  return {
    id: config.id,
    name: config.name,
    source: config.source,
    asset: seriesAsset(config),
    expiry: config.expiry,
    maturityDate: new Date(config.expiry * 1000),
    status: matured ? 'matured' : 'live',
    daysToMaturity: matured ? 0 : Math.ceil((config.expiry - nowSecs) / 86_400),
  };
};
