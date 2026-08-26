export type SpieldNetworkKey = 'testnet' | 'mainnet' | 'custom';

export type SpieldV2NetworkConfig = {
  contracts: {
    /** Standardized Return share token over the strategy. */
    sr: string;
    strategy: string;
    /** PT/YT engine. This contract is also the custom SEP-41 YT token. */
    yieldEngine: string;
    /** PT/SR market. */
    market: string;
    vault: string;
    router: string;
    /** Principal Token Stellar Asset Contract. */
    pt: string;
    usdc: string;
  };
  assets: {
    /** The only trustline required by v2. YT is a contract token, not a classic asset. */
    pt: { code: string; issuer: string };
  };
};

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
  /** Current SR-based protocol deployment. Omitted on networks where v2 is not deployed. */
  v2?: SpieldV2NetworkConfig;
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
  v2: {
    contracts: {
      sr: 'CDL44OYHVIZQSQZOPC7P5YWCKPWYAI7LYT62RROKOSVIXFU43YOJ7IF2',
      strategy: 'CCC7C4RGNRHSIHCW4FI2FFEVA5BM5NCLKHM3TK3YA5WR4DDMLGRLJT4Q',
      yieldEngine: 'CDR4LNBYRPNCKXVMJEJ3XMSGEBRLABDSNBY5W327LT2E65MCCWFHS5ZB',
      market: 'CAFY2E5GSDNGL3UCYP7JZ2VZHVR2VHAVX5J3M7SBMA4KZUHRFHV4A74Z',
      vault: 'CAHWXX7DQKAJ733SL7U7IHDG5JHGKIW74JN23AY2WQDESQSV4BW2VBHV',
      router: 'CDXTGSSWYYI3D4YIOJJ32FVWZAE3QRABSDJ2OFEESO3UMG73BV4DI6IT',
      pt: 'CCEJSM4TFAKQ4F5XCMRRRAFHT2DYAXXX5IZMK4MX4SH6M4VT5ZO75S3K',
      usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
    },
    assets: {
      pt: { code: 'SPLDPT5', issuer: 'GCCDH7PSRAB6SKZPKBGTJYKKUCPSR3SNI3GCCFLTHR2Z6E6ASN5EEAYX' },
    },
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
