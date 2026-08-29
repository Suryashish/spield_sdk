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
 * 2026-08-27 redeploy.
 */
export const testnet = (): SpieldNetworkConfig => ({
  key: 'testnet',
  networkName: 'TESTNET',
  networkPassphrase: STELLAR_NETWORK_PASSPHRASES.TESTNET,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  explorerUrl: 'https://stellar.expert/explorer/testnet',
  contracts: {
    sr: 'CCOXZUKCZGNJQYNWRLWD3TZFBQH2GNF4SKP65WAN5I63JXEKBAAT7QRX',
    strategy: 'CDTTEX3YMXXNEO7BVWHYO7G4GOJJH5RXO4423RSC25HLZF66NM6J5CSX',
    yieldEngine: 'CCL4K4ZNM2AVSJEHWX47DPOM3MCD7Z5SNJNHEIGV2ICV7CSZZL5Q6GFG',
    market: 'CD5CEGFSBMXPNJUG2HRX7LFZCJ56WF35SMPPWW3OXRR75GBRXVA5WITN',
    vault: 'CAHGFUDCMAYCGPLX5CDIIHMZZVKOKA2KL67DBHU6SQTZLDVQAYJ4AVF5',
    router: 'CCU7J3JYNSO2R3YVYNVB46ZHKRCOIBC566F6MCN5SXGSJXE7HVIWYIFN',
    pt: 'CCW4F7LXRIESZLOA6SJN7MA6FSRM7PMGTXXY7ZAQRDF3BN5M3WHELPYF',
    usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
  },
  assets: {
    pt: { code: 'SPLDPT6', issuer: 'GDGQUCGAZLMBZBF4CMNVFKVUWWM2RNRU7MYQJGYTZZW43L2QUOLXCOLL' },
  },
  decimals: 7,
});

export const customNetwork = (config: SpieldNetworkConfig): SpieldNetworkConfig => config;

export const explorerTx = (network: SpieldNetworkConfig, hash: string) =>
  `${network.explorerUrl}/tx/${hash}`;
