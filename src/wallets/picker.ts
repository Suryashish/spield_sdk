import { SpieldConfigurationError } from '../errors';
import { errorText } from '../soroban';
import { ADAPTERS, type WalletId } from './adapters';
import { connectWallet, remember, type ConnectedWallet, type WalletOptions } from './core';

export type PickWalletOptions = WalletOptions & {
  /** Dialog heading. Default "Connect a wallet". */
  title?: string;
  /** Colour scheme. `auto` (default) follows the user's system setting. */
  theme?: 'auto' | 'light' | 'dark';
};

const PROBE_TIMEOUT_MS = 1_500;

// Scoped inside a shadow root, so the page's CSS cannot reach in and this cannot leak out.
const STYLE = `
:host { all: initial; }
.backdrop { position: fixed; inset: 0; z-index: 2147483000; display: grid; place-items: center; padding: 16px;
  background: rgba(10, 12, 16, .55); font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; }
.panel { --bg: #fff; --fg: #17181b; --muted: #6b6f76; --line: #e4e4e0; --row: #f6f6f4; --accent: #3b5bdb; --bad: #c92a2a;
  width: min(380px, 100%); max-height: calc(100vh - 32px); overflow: auto; box-sizing: border-box;
  background: var(--bg); color: var(--fg); border-radius: 14px; padding: 18px; box-shadow: 0 20px 60px rgba(0,0,0,.25); }
.dark .panel { --bg: #18191c; --fg: #e8e9eb; --muted: #9095a0; --line: #2a2c31; --row: #212328; --accent: #748ffc; --bad: #ff8787; }
@media (prefers-color-scheme: dark) { .auto .panel { --bg: #18191c; --fg: #e8e9eb; --muted: #9095a0; --line: #2a2c31; --row: #212328; --accent: #748ffc; --bad: #ff8787; } }
header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
h2 { font-size: 16px; margin: 0; font-weight: 600; }
.close { all: unset; cursor: pointer; width: 28px; height: 28px; display: grid; place-items: center; border-radius: 8px; color: var(--muted); font-size: 20px; }
.close:hover, .close:focus-visible { background: var(--row); color: var(--fg); }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.row { all: unset; box-sizing: border-box; width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 11px 14px; border-radius: 10px; background: var(--row); border: 1px solid transparent; cursor: pointer; color: var(--fg); }
.row:hover:not([aria-disabled="true"]), .row:focus-visible { border-color: var(--accent); }
.row[aria-disabled="true"] { cursor: default; opacity: .6; }
.name { font-weight: 600; }
.status { font-size: 12px; color: var(--muted); white-space: nowrap; }
.status.ok { color: var(--accent); }
.error { margin: 12px 0 0; color: var(--bad); font-size: 13px; }
.hint { margin: 12px 0 0; color: var(--muted); font-size: 12px; }
`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let openPicker: Promise<ConnectedWallet | null> | undefined;

/**
 * Show a small wallet-picker dialog and resolve with the connected wallet, or `null` if the user
 * closes it. Lists every supported wallet, marks the ones this browser has, links to installs for
 * the rest, and shows the wallet's own error (declined, wrong network) so the user can try again.
 * Closing always works, even while a wallet popup is open. Browser only.
 */
export function pickWallet(options: PickWalletOptions = {}): Promise<ConnectedWallet | null> {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc?.body) {
    return Promise.reject(new SpieldConfigurationError('pickWallet() needs a browser page. Use connectWallet(id) elsewhere.', undefined, 'browser_required'));
  }
  // One dialog at a time: a second call while it is open gets the same answer.
  openPicker ??= showPicker(doc, options).finally(() => {
    openPicker = undefined;
  });
  return openPicker;
}

function showPicker(doc: Document, options: PickWalletOptions): Promise<ConnectedWallet | null> {
  return new Promise((resolve) => {
    const host = doc.createElement('div');
    host.setAttribute('data-spield-wallet-picker', '');
    const root = host.attachShadow({ mode: 'open' });
    const theme = options.theme ?? 'auto';
    root.innerHTML = `<style>${STYLE}</style>
      <div class="backdrop ${theme}" part="backdrop">
        <div class="panel" role="dialog" aria-modal="true" aria-labelledby="spield-wallet-title" tabindex="-1">
          <header><h2 id="spield-wallet-title">${esc(options.title ?? 'Connect a wallet')}</h2>
            <button class="close" aria-label="Close">×</button></header>
          <ul>${ADAPTERS.map((a) => `<li><button class="row" data-id="${a.id}" aria-disabled="true">
              <span class="name">${esc(a.name)}</span><span class="status">${a.webBased ? 'Web wallet' : 'Checking…'}</span></button></li>`).join('')}
          </ul>
          <p class="error" role="alert" hidden></p>
          <p class="hint">Use a wallet set to the Stellar network this app runs on.</p>
        </div>
      </div>`;
    doc.body.append(host);
    const previousFocus = doc.activeElement as HTMLElement | null;

    const installed = new Map<WalletId, boolean>();
    let busy = false;
    let done = false;
    let attempt = 0; // a connect the user cancelled (or superseded) must not resolve the dialog
    const errorBox = root.querySelector<HTMLElement>('.error')!;
    const rowOf = (id: WalletId) => root.querySelector<HTMLButtonElement>(`.row[data-id="${id}"]`)!;

    const finish = (wallet: ConnectedWallet | null) => {
      if (done) return;
      done = true;
      doc.removeEventListener('keydown', onKey, true);
      host.remove();
      previousFocus?.focus?.();
      resolve(wallet);
    };
    // Closing always works, even while a wallet popup is open: a wallet that never answers must
    // not trap the user. A connect that completes after that is ignored.
    const focusables = () => Array.from(root.querySelectorAll<HTMLElement>('.close, .row'));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        finish(null);
      } else if (e.key === 'Tab') {
        // Keep focus inside the dialog (it is aria-modal).
        const items = focusables();
        const at = items.indexOf(root.activeElement as HTMLElement);
        const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1) % items.length;
        e.preventDefault();
        items[next]?.focus();
      }
    };
    doc.addEventListener('keydown', onKey, true);
    root.querySelector('.close')!.addEventListener('click', () => finish(null));
    root.querySelector('.backdrop')!.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) finish(null);
    });

    const paint = (id: WalletId) => {
      const adapter = ADAPTERS.find((a) => a.id === id)!;
      const row = rowOf(id);
      const status = row.querySelector<HTMLElement>('.status')!;
      const has = installed.get(id);
      if (has === undefined) return;
      row.setAttribute('aria-disabled', busy ? 'true' : 'false');
      if (adapter.webBased) {
        status.textContent = 'Web wallet';
        status.className = 'status ok';
      } else if (has) {
        status.textContent = 'Detected';
        status.className = 'status ok';
      } else {
        status.textContent = 'Install ↗';
        status.className = 'status';
      }
    };

    for (const adapter of ADAPTERS) {
      const settle = (has: boolean) => {
        if (installed.get(adapter.id) === true) return; // a late "true" may correct a timeout, never the reverse
        installed.set(adapter.id, has);
        paint(adapter.id);
      };
      const timer = setTimeout(() => settle(false), PROBE_TIMEOUT_MS);
      Promise.resolve()
        .then(() => adapter.isInstalled())
        .then(
          (has) => {
            clearTimeout(timer);
            settle(Boolean(has));
          },
          () => {
            clearTimeout(timer);
            settle(false);
          },
        );

      rowOf(adapter.id).addEventListener('click', async () => {
        const has = installed.get(adapter.id);
        if (busy || has === undefined) return;
        if (!has) {
          (globalThis as { open?: (url: string, target: string, features: string) => unknown }).open?.(adapter.installUrl, '_blank', 'noopener');
          return;
        }
        busy = true;
        errorBox.hidden = true;
        ADAPTERS.forEach((a) => rowOf(a.id).setAttribute('aria-disabled', 'true'));
        const status = rowOf(adapter.id).querySelector<HTMLElement>('.status')!;
        status.textContent = `Confirm in ${adapter.name}…`;
        const mine = ++attempt;
        try {
          // Remember only once the user has not cancelled in the meantime.
          const wallet = await connectWallet(adapter.id, { ...options, remember: false });
          if (done || mine !== attempt) return;
          if (options.remember !== false) remember(wallet.id);
          busy = false;
          finish(wallet);
        } catch (err) {
          if (done || mine !== attempt) return;
          busy = false;
          errorBox.textContent = errorText(err, 'The wallet did not connect.');
          errorBox.hidden = false;
          ADAPTERS.forEach((a) => paint(a.id));
        }
      });
    }
    root.querySelector<HTMLElement>('.panel')!.focus();
  });
}
