import type { SpieldNetworkConfig } from './config';
import type { SpieldSigner } from './signer';

export type SpieldClientOptions = {
  network?: SpieldNetworkConfig;
  signer?: SpieldSigner;
  simulationSource?: string;
};

export type CallOptions = {
  signer?: SpieldSigner;
};

export type TransactionResult = {
  hash: string;
  status: 'success';
  explorerUrl: string;
};

export type TokenSymbol = 'USDC' | 'PT' | 'YT' | string;

export type TokenAmount = {
  raw: bigint;
  formatted: string;
  decimals: number;
  symbol: TokenSymbol;
};
