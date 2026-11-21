import { Asset, BASE_FEE, Horizon, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { STELLAR_NETWORK_PASSPHRASES, explorerTx, type SpieldNetwork } from './config';
import { SpieldRpcError, SpieldSignerError } from './errors';
import type { SpieldSigner } from './signer';
import { signWith } from './soroban';
import type { TransactionResult } from './types';

export type ClassicAsset = { code: string; issuer: string };

const servers = new Map<string, Horizon.Server>();
const horizonFor = (network: Pick<SpieldNetwork, 'horizonUrl'>) => {
  let server = servers.get(network.horizonUrl);
  if (!server) {
    server = new Horizon.Server(network.horizonUrl, { allowHttp: network.horizonUrl.startsWith('http://') });
    servers.set(network.horizonUrl, server);
  }
  return server;
};

/**
 * Fee per operation for a classic transaction: the 90th percentile Horizon reports was charged
 * recently, at least the 100-stroop minimum and at most 0.01 XLM. Never throws.
 */
export const classicFee = async (server: Horizon.Server): Promise<string> => {
  try {
    const stats = await server.feeStats();
    const p90 = Number(stats.fee_charged?.p90);
    if (Number.isFinite(p90) && p90 > 0) return String(Math.min(100_000, Math.max(Number(BASE_FEE), Math.ceil(p90))));
  } catch {
    // fall through to a small fixed fee
  }
  return '1000';
};

const isNotFound = (err: unknown) =>
  (err as { response?: { status?: number } })?.response?.status === 404 || (err as { name?: string })?.name === 'NotFoundError';

/** Which of `assets` the account already trusts. An unfunded account trusts nothing. */
export const missingTrustlines = async (
  network: Pick<SpieldNetwork, 'horizonUrl'>,
  owner: string,
  assets: ClassicAsset[],
): Promise<ClassicAsset[]> => {
  let balances: Horizon.HorizonApi.BalanceLine[];
  try {
    balances = (await horizonFor(network).loadAccount(owner)).balances;
  } catch (err) {
    // An unfunded account trusts nothing; any other Horizon failure is an error, not a missing trustline.
    if (isNotFound(err)) return assets;
    throw new SpieldRpcError(`Could not read trustlines for ${owner} from Horizon.`, err);
  }
  return assets.filter(
    (a) => !balances.some((b) => 'asset_code' in b && b.asset_code === a.code && 'asset_issuer' in b && b.asset_issuer === a.issuer),
  );
};

/** Add every missing trustline in one transaction. Resolves to `null` when nothing was missing. */
export const ensureTrustlines = async (
  network: SpieldNetwork,
  owner: string,
  assets: ClassicAsset[],
  signer?: SpieldSigner,
): Promise<TransactionResult | null> => {
  const missing = await missingTrustlines(network, owner, assets);
  if (missing.length === 0) return null;
  if (!signer) throw new SpieldSignerError('A signer is required to add a trustline.', undefined, 'no_signer');
  let account: Awaited<ReturnType<Horizon.Server['loadAccount']>>;
  try {
    account = await horizonFor(network).loadAccount(owner);
  } catch (err) {
    throw new SpieldRpcError(
      isNotFound(err)
        ? `Account ${owner} is not funded yet, so it cannot add a trustline${network.networkPassphrase === STELLAR_NETWORK_PASSPHRASES.TESTNET ? ' (on Testnet, use Friendbot)' : ' (send it at least 1.5 XLM first)'}.`
        : `Could not load account ${owner} from Horizon.`,
      err,
      isNotFound(err) ? 'unfunded_account' : 'rpc_unavailable',
    );
  }
  const builder = new TransactionBuilder(account, { fee: await classicFee(horizonFor(network)), networkPassphrase: network.networkPassphrase });
  for (const a of missing) builder.addOperation(Operation.changeTrust({ asset: new Asset(a.code, a.issuer) }));
  const tx = builder.setTimeout(120).build();
  const { signedTxXdr } = await signWith(signer, tx.toXDR(), {
    networkPassphrase: network.networkPassphrase,
    address: owner,
  });
  const signed = TransactionBuilder.fromXDR(signedTxXdr, network.networkPassphrase);
  try {
    const result = await horizonFor(network).submitTransaction(
      signed as Parameters<Horizon.Server['submitTransaction']>[0],
    );
    return { hash: result.hash, status: 'success', explorerUrl: explorerTx(network, result.hash) };
  } catch (cause) {
    throw new SpieldRpcError('Adding the trustline failed. The account may need more XLM for the reserve.', cause, 'submit_failed');
  }
};
