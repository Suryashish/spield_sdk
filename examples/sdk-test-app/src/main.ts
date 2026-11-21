import {
  SpieldClient,
  TESTNET_SERIES,
  fromBaseUnits,
  testnet,
  toBaseUnits,
  type ProgressCallback,
  type SeriesActions,
  type SeriesSource,
  type SeriesStatus,
  type SpieldSeries,
} from '@spield/sdk';
import {
  connectProtocolWallet,
  disconnectProtocolWallet,
  protocolWallets,
  protocolWalletSigner,
  restoreProtocolWallet,
  type WalletId,
} from './protocol-wallet-connector';
import './style.css';

const DEFAULT_OWNER = 'GDXHBXYT23MUJWOKNZLTRBYJA2H6LDIL2DVHJCVITEFKQK5QUT2LPBJF';

type Field = {
  key: string;
  label: string;
  value?: string;
  kind?: 'text' | 'number' | 'select';
  options?: string[];
  hint?: string;
};

type Values = Record<string, string>;
type Action = {
  group: string;
  title: string;
  method: string;
  mode: 'READ' | 'WRITE' | 'LOCAL';
  fields?: Field[];
  note?: string;
  /** The `getInfo().actions` flag that gates this control. A closed flag dims the card; it stays runnable. */
  verb?: keyof SeriesActions;
  /** Hidden when the selected series is the other source. */
  only?: SeriesSource;
  run: (values: Values, onProgress: ProgressCallback) => Promise<unknown> | unknown;
};

const network = testnet();
const readClient = new SpieldClient({ network });
let signedClient: SpieldClient | undefined;
let walletAddress: string | undefined;
let actionNumber = 0;

/** The signed client once a wallet is connected, the read-only one before. */
const spield = () => signedClient ?? readClient;

/**
 * The default for a demo: the newest live Blend series (what `series()` with no id returns), or the
 * newest series of any kind once every Blend series has matured.
 */
const initialSeriesId = () =>
  readClient.listSeries({ source: 'blend', status: 'live' })[0]?.id ?? readClient.listSeries()[0].id;
let selectedSeriesId = initialSeriesId();

/** A handle for the selected series, bound to the signed client when a wallet is connected. */
const current = (): SpieldSeries => spield().series(selectedSeriesId);
const blend = () => {
  const s = current();
  if (s.source !== 'blend') throw new Error('The fixed-rate vault exists on Blend series only. Pick a Blend series.');
  return s;
};
const ustry = () => {
  const s = current();
  if (s.source !== 'ustry') throw new Error('The NAV feed exists on USTRY series only. Pick a USTRY series.');
  return s;
};

const owner = (values: Values) => values.owner?.trim() || walletAddress || DEFAULT_OWNER;
/** Blank means "let the SDK derive it from the quote and slippage". */
const optional = (value: string | undefined) => value?.trim() || undefined;
const integer = (value: string | undefined, fallback = 0) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
};

const fields = {
  owner: (): Field => ({ key: 'owner', label: 'Owner / account', value: DEFAULT_OWNER, hint: 'Used for reads. Connect a wallet to use your address.' }),
  amount: (value = '1'): Field => ({ key: 'amount', label: 'Amount in (series asset)', value, hint: 'Human amount of USDC (Blend) or USTRY (USTRY). The SDK converts to 7-decimal base units.' }),
  pt: (value = '1'): Field => ({ key: 'pt', label: 'PT', value, hint: 'On a USTRY series PT and YT amounts are USD face.' }),
  yt: (value = '1'): Field => ({ key: 'yt', label: 'YT', value }),
  ptOptional: (): Field => ({ key: 'pt', label: 'PT (optional)', value: '', hint: 'Blank redeems everything redeemable right now.' }),
  minPtOut: (): Field => ({ key: 'minPtOut', label: 'Min PT out (optional)', value: '', hint: 'Blank derives the floor from the quote and slippage.' }),
  minAmountOut: (): Field => ({ key: 'minAmountOut', label: 'Min asset out (optional)', value: '', hint: 'Blank derives the floor from the quote and slippage.' }),
  maxAmountIn: (): Field => ({ key: 'maxAmountIn', label: 'Max asset in (optional)', value: '', hint: 'Blank derives the ceiling from the quote and slippage.' }),
  slippage: (): Field => ({ key: 'slippageBps', label: 'Slippage bps', value: '100', hint: '100 = 1%.' }),
  receipt: (): Field => ({ key: 'receiptId', label: 'Receipt ID', value: '0', kind: 'number' }),
  seriesIds: (): Field => ({ key: 'series', label: 'Series ids (optional)', value: '', hint: 'Comma separated. Blank scans every series, live and matured.' }),
  source: (): Field => ({ key: 'source', label: 'Source', value: 'any', kind: 'select', options: ['any', 'blend', 'ustry'] }),
  status: (): Field => ({ key: 'status', label: 'Status', value: 'any', kind: 'select', options: ['any', 'live', 'matured'] }),
};

/** Quote controls take a trade size; write controls sign. Both go through the selected series. */
const actions: Action[] = [
  // ---- Series
  {
    group: 'Series', title: 'List series', method: 'listSeries()', mode: 'LOCAL', fields: [fields.source(), fields.status()],
    note: 'No network call. Newest maturity first.',
    run: (v) => spield().listSeries({
      source: v.source === 'any' ? undefined : (v.source as SeriesSource),
      status: v.status === 'any' ? undefined : (v.status as SeriesStatus),
    }),
  },
  { group: 'Series', title: 'Series summary', method: 'series.summary()', mode: 'LOCAL', note: 'Static facts for the selected series. Status and days to maturity follow the clock.', run: () => current().summary() },
  { group: 'Series', title: 'Market info', method: 'series.getInfo()', mode: 'READ', note: 'Implied APY, PT price, liquidity, TVL, deposit cap, plus `actions` and `warnings`.', run: async () => { const info = await current().getInfo(); renderStatus(info.actions, info.warnings); return info; } },
  { group: 'Series', title: 'Position', method: 'series.getPosition()', mode: 'READ', fields: [fields.owner()], run: (v) => current().getPosition({ owner: owner(v) }) },
  { group: 'Series', title: 'Ensure trustlines', method: 'series.ensureTrustlines()', mode: 'WRITE', note: 'Resolves to null when nothing was missing. Writes that deliver PT or USTRY add the trustline for you.', run: () => current().ensureTrustlines() },

  // ---- Lock a fixed rate
  { group: 'Fixed rate (PT)', title: 'Quote buy PT', method: 'series.quoteBuyPt()', mode: 'READ', verb: 'buyPt', fields: [fields.amount('10')], run: (v) => current().quoteBuyPt({ amount: v.amount }) },
  { group: 'Fixed rate (PT)', title: 'Buy PT', method: 'series.buyPt()', mode: 'WRITE', verb: 'buyPt', fields: [fields.amount('10'), fields.minPtOut(), fields.slippage()], note: 'Adds the PT trustline first when the wallet lacks it (one extra signature).', run: (v, onProgress) => current().buyPt({ amount: v.amount, minPtOut: optional(v.minPtOut), slippageBps: integer(v.slippageBps, 100), onProgress }) },
  { group: 'Fixed rate (PT)', title: 'Quote sell PT', method: 'series.quoteSellPt()', mode: 'READ', verb: 'sellPt', fields: [fields.pt()], run: (v) => current().quoteSellPt({ pt: v.pt }) },
  { group: 'Fixed rate (PT)', title: 'Sell PT', method: 'series.sellPt()', mode: 'WRITE', verb: 'sellPt', fields: [fields.pt(), fields.minAmountOut(), fields.slippage()], note: 'Exits a fixed-rate position before maturity.', run: (v, onProgress) => current().sellPt({ pt: v.pt, minAmountOut: optional(v.minAmountOut), slippageBps: integer(v.slippageBps, 100), onProgress }) },

  // ---- Fixed-rate vault (Blend)
  { group: 'Fixed-rate vault', title: 'Quote deposit', method: 'series.fixedRate.quote()', mode: 'READ', only: 'blend', verb: 'fixedRateDeposit', fields: [fields.amount('10')], run: (v) => blend().fixedRate.quote({ amount: v.amount }) },
  { group: 'Fixed-rate vault', title: 'Deposit', method: 'series.fixedRate.deposit()', mode: 'WRITE', only: 'blend', verb: 'fixedRateDeposit', fields: [fields.amount('10')], note: 'No PT and no trustline. After maturity the receipt shows in Position.', run: (v, onProgress) => blend().fixedRate.deposit({ amount: v.amount, onProgress }) },
  { group: 'Fixed-rate vault', title: 'Redeem receipt', method: 'series.fixedRate.redeem()', mode: 'WRITE', only: 'blend', fields: [fields.receipt()], note: 'Matured receipts only. A large receipt may need more than one call: check `remaining` in Position.', run: (v, onProgress) => blend().fixedRate.redeem({ receiptId: integer(v.receiptId), onProgress }) },

  // ---- Yield
  { group: 'Yield (YT)', title: 'Quote buy YT', method: 'series.quoteBuyYt()', mode: 'READ', verb: 'buyYt', fields: [fields.yt()], note: '`amountIn` is the all-in cost in the series asset.', run: (v) => current().quoteBuyYt({ yt: v.yt }) },
  { group: 'Yield (YT)', title: 'Buy YT', method: 'series.buyYt()', mode: 'WRITE', verb: 'buyYt', fields: [fields.yt(), fields.maxAmountIn(), fields.slippage()], note: 'Blend: two signatures (wrap USDC, then buy). USTRY: one. Needs a fresh NAV on USTRY.', run: (v, onProgress) => current().buyYt({ yt: v.yt, maxAmountIn: optional(v.maxAmountIn), slippageBps: integer(v.slippageBps, 100), onProgress }) },
  { group: 'Yield (YT)', title: 'Quote sell YT', method: 'series.quoteSellYt()', mode: 'READ', verb: 'sellYt', fields: [fields.yt()], run: (v) => current().quoteSellYt({ yt: v.yt }) },
  { group: 'Yield (YT)', title: 'Sell YT', method: 'series.sellYt()', mode: 'WRITE', verb: 'sellYt', fields: [fields.yt(), fields.minAmountOut(), fields.slippage()], note: 'Blend: two signatures (sell for SR, then unwrap to USDC).', run: (v, onProgress) => current().sellYt({ yt: v.yt, minAmountOut: optional(v.minAmountOut), slippageBps: integer(v.slippageBps, 100), onProgress }) },

  // ---- Maturity
  { group: 'Redeem and claim', title: 'Redeem', method: 'series.redeem()', mode: 'WRITE', verb: 'redeem', fields: [fields.ptOptional(), fields.slippage()], note: 'After maturity PT alone redeems. Before it, PT needs an equal amount of YT. A matured USTRY series is finalized first (an extra signature).', run: (v, onProgress) => current().redeem({ pt: optional(v.pt), slippageBps: integer(v.slippageBps, 100), onProgress }) },
  { group: 'Redeem and claim', title: 'Claim yield', method: 'series.claimYield()', mode: 'WRITE', verb: 'claimYield', fields: [fields.slippage()], note: 'Paid in the series asset. On USTRY a sync step may run first.', run: (v, onProgress) => current().claimYield({ slippageBps: integer(v.slippageBps, 100), onProgress }) },

  // ---- USTRY NAV
  { group: 'NAV feed', title: 'NAV status', method: 'series.getNav()', mode: 'READ', only: 'ustry', note: 'New PT and YT are priced by this feed. When `fresh` is false, actions that mint pause. Exits never wait on it.', run: () => ustry().getNav() },

  // ---- Portfolio
  { group: 'Portfolio', title: 'Portfolio', method: 'getPortfolio()', mode: 'READ', fields: [fields.owner(), fields.seriesIds()], note: 'Non-empty positions across series, with totals per asset. A series that fails to read is listed in `errors`.', run: (v) => {
    const ids = (v.series ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return spield().getPortfolio({ owner: owner(v), series: ids.length ? ids : undefined });
  } },

  // ---- Utilities
  { group: 'Utilities', title: 'Amount conversion', method: 'toBaseUnits() / fromBaseUnits()', mode: 'LOCAL', fields: [fields.amount('1.2345678')], run: (v) => {
    const baseUnits = toBaseUnits(v.amount);
    return { input: v.amount, baseUnits, roundTrip: fromBaseUnits(baseUnits) };
  } },
];

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('App element not found.');

app.innerHTML = `
  <main>
    <header class="topbar">
      <div>
        <p class="eyebrow">Spield SDK 0.5 · Testnet</p>
        <h1>SDK Test Console</h1>
        <p class="subtle">Series API · ${actions.length} callable test controls</p>
      </div>
      <div class="wallet-panel">
        <span id="wallet-status">Read-only mode</span>
        <select id="wallet-picker" aria-label="Wallet connector"></select>
        <button id="connect-wallet" type="button">Connect wallet</button>
        <button id="disconnect-wallet" type="button" class="ghost" hidden>Disconnect</button>
      </div>
    </header>

    <section class="notice">
      <strong>Use a disposable Testnet wallet.</strong>
      READ controls simulate contract calls. WRITE controls request a real wallet signature through the Protocol frontend wallet connector and submit a Testnet transaction.
      Every control runs against the series chosen below. Inputs are editable; start with small values. The default owner is a Testnet account that holds positions, so reads return data.
    </section>

    <section class="series-panel" aria-label="Series">
      <div class="series-pick">
        <label class="field">
          <span>Series</span>
          <select id="series-picker"></select>
        </label>
        <button id="refresh-info" type="button" class="ghost">Refresh market info</button>
      </div>
      <div class="series-status">
        <div id="series-facts" class="series-facts"></div>
        <div id="action-chips" class="chips" aria-label="Open actions"></div>
        <ul id="series-warnings" class="warnings"></ul>
      </div>
    </section>

    <details class="contracts">
      <summary>Selected series configuration</summary>
      <pre id="contract-config"></pre>
    </details>

    <div class="workbench">
      <section class="functions-pane" aria-label="SDK function tests">
        <div class="pane-heading">
          <p class="eyebrow">Function catalog</p>
          <h2>SDK actions</h2>
        </div>
        <section id="actions" class="action-groups"></section>
      </section>

      <section class="console-shell" aria-live="polite">
        <div class="console-heading">
          <div>
            <p class="eyebrow">Execution log</p>
            <h2>Results</h2>
          </div>
          <button id="clear-log" type="button" class="ghost">Clear</button>
        </div>
        <div id="log" class="log"><p class="log-empty">Run an action to inspect its exact SDK result.</p></div>
      </section>
    </div>
  </main>
`;

const walletPicker = document.querySelector<HTMLSelectElement>('#wallet-picker');
if (walletPicker) {
  for (const wallet of protocolWallets) {
    const option = document.createElement('option');
    option.value = wallet.id;
    option.textContent = wallet.name;
    walletPicker.append(option);
  }
}

// ---- Series picker: built from listSeries() once the hosted list has loaded, so a series launched
// after this SDK version shows up on its own.
const seriesPicker = document.querySelector<HTMLSelectElement>('#series-picker');
if (seriesPicker) {
  void readClient.loadSeries().then(() => {
    for (const s of readClient.listSeries()) {
      const option = document.createElement('option');
      option.value = s.id;
      option.textContent = `${s.name} · ${s.asset} · ${s.status === 'live' ? `${s.daysToMaturity}d left` : 'matured'}`;
      option.selected = s.id === selectedSeriesId;
      seriesPicker.append(option);
    }
  });
  seriesPicker.addEventListener('change', () => {
    selectedSeriesId = seriesPicker.value;
    void onSeriesChanged();
  });
}
document.querySelector<HTMLButtonElement>('#refresh-info')?.addEventListener('click', () => void refreshInfo());

const actionRoot = document.querySelector<HTMLDivElement>('#actions');
if (!actionRoot) throw new Error('Action root not found.');

const grouped = new Map<string, Action[]>();
for (const action of actions) {
  const items = grouped.get(action.group) ?? [];
  items.push(action);
  grouped.set(action.group, items);
}
for (const [group, items] of grouped) {
  const section = document.createElement('section');
  section.className = 'action-group';
  section.innerHTML = `<div class="group-title"><p class="eyebrow">SDK area</p><h2>${escapeHtml(group)}</h2><span>${items.length} controls</span></div><div class="action-grid"></div>`;
  const grid = section.querySelector<HTMLDivElement>('.action-grid');
  if (!grid) continue;
  for (const action of items) grid.append(renderAction(action));
  actionRoot.append(section);
}

document.querySelector<HTMLButtonElement>('#connect-wallet')?.addEventListener('click', async () => {
  const button = document.querySelector<HTMLButtonElement>('#connect-wallet');
  const picker = document.querySelector<HTMLSelectElement>('#wallet-picker');
  if (!button) return;
  button.disabled = true;
  button.textContent = 'Connecting…';
  try {
    const { address, wallet } = await connectProtocolWallet((picker?.value || 'freighter') as WalletId);
    walletAddress = address;
    signedClient = new SpieldClient({ network, signer: protocolWalletSigner(address) });
    setWalletStatus(`Connected: ${wallet.name} · ${walletAddress}`);
    document.querySelectorAll<HTMLInputElement>('input[data-owner-input="true"]').forEach((input) => {
      input.value = walletAddress ?? input.value;
    });
    button.hidden = true;
    if (picker) picker.disabled = true;
    document.querySelector<HTMLButtonElement>('#disconnect-wallet')!.hidden = false;
    addLog('system', 'Wallet connected', { wallet: wallet.name, walletAddress });
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Connect wallet';
    addLog('error', 'Wallet connection failed', error);
  }
});

document.querySelector<HTMLButtonElement>('#disconnect-wallet')?.addEventListener('click', () => {
  disconnectProtocolWallet();
  signedClient = undefined;
  walletAddress = undefined;
  setWalletStatus('Read-only mode');
  const connect = document.querySelector<HTMLButtonElement>('#connect-wallet');
  const picker = document.querySelector<HTMLSelectElement>('#wallet-picker');
  if (connect) { connect.hidden = false; connect.disabled = false; connect.textContent = 'Connect wallet'; }
  if (picker) picker.disabled = false;
  const disconnect = document.querySelector<HTMLButtonElement>('#disconnect-wallet');
  if (disconnect) disconnect.hidden = true;
  addLog('system', 'Wallet disconnected', {});
});

void restoreProtocolWallet().then((restored) => {
  if (!restored) return;
  walletAddress = restored.address;
  signedClient = new SpieldClient({ network, signer: protocolWalletSigner(restored.address) });
  setWalletStatus(`Restored: ${restored.wallet.name} · ${restored.address}`);
  if (walletPicker) { walletPicker.value = restored.wallet.id; walletPicker.disabled = true; }
  const connect = document.querySelector<HTMLButtonElement>('#connect-wallet');
  const disconnect = document.querySelector<HTMLButtonElement>('#disconnect-wallet');
  if (connect) connect.hidden = true;
  if (disconnect) disconnect.hidden = false;
  document.querySelectorAll<HTMLInputElement>('input[data-owner-input="true"]').forEach((input) => { input.value = restored.address; });
  addLog('system', 'Wallet session restored', { wallet: restored.wallet.name, walletAddress: restored.address });
}).catch((error) => addLog('error', 'Wallet session restore failed', error));

document.querySelector<HTMLButtonElement>('#clear-log')?.addEventListener('click', () => {
  const log = document.querySelector<HTMLDivElement>('#log');
  if (log) log.innerHTML = '<p class="log-empty">Run an action to inspect its exact SDK result.</p>';
});

void onSeriesChanged();

/** Show the static summary at once, then the live `getInfo()` read. */
async function onSeriesChanged() {
  const summary = current().summary();
  // Built-in series show their contract config; a series from the hosted list shows its summary only.
  const config = TESTNET_SERIES.find((c) => c.id === selectedSeriesId) ?? null;
  const configPre = document.querySelector<HTMLPreElement>('#contract-config');
  if (configPre) configPre.textContent = pretty({ network: network.networkName, summary, config });

  const facts = document.querySelector<HTMLDivElement>('#series-facts');
  if (facts) {
    facts.innerHTML = [
      ['source', summary.source],
      ['asset', summary.asset],
      ['matures', summary.maturityDate.toISOString().slice(0, 10)],
      ['status', summary.status === 'live' ? `live, ${summary.daysToMaturity} days left` : 'matured'],
    ].map(([k, v]) => `<span><em>${k}</em> ${escapeHtml(v)}</span>`).join('');
  }

  // Controls that only apply to one source disappear for the other.
  document.querySelectorAll<HTMLElement>('.action-card[data-only]').forEach((card) => {
    card.hidden = card.dataset.only !== summary.source;
  });
  document.querySelectorAll<HTMLElement>('.action-group').forEach((group) => {
    group.hidden = !group.querySelector('.action-card:not([hidden])');
  });
  await refreshInfo();
}

/**
 * `getInfo().actions` says what works right now and `warnings` says why not. Closed controls are
 * dimmed but stay runnable, so the console can also show the SDK's own refusal.
 */
async function refreshInfo() {
  const chips = document.querySelector<HTMLDivElement>('#action-chips');
  if (chips) chips.innerHTML = '<span class="chip pending">reading market info…</span>';
  try {
    const info = await current().getInfo();
    renderStatus(info.actions, info.warnings);
  } catch (error) {
    if (chips) chips.innerHTML = '<span class="chip closed">market info failed</span>';
    addLog('error', 'getInfo() failed', error);
  }
}

function renderStatus(open: SeriesActions, warnings: string[]) {
  const chips = document.querySelector<HTMLDivElement>('#action-chips');
  if (chips) {
    chips.innerHTML = (Object.entries(open) as [keyof SeriesActions, boolean][])
      .map(([name, on]) => `<span class="chip ${on ? 'open' : 'closed'}">${name}</span>`)
      .join('');
  }
  const list = document.querySelector<HTMLUListElement>('#series-warnings');
  if (list) list.innerHTML = warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('');
  document.querySelectorAll<HTMLElement>('.action-card[data-verb]').forEach((card) => {
    const verb = card.dataset.verb as keyof SeriesActions;
    card.classList.toggle('closed', open[verb] === false);
  });
}

function renderAction(action: Action): HTMLElement {
  actionNumber += 1;
  const id = `action-${actionNumber}`;
  const card = document.createElement('article');
  card.className = `action-card ${action.mode.toLowerCase()}`;
  if (action.verb) card.dataset.verb = action.verb;
  if (action.only) card.dataset.only = action.only;
  card.innerHTML = `
    <div class="action-heading">
      <div>
        <h3>${escapeHtml(action.title)}</h3>
        <code>${escapeHtml(action.method)}</code>
      </div>
      <span class="badge ${action.mode.toLowerCase()}">${action.mode}</span>
    </div>
    ${action.only ? `<p class="only-note">${action.only === 'blend' ? 'Blend series only' : 'USTRY series only'}</p>` : ''}
    <p class="closed-note">Closed right now for this series. Running it shows the SDK's refusal.</p>
    ${action.note ? `<p class="action-note">${escapeHtml(action.note)}</p>` : ''}
    <form id="${id}" class="action-form"></form>
  `;
  const form = card.querySelector<HTMLFormElement>('form');
  if (!form) return card;
  for (const field of action.fields ?? []) form.append(renderField(field));
  const button = document.createElement('button');
  button.type = 'submit';
  button.className = action.mode === 'WRITE' ? 'run write-run' : 'run';
  button.textContent = action.mode === 'WRITE' ? 'Sign & run' : 'Run';
  form.append(button);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values: Values = {};
    new FormData(form).forEach((value, key) => {
      values[key] = String(value);
    });
    button.disabled = true;
    const original = button.textContent;
    button.textContent = action.mode === 'WRITE' ? 'Awaiting wallet…' : 'Running…';
    addLog('request', `${action.method} request`, { series: selectedSeriesId, ...values });
    if (action.mode === 'WRITE' && !walletAddress) {
      addLog('error', `${action.method} needs a wallet`, 'Connect a wallet before running a write action.');
      button.disabled = false;
      button.textContent = original;
      return;
    }
    // Multi-step writes (trustline, two-signature YT trades, USTRY finalize) report each step before its signature.
    const onProgress: ProgressCallback = (step, index, total) =>
      addLog('system', `${action.method} step ${index}/${total}`, { step });
    try {
      const result = await action.run(values, onProgress);
      addLog('success', `${action.method} result`, result);
      if (action.mode === 'WRITE') void refreshInfo();
    } catch (error) {
      addLog('error', `${action.method} failed`, error);
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  });
  return card;
}

function renderField(field: Field): HTMLElement {
  const label = document.createElement('label');
  label.className = 'field';
  label.innerHTML = `<span>${escapeHtml(field.label)}</span>`;
  let control: HTMLInputElement | HTMLSelectElement;
  if (field.kind === 'select') {
    const select = document.createElement('select');
    select.name = field.key;
    for (const option of field.options ?? []) {
      const item = document.createElement('option');
      item.value = option;
      item.textContent = option;
      item.selected = option === field.value;
      select.append(item);
    }
    control = select;
  } else {
    const input = document.createElement('input');
    input.name = field.key;
    input.type = field.kind ?? 'text';
    input.value = field.value ?? '';
    input.autocomplete = 'off';
    if (field.key === 'owner') input.dataset.ownerInput = 'true';
    control = input;
  }
  label.append(control);
  if (field.hint) {
    const hint = document.createElement('small');
    hint.textContent = field.hint;
    label.append(hint);
  }
  return label;
}

function addLog(kind: 'request' | 'success' | 'error' | 'system', title: string, value: unknown) {
  const log = document.querySelector<HTMLDivElement>('#log');
  if (!log) return;
  log.querySelector('.log-empty')?.remove();
  const entry = document.createElement('article');
  entry.className = `log-entry ${kind}`;
  const time = new Date().toLocaleTimeString();
  entry.innerHTML = `<div><span class="log-kind">${kind}</span><strong>${escapeHtml(title)}</strong><time>${time}</time></div><pre></pre>`;
  const output = entry.querySelector('pre');
  if (output) output.textContent = pretty(value);
  log.prepend(entry);
}

function setWalletStatus(text: string) {
  const status = document.querySelector<HTMLSpanElement>('#wallet-status');
  if (status) status.textContent = text;
}

function pretty(value: unknown): string {
  if (value instanceof Error) {
    const code = (value as Error & { code?: string }).code;
    return JSON.stringify({ name: value.name, message: value.message, ...(code ? { code } : {}) }, null, 2);
  }
  try {
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === 'bigint') return `${item.toString()}n`;
      if (item instanceof Date) return item.toISOString();
      return item;
    }, 2);
  } catch {
    return String(value);
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character] ?? character);
}
