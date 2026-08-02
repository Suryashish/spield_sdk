import { tokenAmount } from './amount';
import type { SpieldNetworkConfig } from './config';
import { HorizonClient, type TrustlineStatus } from './horizon';
import type { SpieldSigner } from './signer';
import { addr, toBig, type SorobanClient } from './soroban';
import type { TokenAmount, TransactionResult } from './types';

export type TokenKey = 'USDC' | 'PT' | 'YT';

export class TokensClient {
  constructor(
    private readonly network: SpieldNetworkConfig,
    private readonly soroban: SorobanClient,
    private readonly horizon: HorizonClient,
    private readonly signer?: SpieldSigner,
  ) {}

  async getBalance(input: { token: TokenKey; owner: string }): Promise<TokenAmount> {
    const contract = {
      USDC: this.network.contracts.usdc,
      PT: this.network.contracts.pt,
      YT: this.network.contracts.yt,
    }[input.token];
    try {
      const raw = await this.soroban.read<unknown>(contract, 'balance', [addr(input.owner)]);
      return tokenAmount(toBig(raw), input.token, this.network.decimals);
    } catch {
      return tokenAmount(0n, input.token, this.network.decimals);
    }
  }

  async getBalances(input: { owner: string }): Promise<Record<'usdc' | 'pt' | 'yt', TokenAmount>> {
    const [usdc, pt, yt] = await Promise.all([
      this.getBalance({ owner: input.owner, token: 'USDC' }),
      this.getBalance({ owner: input.owner, token: 'PT' }),
      this.getBalance({ owner: input.owner, token: 'YT' }),
    ]);
    return { usdc, pt, yt };
  }

  getTrustlines(input: { owner: string }): Promise<TrustlineStatus> {
    return this.horizon.getTrustlines(input.owner);
  }

  async ensurePtYtTrustlines(input: { owner?: string; signer?: SpieldSigner } = {}): Promise<TransactionResult | null> {
    const signer = input.signer ?? this.signer;
    const owner = input.owner ?? (await signer?.getAddress());
    if (!owner) throw new Error('An owner or signer is required to setup trustlines.');
    return this.horizon.setupTrustlines(owner, signer);
  }
}
