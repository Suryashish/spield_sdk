import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { ManualSigner, SpieldClient } from '../../../src';

// Live, read-only: nothing here is signed or sent.
const TIMEOUT = 120_000;
// A funded Testnet account that holds USDC, PT, YT and LP in Blend Series 3 (the disposable e2e wallet).
const HOLDER = 'GBNFA2ZXVNTWC6MJNVTLPC2PR6OC6WRSJKDQ6N7CP3SLGADI66X3TJYT';
const refusing = (address: string) => new ManualSigner(address, async () => { throw new Error('read-only test'); });

describe('Testnet: bot conveniences and preview', () => {
  const spield = new SpieldClient();

  it('getAllInfo reads every series in one call', async () => {
    const { series, errors } = await spield.getAllInfo();
    expect(errors).toEqual([]);
    expect(series.map((s) => s.id)).toEqual(spield.listSeries().map((s) => s.id));
  }, TIMEOUT);

  it('preview simulates a real purchase for a funded wallet and refuses an empty one with a reason', async () => {
    const live = spield.series('testnet-blend-3');
    const ok = await live.preview('sellPt', { pt: '0.01' }, { owner: HOLDER });
    if (ok.ok) expect(ok).toMatchObject({ steps: ['sell'], signatures: 1, simulated: true });
    else expect(ok.reason).toBe('insufficient_balance'); // the wallet may have sold all its PT
    const empty = await live.preview('buyPt', { amount: '1' }, { owner: Keypair.random().publicKey() });
    expect(empty).toMatchObject({ ok: false, reason: 'insufficient_balance' });
  }, TIMEOUT);

  it('redeemMatured with nothing matured to settle does nothing', async () => {
    const result = await spield.redeemMatured({ signer: refusing(Keypair.random().publicKey()) });
    expect(result.steps).toEqual([]);
  }, TIMEOUT);
});
