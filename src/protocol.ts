import type { WrapperClient } from './wrapper';

export class ProtocolClient {
  constructor(private readonly wrapper: WrapperClient) {}

  getSolvency() {
    return this.wrapper.getSolvency();
  }

  isPaused() {
    return this.wrapper.isPaused();
  }

  getMaturity() {
    return this.wrapper.getMaturity();
  }

  getCurrentRate() {
    return this.wrapper.getCurrentRate();
  }
}
