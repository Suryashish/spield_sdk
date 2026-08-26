import { tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import { HorizonClient, type PtTrustlineStatus } from './horizon';
import type { SpieldSigner } from './signer';
import { addr, toBig, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';
import { requireV2, signerAddress } from './v2-config';

export type SrTokenKey = 'USDC' | 'SR' | 'PT' | 'YT';

export class SrTokensClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly horizon: HorizonClient,
    private readonly signer?: SpieldSigner,
  ) {}

  async getBalance(input: { token: SrTokenKey; owner: string }): Promise<TokenAmount> {
    const contracts = requireV2(this.network).contracts;
    const contract = {
      USDC: contracts.usdc,
      SR: contracts.sr,
      PT: contracts.pt,
      // The yield engine itself implements SEP-41 and is the YT token.
      YT: contracts.yieldEngine,
    }[input.token];
    try {
      const raw = await this.soroban.read(contract, 'balance', [addr(input.owner)]);
      return tokenAmount(toBig(raw), input.token, this.network.decimals);
    } catch {
      // A missing classic PT trustline makes SAC balance reads fail. Treat that as zero.
      return tokenAmount(0n, input.token, this.network.decimals);
    }
  }

  async getBalances(input: { owner: string }): Promise<Record<'usdc' | 'sr' | 'pt' | 'yt', TokenAmount>> {
    const [usdc, sr, pt, yt] = await Promise.all([
      this.getBalance({ token: 'USDC', owner: input.owner }),
      this.getBalance({ token: 'SR', owner: input.owner }),
      this.getBalance({ token: 'PT', owner: input.owner }),
      this.getBalance({ token: 'YT', owner: input.owner }),
    ]);
    return { usdc, sr, pt, yt };
  }

  getPtTrustline(input: { owner: string }): Promise<PtTrustlineStatus> {
    return this.horizon.getPtTrustline(input.owner);
  }

  /** Set up the sole v2 trustline. YT is a contract token and must not get a trustline. */
  async ensurePtTrustline(input: { owner?: string; signer?: SpieldSigner } = {}): Promise<TransactionResult | null> {
    const signer = input.signer ?? this.signer;
    const owner = input.owner ?? await signerAddress(signer);
    return this.horizon.setupPtTrustline(owner, signer);
  }
}
