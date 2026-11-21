import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpieldConfigurationError, SpieldSignerError } from '../../src/errors';
import { connectWallet, listWallets, pickWallet, restoreWallet } from '../../src/wallets';
import { mainnet } from '../../src/config';

const TESTNET = Networks.TESTNET;
const KEY = Keypair.random();
const ADDRESS = KEY.publicKey();
const opts = { networkPassphrase: TESTNET, address: ADDRESS };

/** A real (unsigned) Testnet transaction from ADDRESS, as the SDK would hand a wallet. */
const unsigned = () =>
  new TransactionBuilder(new Account(ADDRESS, '1'), { fee: '100', networkPassphrase: TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: '2' }))
    .setTimeout(300)
    .build()
    .toXDR();
/** What an honest wallet does: sign with the account's key for the given network. */
const signAs = (xdr: string, key = KEY, passphrase = TESTNET) => {
  const tx = TransactionBuilder.fromXDR(xdr, passphrase);
  tx.sign(key);
  return tx.toXDR();
};

// The three packaged wallets, mocked at the module boundary the SDK imports lazily.
const freighter = {
  isConnected: vi.fn(async () => ({ isConnected: true })),
  isAllowed: vi.fn(async () => ({ isAllowed: true })),
  setAllowed: vi.fn(async () => ({})),
  requestAccess: vi.fn(async () => ({ address: ADDRESS })),
  getAddress: vi.fn(async () => ({ address: ADDRESS })),
  getNetwork: vi.fn(async () => ({ network: 'TESTNET' })),
  signTransaction: vi.fn(async (xdr: string) => ({ signedTxXdr: signAs(xdr) }) as { signedTxXdr: string; error?: unknown }),
  WatchWalletChanges: class {
    watch(cb: (c: { address: string; network: string }) => void) {
      cb({ address: '', network: '' }); // Freighter's "read failed" tick: must be ignored
      cb({ address: ADDRESS, network: 'TESTNET' });
    }
    stop() {}
  },
};
const lobstr = { isConnected: vi.fn(async () => false), getPublicKey: vi.fn(async () => ADDRESS), signTransaction: vi.fn(async (xdr: string) => signAs(xdr)) };
const albedo = {
  publicKey: vi.fn(async () => ({ pubkey: ADDRESS })),
  tx: vi.fn(async (o: { xdr: string }) => ({ signed_envelope_xdr: signAs(o.xdr) })),
};
vi.mock('@stellar/freighter-api', () => freighter);
vi.mock('@lobstrco/signer-extension-api', () => ({ default: lobstr }));
vi.mock('@albedo-link/intent', () => ({ default: albedo }));

const g = globalThis as Record<string, unknown>;
const memory = new Map<string, string>();
beforeEach(() => {
  g.window = globalThis; // the wallets module runs in a browser page
  memory.clear();
  g.localStorage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
  };
  freighter.getNetwork.mockImplementation(async () => ({ network: 'TESTNET' }));
});
afterEach(() => {
  delete g.window;
  delete g.xBullSDK;
  delete g.rabet;
  delete g.hanaWallet;
  delete g.localStorage;
});

describe('wallets', () => {
  it('lists every wallet with its install state, without hanging on a silent one', async () => {
    g.xBullSDK = {};
    lobstr.isConnected.mockImplementationOnce(() => new Promise(() => undefined)); // never answers
    const started = Date.now();
    const list = await listWallets();
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(Object.fromEntries(list.map((w) => [w.id, w.installed]))).toEqual({
      freighter: true, xbull: true, lobstr: false, albedo: true, rabet: false, hana: false,
    });
    expect(list.find((w) => w.id === 'albedo')).toMatchObject({ webBased: true });
  });

  it('notices an extension that injects itself shortly after page load', async () => {
    setTimeout(() => { g.hanaWallet = { stellar: {} }; }, 150);
    const list = await listWallets();
    expect(list.find((w) => w.id === 'hana')?.installed).toBe(true);
  });

  it('connects Freighter, signs, remembers it and restores it without a prompt', async () => {
    const wallet = await connectWallet('freighter');
    expect(wallet).toMatchObject({ id: 'freighter', name: 'Freighter', address: ADDRESS });
    expect(await wallet.getAddress()).toBe(ADDRESS);
    const signed = await wallet.signTransaction(unsigned(), opts);
    expect(TransactionBuilder.fromXDR(signed.signedTxXdr, TESTNET).signatures).toHaveLength(1);
    const restored = await restoreWallet();
    expect(restored?.id).toBe('freighter');
    expect(freighter.requestAccess).toHaveBeenCalledTimes(1); // restore did not prompt
    const seen: string[] = [];
    wallet.onChange((c) => seen.push(c.address));
    await vi.waitFor(() => expect(seen).toEqual([ADDRESS])); // the empty tick was dropped
    wallet.disconnect();
    expect(await restoreWallet()).toBeNull();
  });

  it('follows an account switch inside Freighter: address, onChange and signing all use the new account', async () => {
    const wallet = await connectWallet('freighter');
    const other = Keypair.random();
    const seen: string[] = [];
    wallet.onChange((c) => seen.push(c.address));
    freighter.getAddress.mockImplementation(async () => ({ address: other.publicKey() }));
    expect(await wallet.getAddress()).toBe(other.publicKey()); // every SDK read and write calls this
    expect(wallet.address).toBe(other.publicKey());
    expect(seen.filter((x) => x === other.publicKey())).toHaveLength(1); // one event per change
    // Freighter now signs as the new account: the signature check accepts it.
    freighter.signTransaction.mockImplementationOnce(async (x: string) => ({ signedTxXdr: signAs(x, other) }));
    const tx = new TransactionBuilder(new Account(other.publicKey(), '1'), { fee: '100', networkPassphrase: TESTNET })
      .addOperation(Operation.bumpSequence({ bumpTo: '2' })).setTimeout(300).build().toXDR();
    await expect(wallet.signTransaction(tx, { networkPassphrase: TESTNET, address: other.publicKey() })).resolves.toBeTruthy();
    freighter.getAddress.mockImplementation(async () => ({ address: ADDRESS }));
    wallet.disconnect();
  });

  it('disconnect() does not forget a different wallet connected since', async () => {
    g.hanaWallet = { stellar: { getPublicKey: async () => ADDRESS } };
    const first = await connectWallet('freighter');
    await connectWallet('hana');
    first.disconnect();
    expect((await restoreWallet())?.id).toBe('hana');
  });

  it('refuses a wallet on the wrong network, at connect and at signing', async () => {
    freighter.getNetwork.mockImplementation(async () => ({ network: 'PUBLIC' }));
    await expect(connectWallet('freighter')).rejects.toThrow('Freighter is set to PUBLIC. Switch it to TESTNET and try again.');
    freighter.getNetwork.mockImplementation(async () => ({ network: 'TESTNET' }));
    const wallet = await connectWallet('freighter');
    freighter.getNetwork.mockImplementation(async () => ({ network: 'PUBLIC' })); // switched after connecting
    await expect(wallet.signTransaction(unsigned(), opts)).rejects.toBeInstanceOf(SpieldSignerError);
    expect(await restoreWallet()).toBeNull();
  });

  it('catches a signature for another network or account before anything is submitted', async () => {
    const wallet = await connectWallet('albedo');
    albedo.tx.mockImplementationOnce(async (o) => ({ signed_envelope_xdr: signAs(o.xdr, KEY, Networks.PUBLIC) }));
    await expect(wallet.signTransaction(unsigned(), opts)).rejects.toThrow(/not valid for .* on TESTNET/);
    albedo.tx.mockImplementationOnce(async (o) => ({ signed_envelope_xdr: signAs(o.xdr, Keypair.random()) }));
    await expect(wallet.signTransaction(unsigned(), opts)).rejects.toThrow(/account .* selected/);
  });

  it('turns a declined signature into a SpieldSignerError naming the wallet', async () => {
    freighter.signTransaction.mockImplementationOnce(async () => ({ signedTxXdr: '', error: { message: 'User declined access' } }));
    const wallet = await connectWallet('freighter');
    await expect(wallet.signTransaction(unsigned(), opts)).rejects.toThrow('Freighter did not sign the transaction: User declined access');
  });

  it('shows the reason when a wallet rejects with a plain object, not "[object Object]"', async () => {
    g.hanaWallet = { stellar: { getPublicKey: async () => ADDRESS, signTransaction: async () => { throw { error: 'User rejected the request' }; } } };
    const hana = await connectWallet('hana');
    await expect(hana.signTransaction(unsigned(), opts)).rejects.toThrow('Hana did not sign the transaction: User rejected the request');
    // Albedo nests it one level deeper.
    albedo.tx.mockImplementationOnce(async () => { throw { error: { message: 'Action request was rejected by the user.', code: -4 } }; });
    const al = await connectWallet('albedo');
    await expect(al.signTransaction(unsigned(), opts)).rejects.toThrow('Albedo did not sign the transaction: Action request was rejected by the user.');
    g.hanaWallet = { stellar: { getPublicKey: async () => { throw { message: 'Hana is locked' }; } } };
    await expect(connectWallet('hana')).rejects.toThrow('Hana did not connect: Hana is locked');
  });

  it('connects and signs through Rabet, reads its { error } codes, and its network when it reports one', async () => {
    let failWith: unknown;
    g.rabet = {
      connect: async () => ({ publicKey: ADDRESS }),
      sign: async (xdr: string, net: string) => {
        if (failWith) throw failWith;
        expect(net).toBe('testnet');
        return { xdr: signAs(xdr) };
      },
    };
    const wallet = await connectWallet('rabet');
    await wallet.signTransaction(unsigned(), opts);
    failWith = { error: 'user-rejected' };
    await expect(wallet.signTransaction(unsigned(), opts)).rejects.toThrow('Rabet did not sign the transaction: The request was rejected in Rabet.');
    failWith = { error: 'invalid-xdr' };
    await expect(wallet.signTransaction(unsigned(), opts)).rejects.toThrow(/could not read or approve this transaction/);
    // Newer builds report their network: a mainnet Rabet is refused before signing.
    g.rabet = { connect: async () => ({ publicKey: ADDRESS }), getNetwork: async () => ({ network: 'MAINNET' }) };
    await expect(connectWallet('rabet')).rejects.toThrow('Rabet is set to PUBLIC. Switch it to TESTNET and try again.');
    // Older builds without getNetwork() still connect.
    g.rabet = { connect: async () => ({ publicKey: ADDRESS }), sign: async (xdr: string) => ({ xdr: signAs(xdr) }) };
    expect((await connectWallet('rabet')).id).toBe('rabet');
  });

  it('drives xBull through its current API, and its legacy one with the network passphrase', async () => {
    const seen: unknown[] = [];
    g.xBullSDK = {
      getAddress: async () => ({ address: ADDRESS }),
      getNetwork: async () => ({ network: 'TESTNET', networkPassphrase: TESTNET }),
      signTransaction: async (req: { xdr: string; opts: unknown }) => { seen.push(req.opts); return { signedTxXdr: signAs(req.xdr) }; },
    };
    await (await connectWallet('xbull')).signTransaction(unsigned(), opts);
    expect(seen).toEqual([{ networkPassphrase: TESTNET, address: ADDRESS }]);
    g.xBullSDK = { getAddress: async () => ({ error: { code: -3, message: 'The user rejected this request' } }) };
    await expect(connectWallet('xbull')).rejects.toThrow('xBull did not connect: The user rejected this request');
    g.xBullSDK = {
      connect: async () => ({}),
      getPublicKey: async () => ADDRESS,
      signXDR: async (xdr: string, o: { network: string }) => { seen.push(o.network); return signAs(xdr); },
    };
    await (await connectWallet('xbull')).signTransaction(unsigned(), opts);
    expect(seen.at(-1)).toBe(TESTNET); // the passphrase, not the name 'TESTNET'
  });

  it('signs through Hana, LOBSTR and Albedo', async () => {
    g.hanaWallet = { stellar: { getPublicKey: async () => ({ publicKey: ADDRESS }), signTransaction: async (r: { xdr: string }) => ({ signedXDR: signAs(r.xdr) }) } };
    await (await connectWallet('hana')).signTransaction(unsigned(), opts);
    lobstr.isConnected.mockImplementation(async () => true);
    await (await connectWallet('lobstr')).signTransaction(unsigned(), opts);
    const xdr = unsigned();
    await (await connectWallet('albedo')).signTransaction(xdr, opts);
    expect(albedo.tx).toHaveBeenLastCalledWith({ xdr, pubkey: ADDRESS, network: 'testnet' });
  });

  it('explains a missing wallet, an unknown id and a bad address', async () => {
    await expect(connectWallet('xbull')).rejects.toThrow('xBull is not installed in this browser. Get it at https://xbull.app/');
    await expect(connectWallet('nope' as never)).rejects.toBeInstanceOf(SpieldConfigurationError);
    g.hanaWallet = { stellar: { getPublicKey: async () => 'not-an-address' } };
    await expect(connectWallet('hana')).rejects.toThrow(/not a Stellar account address/);
  });

  it('remember: false does not persist the choice', async () => {
    await connectWallet('freighter', { remember: false });
    expect(await restoreWallet()).toBeNull();
  });

  it('pickWallet and connectWallet say a browser is needed when run in Node', async () => {
    await expect(pickWallet()).rejects.toBeInstanceOf(SpieldConfigurationError);
    delete g.window;
    await expect(connectWallet('albedo')).rejects.toThrow('Browser wallets need a browser page. In Node, sign with KeypairSigner.');
  });

  it('connects and signs on mainnet when given the client network, whatever the wallet calls it', async () => {
    const PUBLIC = Networks.PUBLIC;
    const mainnetTx = () =>
      new TransactionBuilder(new Account(ADDRESS, '1'), { fee: '200', networkPassphrase: PUBLIC })
        .addOperation(Operation.bumpSequence({ bumpTo: '2' }))
        .setTimeout(300)
        .build()
        .toXDR();
    freighter.getNetwork.mockImplementation(async () => ({ network: 'PUBLIC' }));
    freighter.signTransaction.mockImplementationOnce(async (xdr: string) => ({ signedTxXdr: signAs(xdr, KEY, PUBLIC) }));
    const wallet = await connectWallet('freighter', { network: mainnet() });
    await expect(wallet.signTransaction(mainnetTx(), { networkPassphrase: PUBLIC, address: ADDRESS })).resolves.toBeTruthy();
    // A mainnet-configured app refuses a wallet left on Testnet.
    freighter.getNetwork.mockImplementation(async () => ({ network: 'TESTNET' }));
    await expect(connectWallet('freighter', { network: mainnet() })).rejects.toThrow('Freighter is set to TESTNET. Switch it to PUBLIC and try again.');
    // Rabet names mainnet MAINNET, and signs with 'mainnet'.
    g.rabet = {
      connect: async () => ({ publicKey: ADDRESS }),
      getNetwork: async () => ({ network: 'MAINNET' }),
      sign: async (xdr: string, net: string) => {
        expect(net).toBe('mainnet');
        return { xdr: signAs(xdr, KEY, PUBLIC) };
      },
    };
    const rabet = await connectWallet('rabet', { network: mainnet() });
    await expect(rabet.signTransaction(mainnetTx(), { networkPassphrase: PUBLIC, address: ADDRESS })).resolves.toBeTruthy();
    // Albedo is told 'public'.
    const al = await connectWallet('albedo', { network: mainnet() });
    albedo.tx.mockImplementationOnce(async (o: { xdr: string; network?: string }) => {
      expect(o.network).toBe('public');
      return { signed_envelope_xdr: signAs(o.xdr, KEY, PUBLIC) };
    });
    await expect(al.signTransaction(mainnetTx(), { networkPassphrase: PUBLIC, address: ADDRESS })).resolves.toBeTruthy();
    // A Testnet signature on a mainnet transaction is caught before submission.
    albedo.tx.mockImplementationOnce(async (o: { xdr: string }) => ({ signed_envelope_xdr: signAs(o.xdr, KEY, TESTNET) }));
    await expect(al.signTransaction(mainnetTx(), { networkPassphrase: PUBLIC, address: ADDRESS })).rejects.toThrow(/not valid for .* on PUBLIC/);
  });
});
