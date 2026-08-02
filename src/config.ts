export type SpieldNetworkKey = 'testnet' | 'mainnet' | 'custom';

export type SpieldNetworkConfig = {
  key: SpieldNetworkKey;
  networkName: 'TESTNET' | 'PUBLIC' | string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerUrl: string;
  contracts: {
    wrapper: string;
    strategy: string;
    vault: string;
    market: string;
    pt: string;
    yt: string;
    usdc: string;
  };
  assets: {
    pt: { code: string; issuer: string };
    yt: { code: string; issuer: string };
  };
  decimals: number;
};

export const STELLAR_NETWORK_PASSPHRASES = {
  PUBLIC: 'Public Global Stellar Network ; September 2015',
  TESTNET: 'Test SDF Network ; September 2015',
} as const;

export const testnet = (): SpieldNetworkConfig => ({
  key: 'testnet',
  networkName: 'TESTNET',
  networkPassphrase: STELLAR_NETWORK_PASSPHRASES.TESTNET,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  explorerUrl: 'https://stellar.expert/explorer/testnet',
  contracts: {
    wrapper: 'CDH7ZGX7QJYIIAUW6Z6LORTLJ7VW7KR4B2INITTSUZL4O22QTMVSYIV4',
    strategy: 'CCTSIOSOVXPACHX2E4KXK4QH2CJKVFFWJHBBVLPB6X3XE3EQXKS3KYIT',
    vault: 'CDEPQKWCBW4Z7XGKPDG2GHNBQ54MOCMCF6PXJFJ5EJM4VJPP6Y4A3ECN',
    market: 'CBY7LGWONKPIRRFSK4BFHK2YLDFPYJ4SLMQJIDVKVXCQZFHYUKJXUFNU',
    pt: 'CCT4VJ32RBT2Q6UH5UH5QCCCZIRYKXYJX44IDLXUMVFUTLZDXBPBJLUW',
    yt: 'CA2QLQDSJUR6H5QNZSYURGGMZPGJI7D4WEYPXBSXWDLX7FCFZF7FD2OU',
    usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
  },
  assets: {
    pt: { code: 'SPLDPT', issuer: 'GD6OOYY52IZRHSAMA6MMAG24MCPD5UWK7HLKPTBG5X2I2L7H3FF2U6LL' },
    yt: { code: 'SPLDYT', issuer: 'GD6OOYY52IZRHSAMA6MMAG24MCPD5UWK7HLKPTBG5X2I2L7H3FF2U6LL' },
  },
  decimals: 7,
});

export const mainnetPreview = (): SpieldNetworkConfig => ({
  key: 'mainnet',
  networkName: 'PUBLIC',
  networkPassphrase: STELLAR_NETWORK_PASSPHRASES.PUBLIC,
  rpcUrl: 'https://mainnet.sorobanrpc.com',
  horizonUrl: 'https://horizon.stellar.org',
  explorerUrl: 'https://stellar.expert/explorer/public',
  contracts: {
    wrapper: 'CDLQY72EFRTNGNXT4PSINHGA4ET5CW3I6FHUSYUOL2HIWV6I55WW46WW',
    strategy: 'CCTRXF5U2P2IMANRH5B54UJGV53APU4IID2QTINFQBZZWOPB765QZVW4',
    vault: 'CDWNGJDYZ7VUYRG73WOU6PR6HCYPHO77UICJO642OWSP7LQGRRYPFLX6',
    market: 'CBTO72XLCM2HV2MW64GMGWQB57NQFDXO3BZJTW3Y5ENTXBAJQ7Z7G5FV',
    pt: 'CDDYIUGAZBSJNYAR2WYPRNHEGOFS25GPY22W7SHHQHIMTMKX5WQ25IXD',
    yt: 'CDGQLIJVMKRFTYUXOMQAG4YFUN22OKXMOT2K4JA33KDM6P2FCBZTV6CU',
    usdc: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
  },
  assets: {
    pt: { code: 'SPLDPT', issuer: 'GA4R5M7ZWOQZWIYCW246YC5WJ4QHT3H74CAUSTCEUUWIELCWI7IP3MKB' },
    yt: { code: 'SPLDYT', issuer: 'GA4R5M7ZWOQZWIYCW246YC5WJ4QHT3H74CAUSTCEUUWIELCWI7IP3MKB' },
  },
  decimals: 7,
});

export const customNetwork = (config: SpieldNetworkConfig): SpieldNetworkConfig => config;

export const explorerTx = (network: SpieldNetworkConfig, hash: string) =>
  `${network.explorerUrl}/tx/${hash}`;
