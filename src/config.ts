import { SpieldConfigurationError } from './errors';
import { validateSeriesConfig } from './registry';
/**
 * Network and series configuration.
 *
 * A **network** is where you connect (RPC, Horizon, passphrase). A **series** is one Spield
 * deployment with a fixed maturity: its own SR/PT/YT/market contracts for a Blend USDC series, or
 * its own series/market contracts for a USTRY series. Series are short-lived (weeks), so the SDK
 * ships a list of every known series per network (`TESTNET_SERIES`, `MAINNET_SERIES`) and lets you
 * choose one by id.
 */

export type SpieldNetworkKey = 'testnet' | 'mainnet' | 'custom';

export type SpieldNetwork = {
  key: SpieldNetworkKey;
  networkName: 'TESTNET' | 'PUBLIC' | string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  explorerUrl: string;
};

export const STELLAR_NETWORK_PASSPHRASES = {
  PUBLIC: 'Public Global Stellar Network ; September 2015',
  TESTNET: 'Test SDF Network ; September 2015',
} as const;

/** Override the endpoints of a built-in network, e.g. your own RPC provider. */
export type NetworkEndpoints = { rpcUrl?: string; horizonUrl?: string };

/** Stellar Testnet. */
export const testnet = (endpoints: NetworkEndpoints = {}): SpieldNetwork => ({
  key: 'testnet',
  networkName: 'TESTNET',
  networkPassphrase: STELLAR_NETWORK_PASSPHRASES.TESTNET,
  rpcUrl: checkedUrl('testnet', 'rpcUrl', endpoints.rpcUrl) ?? 'https://soroban-testnet.stellar.org',
  horizonUrl: checkedUrl('testnet', 'horizonUrl', endpoints.horizonUrl) ?? 'https://horizon-testnet.stellar.org',
  explorerUrl: 'https://stellar.expert/explorer/testnet',
});

/**
 * The public RPC `mainnet()` uses unless you pass your own. SDF runs no public mainnet RPC; this is
 * a free community endpoint with browser CORS. For production traffic, pass a provider you have an
 * agreement with: `mainnet({ rpcUrl })` (see https://developers.stellar.org/docs/data/apis/rpc/providers).
 */
export const DEFAULT_MAINNET_RPC_URL = 'https://mainnet.sorobanrpc.com';

/** Stellar mainnet (the Public Global Stellar Network). Real funds: every write spends real XLM. */
export const mainnet = (endpoints: NetworkEndpoints = {}): SpieldNetwork => ({
  key: 'mainnet',
  networkName: 'PUBLIC',
  networkPassphrase: STELLAR_NETWORK_PASSPHRASES.PUBLIC,
  rpcUrl: checkedUrl('mainnet', 'rpcUrl', endpoints.rpcUrl) ?? DEFAULT_MAINNET_RPC_URL,
  horizonUrl: checkedUrl('mainnet', 'horizonUrl', endpoints.horizonUrl) ?? 'https://horizon.stellar.org',
  explorerUrl: 'https://stellar.expert/explorer/public',
});

function checkedUrl(fn: string, field: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    new URL(value);
  } catch {
    throw new SpieldConfigurationError(`${fn}: ${field} must be a full URL (https://...), got ${JSON.stringify(value)}.`);
  }
  return value;
}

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

/** The built-in network a passphrase belongs to, or `undefined` for any other network. */
export const builtInNetworkKey = (networkPassphrase: string): 'testnet' | 'mainnet' | undefined =>
  networkPassphrase === STELLAR_NETWORK_PASSPHRASES.TESTNET
    ? 'testnet'
    : networkPassphrase === STELLAR_NETWORK_PASSPHRASES.PUBLIC
      ? 'mainnet'
      : undefined;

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

/**
 * Every Spield series deployed on Stellar mainnet, newest maturity first.
 *
 * Live: `mainnet-blend-4` (60 days, launched 2026-11-30), and from 2026-11-27 `mainnet-ustry-2`
 * (60 days), `mainnet-ustry-1` (30 days) and `mainnet-blend-3` (30 days). Blend Series 1 and 2 have
 * matured and serve exits only: redeem PT,
 * claim yield and redeem fixed-rate vault receipts. LP withdrawal is in `@spield/sdk/advanced`
 * (`SrMarketClient`).
 *
 * A series launched later is added by the signed hosted list (`MAINNET_REGISTRY_URL`) without an
 * SDK release. Blend Series 1 and 2 both use the PT code `SPLDPT` under different issuers, and
 * Series 3 and 4 use `SPLDPT3` and `SPLDPT4`: always compare `code:issuer`, never the code alone. Mainnet USTRY is
 * Etherfuse's `USTRY:GCRYUGD5…`, priced by RedStone's SEP-40 feed.
 */
export const MAINNET_SERIES: readonly SeriesConfig[] = [
  {
    id: 'mainnet-blend-4',
    name: 'Blend USDC Series 4',
    source: 'blend',
    expiry: 1801246835, // 2027-01-29 18:20:35 UTC (60-day term)
    contracts: {
      sr: 'CC6JYHXTKPH6K4NO2RG7DDQHGHJ5HTNXUFGA2X2T6SI5T3F5ABKJHEIO',
      strategy: 'CDRUNTUZS6X3DZDPSQAMQNNMW3WN3ITPDCMMT2645YRZYUI6AC2PWRE6',
      yieldEngine: 'CAL4EGYMVJ45ODTTFQIGGLAMFQ5OF6YLCNKOKMEGHC5N7KWR6AGDBMTK',
      market: 'CD5PCNVOWJPXHDCCV5EG2YUUMGQW5QCQNASHPX5SVUPJJ6GQNVKCW3P2',
      vault: 'CBJJJMYDUXH7V6CNJ5VDNSCZO4TLCRDKLRKAZMKC4YOCZZU47NARVCQU',
      router: 'CDGSRLSAA4LB4HG4OZCGRBJW6MC3MNJTFVTXL7TTFWM67CAXR2OSVT43',
      pt: 'CCQPF4AKZOEFMN373OLZNRMQFOBTFSNMLU2KVU5BTMGDONGSEGQUYOJP',
      usdc: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    },
    ptAsset: { code: 'SPLDPT4', issuer: 'GD5JEQX3M54O6ASPXXJ5W5T6ER3LBWTDXVNWJGYKP2PUBIKZ3JGZTDY6' },
  },
  {
    id: 'mainnet-ustry-2',
    name: 'USTRY Series 2',
    source: 'ustry',
    expiry: 1800985911, // 2027-01-26 17:51:51 UTC (60-day term)
    contracts: {
      series: 'CABEXGWJKJIGOLZVEUIY5PCDFQJMAHGQHK3E3B37PJDVGCPED6NYQVZK',
      market: 'CCZVKHKUHHRTAGD6CF5ZSTXNVE657RNUBYXZ5B76S473RIT454EBFCAN',
      oracle: 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF',
      receipt: 'CCDZ4EYDLRO7QJ2RX6WXGX6RZYJ3XYITFXWGWQL37FJNFVB6ACOA45VA',
      pt: 'CCVL3RJFARKHQJ4RJYFTDVKP4DY3UAJ5A5OIVZDAUDFK2V3OSGRTLFSB',
      yt: 'CCU5B3HFFW2X43DRVTNFCPMYQAONLP2KEG3CJZ7O4RZI7RRR2KHUKQZE',
      asset: 'CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR',
    },
    assetTrustline: { code: 'USTRY', issuer: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC' },
  },
  {
    id: 'mainnet-ustry-1',
    name: 'USTRY Series 1',
    source: 'ustry',
    expiry: 1798393776, // 2026-12-27 17:49:36 UTC (30-day term)
    contracts: {
      series: 'CDJRQ3V27HTSNTRJYRUKAPO5HDYLKCQVHBGQYJ5MOSXSZBYE2ZDHUX4D',
      market: 'CBJ34RNSDLZHKTSLMLJ3WLG5R3PZ5U353PWAXK7SVILNDO64PQ5CCTML',
      oracle: 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF',
      receipt: 'CAPA4FAVOO2A4IZMXB7BZGKLPEFVCBNYF4WFIVPNTNVKCHQVPGL7WH6W',
      pt: 'CCT4HFARRXRRPDF4JJOCJM2Q7MCRJBV4CIDBCNKEQNBNKTA77FV5BKNE',
      yt: 'CASUKGHYC4AZSUOKUKYNRSRVMUG26SIYYZG5QQTUHHXE2K2X5RMAT6FP',
      asset: 'CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR',
    },
    assetTrustline: { code: 'USTRY', issuer: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC' },
  },
  {
    id: 'mainnet-blend-3',
    name: 'Blend USDC Series 3',
    source: 'blend',
    expiry: 1798393289, // 2026-12-27 17:41:29 UTC (30-day term)
    contracts: {
      sr: 'CDAYFUITKOEVBHBRFOVEVFARYBNW3DRUS2WVKUD25ATQ4MZKNBFMEUTD',
      strategy: 'CA5O6ZTY4DN5FSQ3HOZCTHSS35DU3NTVJIGNTGIGQXR5ZZ2ZWTX2IORP',
      yieldEngine: 'CD3KTKCMQ6OZ6H7T66TDUGCFJZJQMPQFB7ESZGX6ULJONXDFOGUXF2ZR',
      market: 'CCPZ64XUKZ43PE2ZYKZTNU6C22NTOYAXEG5C2X277LOXNUAX4MNJO4HM',
      vault: 'CDIBJVASMQJJG6QE4FZO6GWPKRQPYIXCA2MBTBLW6OS7EC5DXNMWVGED',
      router: 'CCQKAYTRIKB6FUI5FLVZZ3SD3ZNFNSWUKLGL2YVODJPOSS2KJFG5XGPJ',
      pt: 'CDYL4VN6ZCBOTAOZV4IV2ZMNADY4RKKRCIIVSLS56SWU4Y5Q6RY6Q23P',
      usdc: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    },
    ptAsset: { code: 'SPLDPT3', issuer: 'GDGTA5KJEWWLI6DR746WOMMCL7L76F5AAKFYG5YIYQ7VPY5WOB4CIOL2' },
  },
  {
    id: 'mainnet-blend-2',
    name: 'Blend USDC Series 2',
    source: 'blend',
    expiry: 1793056349, // 2026-10-26 23:12:29 UTC
    contracts: {
      sr: 'CDTAPBUE2JWXT4F3PTAFQRYTLC6IF4K736ISGIFNLJQBC7AWAHPU6HWM',
      strategy: 'CDD2HYLUHT2HWI2L2ZMYM4NYPFDZMYDDMYH2V6ZOE32G6KFZMQKKKA24',
      yieldEngine: 'CAALMLLE4COVQE33RTZOKKFJ3FYEAOONOAGKOUST26P23FE4HX5Q7XZB',
      market: 'CC7UQOKGYQLYZY4RALIAPBA4IH2TOMEJENQ6OWWIOSTTUDRZ5VYUERIW',
      vault: 'CA6TSYNLREIBJP37MD6LUPXKXHC6WB5ZK6YD3PTCQUDZ7XDJUD7AN66C',
      router: 'CASPAY3DKWQQSZORJVEF44576OK3DODYOZQ74R4NLZT2YTVBNTO7RQNW',
      pt: 'CALAMDCCXSBWPJWOKUH6CHVVQMBPLJBUU4GVPETHY2FLNZGXFI2FNYUB',
      usdc: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    },
    ptAsset: { code: 'SPLDPT', issuer: 'GBBRKYFRHSDUQ3YQRIFR42GZ4OKFMVKCZN7JYFPESVNSRU3WEE4JPI7Q' },
  },
  {
    id: 'mainnet-blend-1',
    name: 'Blend USDC Series 1',
    source: 'blend',
    expiry: 1790809749, // 2026-09-30 23:09:09 UTC
    contracts: {
      sr: 'CCOZ2JGQAPLUOG5RVU3TLPGSS7WA356BWCOEWFBJU44DKHDRZTQPABBS',
      strategy: 'CAJKHGY3J2XSZHI3TFDFMXJ2GDFFUPUPPTUOP6UOBHSY6FW66J6YYBP7',
      yieldEngine: 'CDILIYN4IXUL5H7PJ4TW3GLZ2U6LIZYX35SNN4BGYZWPIXFLJZEFMRLP',
      market: 'CDRQJ7EYKTJV3W4BE2U4HIAWSVZB675MHTCBDGCXMKVR5VCURMNSEZ7O',
      vault: 'CDNRQ4YLW4RA4LB4J4M5S3X4SEXXR3Z6TR7336VKOG3FPX3PBFAMVZ6P',
      router: 'CB7O72TTK7OISNS53HXTLCZ2EAY2F5KKYBPGI7ADSIX5KMPGVVDXAALN',
      pt: 'CBGA2TFTSF236VYPI5TVYQ2Z53DKD6LQHIR5DCGKSNIUJ4NAPNBI6VJM',
      usdc: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    },
    ptAsset: { code: 'SPLDPT', issuer: 'GDNSUOHJIWYXX6HC6ZVDJNLSIBLZMLJYBG7NAN2CRUSXOG4FIDAOH5KN' },
  },
];

/** The series the SDK ships for a network passphrase: Testnet, mainnet, or none for any other network. */
export const builtInSeries = (networkPassphrase: string): readonly SeriesConfig[] => {
  const key = builtInNetworkKey(networkPassphrase);
  return key === 'testnet' ? TESTNET_SERIES : key === 'mainnet' ? MAINNET_SERIES : [];
};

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
