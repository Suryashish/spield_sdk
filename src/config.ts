import { SpieldConfigurationError } from './errors';
import { validateSeriesConfig } from './registry';
/**
 * Network and series configuration.
 *
 * A **network** is where you connect (RPC, Horizon, passphrase). A **series** is one Spield
 * deployment with a fixed maturity: its own SR/PT/YT/market contracts for a Blend USDC series, or
 * its own series/market contracts for a USTRY series. Series are short-lived (weeks), so the SDK
 * ships a registry of every known Testnet series and lets you choose one by id.
 */

export type SpieldNetworkKey = 'testnet' | 'custom';

export type SpieldNetwork = {
  key: SpieldNetworkKey;
  networkName: 'TESTNET' | string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerUrl: string;
};

export const STELLAR_NETWORK_PASSPHRASES = {
  PUBLIC: 'Public Global Stellar Network ; September 2015',
  TESTNET: 'Test SDF Network ; September 2015',
} as const;

/** Stellar Testnet. The SDK ships Testnet series only. */
export const testnet = (): SpieldNetwork => ({
  key: 'testnet',
  networkName: 'TESTNET',
  networkPassphrase: STELLAR_NETWORK_PASSPHRASES.TESTNET,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  explorerUrl: 'https://stellar.expert/explorer/testnet',
});

/** Point the SDK at another RPC/Horizon (a local quickstart, a private RPC provider). */
export const customNetwork = (network: Omit<SpieldNetwork, 'key'> & { key?: SpieldNetworkKey }): SpieldNetwork => {
  for (const field of ['rpcUrl', 'horizonUrl'] as const) {
    try {
      new URL(network?.[field]);
    } catch {
      throw new SpieldConfigurationError(`customNetwork: ${field} must be a full URL (https://...), got ${JSON.stringify(network?.[field])}.`);
    }
  }
  if (!network.networkPassphrase) throw new SpieldConfigurationError('customNetwork: networkPassphrase is required.');
  return { key: 'custom', ...network };
};

export type SeriesSource = 'blend' | 'ustry';

type SeriesBase = {
  /** Stable identifier you pass to `client.series(id)`, e.g. `testnet-blend-3`. */
  id: string;
  /** Display name, e.g. `Blend USDC Series 3`. */
  name: string;
  /** Maturity as a unix timestamp in seconds. */
  expiry: number;
  /** Every Spield token uses 7 decimals. */
  decimals?: number;
};

/** A Blend-backed USDC series: USDC → SR (Blend share) → PT + YT, with a PT/SR market and a fixed-rate vault. */
export type BlendSeriesConfig = SeriesBase & {
  source: 'blend';
  contracts: {
    /** Standardized Return share token over the strategy. */
    sr: string;
    /** Blend adapter behind SR. */
    strategy: string;
    /** PT/YT engine. This contract is also the YT token (SEP-41). */
    yieldEngine: string;
    /** PT/SR market. */
    market: string;
    /** Fixed-rate vault. */
    vault: string;
    /** One-transaction USDC routes. */
    router: string;
    /** Principal Token Stellar Asset Contract. */
    pt: string;
    /** The series' USDC SAC. */
    usdc: string;
  };
  /** PT is a classic asset; a wallet needs this trustline before it can hold PT. */
  ptAsset: { code: string; issuer: string };
};

/** A tokenized-Treasury series: USTRY → PT + YT on `spield-ustry-series`, traded on `spield-ustry-market`. */
export type UstrySeriesConfig = SeriesBase & {
  source: 'ustry';
  contracts: {
    /** `spield-ustry-series`: deposits, splits, redemptions and yield claims. */
    series: string;
    /** `spield-ustry-market`: the PT/USTRY AMM, when one is deployed for this series. */
    market?: string;
    /** SEP-40 NAV feed the series prices new deposits with. */
    oracle: string;
    /** Unsplit deposit receipt token. */
    receipt: string;
    /** Principal token (contract token, no trustline). */
    pt: string;
    /** Yield token (contract token, no trustline). */
    yt: string;
    /** The USTRY Stellar Asset Contract. */
    asset: string;
  };
  /** USTRY is a classic asset; a wallet needs this trustline to hold it. */
  assetTrustline: { code: string; issuer: string };
};

export type SeriesConfig = BlendSeriesConfig | UstrySeriesConfig;

/**
 * Every Spield series deployed on Testnet, newest maturity first.
 *
 * Expired series stay listed on purpose: holders still redeem PT, collect vault receipts and claim
 * yield through them after maturity.
 */
export const TESTNET_SERIES: readonly SeriesConfig[] = [
  {
    id: 'testnet-blend-3',
    name: 'Blend USDC Series 3',
    source: 'blend',
    expiry: 1797531293, // 2026-12-17 18:14:53 UTC
    contracts: {
      sr: 'CA2XUWALW6OZDHDNMHP2JCLTDELQN244WLGTUZJIJQ3WLTMXNKC4PT3U',
      strategy: 'CCT5QTG54ACMXJU4J25PHYRMOF4HK6FTT2M4U6FUQA5GT5BHNMEHYSIW',
      yieldEngine: 'CDRY5GIPU64OFW6EJUVCGCFU6WABE4D2HERDK4N5YIZE3IXHRPNT6NSP',
      market: 'CBAADRSGCFPOXCEUKQZ5SRZTR2EPORMLYXEUACCK7HNSCIXJN7V7B7KF',
      vault: 'CCOH7V44FYWB633BNX262MQMIS6245NG3G6H3KYE26TJJGAVWP6HATZ3',
      router: 'CAJS5QBRTHTKYWMFUKAWIEL33UJ2KTJIKPZSM3F6CBJ3TKSKLUSHGJJA',
      pt: 'CANBQ2B6I4TRCO4SA3ZHXBHG7WCQH6RU7OEKSHF66F2AJNDAWXANJLG5',
      usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
    },
    ptAsset: { code: 'SPLDPT9', issuer: 'GBP4PSKADZSW5C3XQ44ZR5CV5KHA5SFFL2IISNXM3UZAVG63DNPH4NB3' },
  },
  {
    id: 'testnet-ustry-2',
    name: 'USTRY Series 2',
    source: 'ustry',
    expiry: 1795899930, // 2026-11-28 21:05:30 UTC
    contracts: {
      series: 'CBIY37UHTXL3QJZFRL2QYWSUTCLQCEIK5JFEG4F342SN5T6LLSUWR4FJ',
      market: 'CC6LKM5HTP6DNRWXUY33WBD7VM6OHJXD3GIHPQWEWB525X6EWADFXWPA',
      oracle: 'CAGB5MUP6QXD5NLGEUULYBOFTYDLHNARI4V5OMRLST4FBS4H5KBHKPGW',
      receipt: 'CCW7Z7MFQ7HZAZ57JO73FBPGGHCR3UGGAEUN77HLRA2X2AJ6AGGDSFQ6',
      pt: 'CBBDBP64N6UCSD7ML7RC6VLERDK46PMHUBCI4JI5HGVAFEVUH66JDXL4',
      yt: 'CDUHFLLZ4OOP2RTLER5OGPJGMB7ATD2K7I7Q73C4TKHCTA4BQBAB4QCK',
      asset: 'CCUGMX7HX6CH6T4XNPALQ7HCVU37RLUNHAYNSAIALTPFHFQVIRIHALBC',
    },
    // The SAC's `name()` is `USTRY:GC3CW7ED...`, the sandbox issuer (verified on chain 2026-11-19).
    assetTrustline: { code: 'USTRY', issuer: 'GC3CW7EDYRTWQ635VDIGY6S4ZUF5L6TQ7AA4MWS7LEQDBLUSZXV7UPS4' },
  },
  {
    id: 'testnet-blend-2',
    name: 'Blend USDC Series 2',
    source: 'blend',
    expiry: 1795384166, // 2026-11-22 21:49:26 UTC
    contracts: {
      sr: 'CDL44OYHVIZQSQZOPC7P5YWCKPWYAI7LYT62RROKOSVIXFU43YOJ7IF2',
      strategy: 'CCC7C4RGNRHSIHCW4FI2FFEVA5BM5NCLKHM3TK3YA5WR4DDMLGRLJT4Q',
      yieldEngine: 'CDR4LNBYRPNCKXVMJEJ3XMSGEBRLABDSNBY5W327LT2E65MCCWFHS5ZB',
      market: 'CAFY2E5GSDNGL3UCYP7JZ2VZHVR2VHAVX5J3M7SBMA4KZUHRFHV4A74Z',
      vault: 'CAHWXX7DQKAJ733SL7U7IHDG5JHGKIW74JN23AY2WQDESQSV4BW2VBHV',
      router: 'CDHCUCFWF4C2UMWTTMSYBSS46KHDHJR64CAYKPYZJLXJDCRYOX64R4BK',
      pt: 'CCEJSM4TFAKQ4F5XCMRRRAFHT2DYAXXX5IZMK4MX4SH6M4VT5ZO75S3K',
      usdc: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU',
    },
    ptAsset: { code: 'SPLDPT5', issuer: 'GCCDH7PSRAB6SKZPKBGTJYKKUCPSR3SNI3GCCFLTHR2Z6E6ASN5EEAYX' },
  },
  {
    id: 'testnet-blend-1',
    name: 'Blend USDC Series 1',
    source: 'blend',
    expiry: 1790696291, // 2026-09-29 15:38:11 UTC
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
    ptAsset: { code: 'SPLDPT7', issuer: 'GDTM2UMJEO6LV5HE2SI56IEWNX5OAF5HV2XNZMVZEDXMMPHZUWXSSLQU' },
  },
];

/** Describe your own deployment (a fresh series, a local stack) so the client can serve it. */
export const defineSeries = <T extends SeriesConfig>(config: T): T => {
  try {
    validateSeriesConfig(config);
  } catch (e) {
    throw new SpieldConfigurationError(`defineSeries: ${(e as Error).message}.`, e);
  }
  return config;
};

/**
 * The shape the low-level Blend contract clients take: one network plus one Blend series' contracts.
 * Exported from `@spield/sdk/advanced` as `BlendDeployment`.
 */
export type SpieldNetworkConfig = SpieldNetwork & {
  contracts: BlendSeriesConfig['contracts'];
  assets: { pt: { code: string; issuer: string } };
  decimals: number;
};
export type BlendDeployment = SpieldNetworkConfig;

export const blendDeployment = (network: SpieldNetwork, series: BlendSeriesConfig): BlendDeployment => ({
  ...network,
  contracts: series.contracts,
  assets: { pt: series.ptAsset },
  decimals: series.decimals ?? 7,
});

export const explorerTx = (network: Pick<SpieldNetwork, 'explorerUrl'>, hash: string) =>
  `${network.explorerUrl}/tx/${hash}`;
