import { testnet } from './config';
import { HorizonClient } from './horizon';
import { MarketClient } from './market';
import { PortfolioClient } from './portfolio';
import { ProtocolClient } from './protocol';
import { DEFAULT_SIMULATION_SOURCE, SorobanClient } from './soroban';
import { TokensClient } from './tokens';
import type { SpieldClientOptions } from './types';
import { VaultClient } from './vault';
import { WrapperClient } from './wrapper';

export class SpieldClient {
  readonly network;
  readonly vault: VaultClient;
  readonly wrapper: WrapperClient;
  readonly market: MarketClient;
  readonly tokens: TokensClient;
  readonly portfolio: PortfolioClient;
  readonly protocol: ProtocolClient;

  constructor(options: SpieldClientOptions = {}) {
    this.network = options.network ?? testnet();
    const soroban = new SorobanClient({
      network: this.network,
      signer: options.signer,
      simulationSource: options.simulationSource ?? DEFAULT_SIMULATION_SOURCE,
    });
    const horizon = new HorizonClient(this.network);

    this.vault = new VaultClient(this.network, soroban, options.signer);
    this.wrapper = new WrapperClient(this.network, soroban, options.signer);
    this.market = new MarketClient(this.network, soroban, options.signer);
    this.tokens = new TokensClient(this.network, soroban, horizon, options.signer);
    this.portfolio = new PortfolioClient(this.tokens, this.wrapper, this.vault, this.market, this.network.decimals);
    this.protocol = new ProtocolClient(this.wrapper);
  }
}
