import type { SpieldNetworkConfig } from './config';
import type { SpieldSigner } from './signer';

export type SpieldClientOptions = {
  network?: SpieldNetworkConfig;
  signer?: SpieldSigner;
  simulationSource?: string;
  /** Maximum time to wait for Soroban RPC to index a submitted transaction. Defaults to 120 seconds. */
  confirmationTimeoutMs?: number;
  /** Delay between confirmation polls. Defaults to 1 second. */
  confirmationPollIntervalMs?: number;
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
