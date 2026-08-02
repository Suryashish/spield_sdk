import { describe, expect, it } from 'vitest';
import { SpieldSignerError } from '../../src/errors';
import { FreighterSigner, ManualSigner } from '../../src/signer';

const VALID_ADDRESS = 'GBNK7ZOQIZL3HM2LPY7WWJJL3C5YCOEUIJAF4UBSPIEWCEIC2HFSBVVI';

// ─── ManualSigner ─────────────────────────────────────────────────────────────

describe('ManualSigner', () => {
  it('returns the address provided at construction', async () => {
    const signer = new ManualSigner(VALID_ADDRESS, async (xdr) => ({ signedTxXdr: xdr }));
    expect(await signer.getAddress()).toBe(VALID_ADDRESS);
  });

  it('delegates signTransaction to the supplied function', async () => {
    const signFn = async (xdr: string, opts: { networkPassphrase: string; address: string }) => ({
      signedTxXdr: `signed:${xdr}`,
    });
    const signer = new ManualSigner(VALID_ADDRESS, signFn);
    const result = await signer.signTransaction('RAW_XDR', {
      networkPassphrase: 'Test SDF Network ; September 2015',
      address: VALID_ADDRESS,
    });
    expect(result.signedTxXdr).toBe('signed:RAW_XDR');
  });

  it('passes opts through to the sign function', async () => {
    const captured: { networkPassphrase?: string; address?: string } = {};
    const signer = new ManualSigner(VALID_ADDRESS, async (_xdr, opts) => {
      captured.networkPassphrase = opts.networkPassphrase;
      captured.address = opts.address;
      return { signedTxXdr: 'ok' };
    });
    await signer.signTransaction('XDR', { networkPassphrase: 'NET', address: 'ADDR' });
    expect(captured.networkPassphrase).toBe('NET');
    expect(captured.address).toBe('ADDR');
  });
});

// ─── FreighterSigner – injected API ──────────────────────────────────────────

describe('FreighterSigner – injected API', () => {
  it('returns address from an API that returns { address }', async () => {
    const api = {
      getAddress: async () => ({ address: VALID_ADDRESS }),
    };
    const signer = new FreighterSigner(api);
    expect(await signer.getAddress()).toBe(VALID_ADDRESS);
  });

  it('returns address when API returns a plain string', async () => {
    const api = {
      getAddress: async () => VALID_ADDRESS,
    };
    const signer = new FreighterSigner(api as never);
    expect(await signer.getAddress()).toBe(VALID_ADDRESS);
  });

  it('throws SpieldSignerError when getAddress is missing', async () => {
    const signer = new FreighterSigner({} as never);
    await expect(signer.getAddress()).rejects.toBeInstanceOf(SpieldSignerError);
  });

  it('throws SpieldSignerError when address is empty/undefined', async () => {
    const api = { getAddress: async () => ({ address: undefined as unknown as string }) };
    const signer = new FreighterSigner(api as never);
    await expect(signer.getAddress()).rejects.toBeInstanceOf(SpieldSignerError);
  });

  it('signs a transaction returning { signedTxXdr }', async () => {
    const api = {
      getAddress: async () => ({ address: VALID_ADDRESS }),
      signTransaction: async (_xdr: string, _opts: unknown) => ({ signedTxXdr: 'SIGNED_XDR' }),
    };
    const signer = new FreighterSigner(api);
    const result = await signer.signTransaction('RAW', {
      networkPassphrase: 'NET',
      address: VALID_ADDRESS,
    });
    expect(result.signedTxXdr).toBe('SIGNED_XDR');
  });

  it('signs a transaction when API returns a plain string', async () => {
    const api = {
      getAddress: async () => ({ address: VALID_ADDRESS }),
      signTransaction: async () => 'PLAIN_SIGNED',
    };
    const signer = new FreighterSigner(api as never);
    const result = await signer.signTransaction('RAW', { networkPassphrase: 'NET', address: VALID_ADDRESS });
    expect(result.signedTxXdr).toBe('PLAIN_SIGNED');
  });

  it('throws SpieldSignerError when signTransaction is missing', async () => {
    const signer = new FreighterSigner({} as never);
    await expect(
      signer.signTransaction('RAW', { networkPassphrase: 'NET', address: VALID_ADDRESS }),
    ).rejects.toBeInstanceOf(SpieldSignerError);
  });

  it('throws SpieldSignerError when signedTxXdr is empty/undefined', async () => {
    const api = {
      getAddress: async () => ({ address: VALID_ADDRESS }),
      signTransaction: async () => ({ signedTxXdr: undefined as unknown as string }),
    };
    const signer = new FreighterSigner(api as never);
    await expect(
      signer.signTransaction('RAW', { networkPassphrase: 'NET', address: VALID_ADDRESS }),
    ).rejects.toBeInstanceOf(SpieldSignerError);
  });
});

// ─── FreighterSigner – no injected API (requires globalThis.freighterApi) ───

describe('FreighterSigner – no API provided', () => {
  it('throws SpieldSignerError when globalThis.freighterApi is absent', async () => {
    // Ensure the global is not set
    delete (globalThis as Record<string, unknown>).freighterApi;
    const signer = new FreighterSigner();
    await expect(signer.getAddress()).rejects.toBeInstanceOf(SpieldSignerError);
  });

  it('picks up globalThis.freighterApi when no API is injected', async () => {
    (globalThis as Record<string, unknown>).freighterApi = {
      getAddress: async () => ({ address: VALID_ADDRESS }),
      signTransaction: async () => ({ signedTxXdr: 'GLOBAL_SIGNED' }),
    };
    const signer = new FreighterSigner();
    expect(await signer.getAddress()).toBe(VALID_ADDRESS);
    delete (globalThis as Record<string, unknown>).freighterApi;
  });
});
