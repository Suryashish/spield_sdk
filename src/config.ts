export type SpieldNetworkKey = 'testnet' | 'custom';

export type SpieldNetworkConfig = {
  key: SpieldNetworkKey;
  networkName: 'TESTNET' | string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerUrl: string;
  contracts: {
    /** Standardized Return share token over the strategy. */
    sr: string;
    /** Blend adapter behind SR. */
    strategy: string;
    /** PT/YT engine. This contract is also the custom SEP-41 YT token. */
    yieldEngine: string;
    /** PT/SR market. */
    market: string;
    /** Fixed-rate vault. */
    vault: string;
    /** One-transaction USDC routes. */
    router: string;
    /** Principal Token Stellar Asset Contract. */
    pt: string;
    usdc: string;
  };
  assets: {
    /** The only trustline the protocol requires. YT is a contract token, not a classic asset. */
    pt: { code: string; issuer: string };
  };
  decimals: number;
};

export const STELLAR_NETWORK_PASSPHRASES = {
  PUBLIC: 'Public Global Stellar Network ; September 2015',
  TESTNET: 'Test SDF Network ; September 2015',
} as const;

/**
 * The live Spield Testnet deployment, tracking `deploy_sr_testnet.state` as of the
 * **2026-08-30 redeploy**.
 *
 * That deployment carries the whole `FINAL_CHECK.md` round, and two of the fixes change behaviour
 * an SDK consumer can observe:
 *
 * * **V2-01** — the market now prices every value-moving trade on a SYNCHRONIZED index
 *   (`yieldEngine.py_index_current`). The `quote*` views still read the stored rate and can
 *   therefore slightly OVER-state a sale, so size `minOut` from a simulation of the real entry
 *   point rather than from a quote. See `USAGE.md`.
 * * **V2-03** — the router no longer refuses to trade while a stray token balance rests on it, so
 *   a stranger's dust can no longer deny every route.
 *
 * New read-only surface: `sr.realizableRate()`, `strategy.claimableEmissions()`.
 */
export const testnet = (): SpieldNetworkConfig => ({
  key: 'testnet',
  networkName: 'TESTNET',
  networkPassphrase: STELLAR_NETWORK_PASSPHRASES.TESTNET,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  explorerUrl: 'https://stellar.expert/explorer/testnet',
  contracts: {
    sr: 'CDYAM3NGY5I3SUGPCDQUS25MGCIWT2YOBDSWYT6SJNIPN6A6OOUSSCZY',
    strategy: 'CDPNSWSBVBRF52SED6UD7T2VQH6XODLEHXSCFTZHQP73SNYTKIHP5R2B',
    yieldEngine: 'CDS2Q6L3QCUK4KX633M7QH53GC76EVOUAK7WJ54T3AP3J6IGXIM3LURD',
    market: 'CBL7Z3BONITNSWO7NJLT67464HLVVQF5G3REI3XT6KUCK7YNHPICJX5A',
    vault: 'CDKV7Z7FF3DA57LSO2JA6GFKAIDDIDMZD5XWCMV7G5I3E4ZA3NN2NMH7',
    router: 'CDP3VUYH3GEGNOF4XUHKMP5GBTH3SBCL5R3GM5ZTVQAGV7FOAPAQJTGE',
    pt: 'CB3T6FOMAH77Z2FMSA2IEVLQEIYOQRRFP7JMJMJGMUCO6HGOOZJZJ7OC',
    usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
  },
  assets: {
    pt: { code: 'SPLDPT7', issuer: 'GDTM2UMJEO6LV5HE2SI56IEWNX5OAF5HV2XNZMVZEDXMMPHZUWXSSLQU' },
  },
  decimals: 7,
});

export const customNetwork = (config: SpieldNetworkConfig): SpieldNetworkConfig => config;

export const explorerTx = (network: SpieldNetworkConfig, hash: string) =>
  `${network.explorerUrl}/tx/${hash}`;
