import {
  SpieldClient,
  fromBaseUnits,
  testnet,
  toBaseUnits,
  type SrTokenKey,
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
  run: (values: Values) => Promise<unknown> | unknown;
};

const network = testnet();
const readClient = new SpieldClient({ network });
let signedClient: SpieldClient | undefined;
let walletAddress: string | undefined;
let actionNumber = 0;

const owner = (values: Values) => values.owner?.trim() || walletAddress || DEFAULT_OWNER;
const optionalAmount = (value: string | undefined) => value?.trim() || undefined;
const integer = (value: string | undefined, fallback = 0) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
};
const raw = (value: string) => BigInt(value.trim());
/** The protocol namespaces live on the client itself; use the signed one when connected. */
const spield = () => signedClient ?? readClient;

const fields = {
  owner: (): Field => ({ key: 'owner', label: 'Owner / account', value: DEFAULT_OWNER, hint: 'Used for reads. Connect a wallet to use your address.' }),
  receiver: (): Field => ({ key: 'receiver', label: 'Receiver', value: '', hint: 'Leave blank to send to the signing wallet. Only set this to send tokens to someone else.' }),
  amount: (value = '1'): Field => ({ key: 'amount', label: 'Amount', value, hint: 'Human token amount; SDK converts to 7-decimal base units.' }),
  shares: (value = '1'): Field => ({ key: 'shares', label: 'SR shares', value }),
  srIn: (value = '1'): Field => ({ key: 'srIn', label: 'SR in', value }),
  ptIn: (value = '1'): Field => ({ key: 'ptIn', label: 'PT in', value }),
  ytIn: (value = '1'): Field => ({ key: 'ytIn', label: 'YT in', value }),
  ytOut: (value = '1'): Field => ({ key: 'ytOut', label: 'YT out', value }),
  usdcIn: (value = '1'): Field => ({ key: 'usdcIn', label: 'USDC in', value }),
  minSharesOut: (): Field => ({ key: 'minSharesOut', label: 'Min SR out', value: '0' }),
  minUnderlyingOut: (): Field => ({ key: 'minUnderlyingOut', label: 'Min USDC out', value: '0' }),
  minPtOut: (): Field => ({ key: 'minPtOut', label: 'Min PT out', value: '0' }),
  minSrOut: (): Field => ({ key: 'minSrOut', label: 'Min SR out', value: '0' }),
  minUsdcOut: (): Field => ({ key: 'minUsdcOut', label: 'Min USDC out', value: '0' }),
  maxSrIn: (): Field => ({ key: 'maxSrIn', label: 'Max SR in (optional)', value: '', hint: 'Blank uses the SDK’s quote + 3% YT authorization pad.' }),
  slippage: (): Field => ({ key: 'slippageBps', label: 'Slippage bps', value: '100' }),
  deadline: (): Field => ({ key: 'deadlineLedger', label: 'Deadline ledger', value: '0', hint: '0 disables the contract deadline.' }),
  receipt: (): Field => ({ key: 'receiptId', label: 'Receipt ID', value: '0', kind: 'number' }),
  scan: (): Field => ({ key: 'maxScan', label: 'Max receipt scan', value: '20', kind: 'number' }),
  token: (): Field => ({ key: 'token', label: 'Token', value: 'USDC', kind: 'select', options: ['USDC', 'SR', 'PT', 'YT'] }),
  rawShares: (): Field => ({ key: 'rawShares', label: 'Raw SR shares', value: '10000000' }),
  rawRate: (): Field => ({ key: 'rawRate', label: 'Raw scalar-12 rate', value: '1000000000000' }),
  minShares: (): Field => ({ key: 'minShares', label: 'Min LP shares', value: '0', hint: 'Positive values require the latest market ABI; 0 remains compatible with the deployed market.' }),
};

const actions: Action[] = [
  { group: 'SR', title: 'SR state', method: 'sr.getState()', mode: 'READ', run: () => spield().sr.getState() },
  { group: 'SR', title: 'Exchange rate', method: 'sr.getExchangeRate()', mode: 'READ', run: () => spield().sr.getExchangeRate() },
  { group: 'SR', title: 'SR balance', method: 'sr.getBalance()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().sr.getBalance({ owner: owner(v) }) },
  { group: 'SR', title: 'Underlying value', method: 'sr.getAssetsOf()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().sr.getAssetsOf({ owner: owner(v) }) },
  { group: 'SR', title: 'Preview deposit', method: 'sr.previewDeposit()', mode: 'READ', fields: [fields.amount()], run: (v) => spield().sr.previewDeposit({ amount: v.amount }) },
  { group: 'SR', title: 'Preview redeem', method: 'sr.previewRedeem()', mode: 'READ', fields: [fields.shares()], run: (v) => spield().sr.previewRedeem({ shares: v.shares }) },
  { group: 'SR', title: 'Realizable rate (honest)', method: 'sr.getRealizableRate()', mode: 'READ', note: 'The honest twin of the exchange rate: total assets that ACTUALLY exist / total SR. `exchange_rate` is a high-water mark and over-states after a Blend loss. This one keeps answering while exits are frozen.', run: () => spield().sr.getRealizableRate() },
  { group: 'SR', title: 'Realizable value of shares', method: 'sr.getRealizableValue()', mode: 'READ', fields: [fields.shares()], note: 'A holder\u2019s actual pro-rata claim \u2014 compare against Preview redeem, which quotes the high-water number.', run: (v) => spield().sr.getRealizableValue({ shares: v.shares }) },
  { group: 'SR', title: 'Convert SR to USDC', method: 'sr.srToUnderlying()', mode: 'LOCAL', fields: [fields.rawShares(), fields.rawRate()], run: (v) => ({ raw: spield().sr.srToUnderlying(raw(v.rawShares), raw(v.rawRate)), formatted: fromBaseUnits(spield().sr.srToUnderlying(raw(v.rawShares), raw(v.rawRate))) }) },
  { group: 'SR', title: 'Convert USDC to SR', method: 'sr.underlyingToSr()', mode: 'LOCAL', fields: [fields.rawShares(), fields.rawRate()], run: (v) => ({ raw: spield().sr.underlyingToSr(raw(v.rawShares), raw(v.rawRate)), formatted: fromBaseUnits(spield().sr.underlyingToSr(raw(v.rawShares), raw(v.rawRate))) }) },
  { group: 'SR', title: 'Deposit USDC → SR', method: 'sr.deposit()', mode: 'WRITE', fields: [fields.amount(), fields.receiver(), fields.minSharesOut()], run: (v) => spield().sr.deposit({ amount: v.amount, receiver: v.receiver || undefined, minSharesOut: v.minSharesOut }) },
  { group: 'SR', title: 'Redeem SR → USDC', method: 'sr.redeem()', mode: 'WRITE', fields: [fields.shares(), fields.receiver(), fields.minUnderlyingOut()], run: (v) => spield().sr.redeem({ shares: v.shares, receiver: v.receiver || undefined, minUnderlyingOut: v.minUnderlyingOut }) },
  { group: 'SR', title: 'Partial redeem', method: 'sr.redeemPartial()', mode: 'WRITE', fields: [fields.shares(), fields.receiver(), fields.minUnderlyingOut()], note: 'Useful during an underlying liquidity crunch; the contract clamps the exit.', run: (v) => spield().sr.redeemPartial({ shares: v.shares, receiver: v.receiver || undefined, minUnderlyingOut: v.minUnderlyingOut }) },
  { group: 'SR', title: 'Sync rate', method: 'sr.syncRate()', mode: 'WRITE', note: 'Permissionless rate high-water update; moves no user funds.', run: () => spield().sr.syncRate() },
  { group: 'SR', title: 'Keep SR balance alive', method: 'sr.bumpHolder()', mode: 'WRITE', fields: [fields.owner()], note: 'Latest contract ABI only. Permissionless TTL extension; moves no funds.', run: (v) => spield().sr.bumpHolder({ owner: owner(v) }) },

  { group: 'Blend strategy', title: 'Strategy state', method: 'strategy.getState()', mode: 'READ', run: () => spield().strategy.getState() },
  { group: 'Blend strategy', title: 'Available liquidity', method: 'strategy.getAvailableLiquidity()', mode: 'READ', run: () => spield().strategy.getAvailableLiquidity() },
  { group: 'Blend strategy', title: 'Rate bound', method: 'strategy.getRateBound()', mode: 'READ', run: () => spield().strategy.getRateBound() },
  { group: 'Blend strategy', title: 'Claimable BLND', method: 'strategy.getClaimableEmissions()', mode: 'READ', note: 'Reads 0 today: Blend allocates emissions to XLM suppliers and USDC borrowers, not USDC suppliers. Allocations rotate each cycle, so this will not necessarily stay 0.', run: () => spield().strategy.getClaimableEmissions() },
  { group: 'Blend strategy', title: 'Position value (unguarded)', method: 'strategy.getPositionValueUnguarded()', mode: 'READ', note: 'What the whole Blend position is really worth \u2014 live rate, no monotonicity guard. Unlike Position value, this still answers during a rate-decrease freeze.', run: () => spield().strategy.getPositionValueUnguarded() },
  { group: 'Blend strategy', title: 'Position value', method: 'strategy.getPositionValue()', mode: 'READ', fields: [fields.shares()], run: (v) => spield().strategy.getPositionValue({ shares: v.shares }) },

  { group: 'Yield engine / YT', title: 'Yield state', method: 'yield.getState()', mode: 'READ', run: () => spield().yield.getState() },
  { group: 'Yield engine / YT', title: 'Yield solvency', method: 'yield.getSolvency()', mode: 'READ', run: () => spield().yield.getSolvency() },
  { group: 'Yield engine / YT', title: 'YT balance', method: 'yield.getYtBalance()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().yield.getYtBalance({ owner: owner(v) }) },
  { group: 'Yield engine / YT', title: 'Claimable interest', method: 'yield.getClaimableInterest()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().yield.getClaimableInterest({ owner: owner(v) }) },
  { group: 'Yield engine / YT', title: 'Holder interest', method: 'yield.getInterest()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().yield.getInterest({ owner: owner(v) }) },
  { group: 'Yield engine / YT', title: 'Mint PT + YT', method: 'yield.mintPy()', mode: 'WRITE', fields: [fields.srIn(), fields.receiver()], note: 'Requires SR and a PT trustline for the receiver.', run: (v) => spield().yield.mintPy({ srIn: v.srIn, receiver: v.receiver || undefined }) },
  { group: 'Yield engine / YT', title: 'Redeem PT + YT', method: 'yield.redeemPy()', mode: 'WRITE', fields: [fields.amount(), fields.receiver()], run: (v) => spield().yield.redeemPy({ amount: v.amount, receiver: v.receiver || undefined }) },
  { group: 'Yield engine / YT', title: 'Claim yield to SR', method: 'yield.claimYield()', mode: 'WRITE', run: () => spield().yield.claimYield() },
  { group: 'Yield engine / YT', title: 'Transfer YT', method: 'yield.transferYt()', mode: 'WRITE', fields: [fields.receiver(), fields.amount()], note: 'The engine settles both holders’ interest before transfer.', run: (v) => spield().yield.transferYt({ to: v.receiver, amount: v.amount }) },
  { group: 'Yield engine / YT', title: 'Stamp expiry index', method: 'yield.stampExpiryIndex()', mode: 'WRITE', note: 'Permissionless; only succeeds at/after expiry.', run: () => spield().yield.stampExpiryIndex() },
  { group: 'Yield engine / YT', title: 'Keep YT holder alive', method: 'yield.bumpHolder()', mode: 'WRITE', fields: [fields.owner()], note: 'The latest ABI extends both the YT balance and interest-record TTL.', run: (v) => spield().yield.bumpHolder({ owner: owner(v) }) },

  { group: 'PT / SR market', title: 'Market stats', method: 'market.getStats()', mode: 'READ', run: () => spield().market.getStats() },
  { group: 'PT / SR market', title: 'LP position', method: 'market.getLpPosition()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().market.getLpPosition({ owner: owner(v) }) },
  { group: 'PT / SR market', title: 'Quote buy PT', method: 'market.quoteBuyPt()', mode: 'READ', fields: [fields.srIn()], run: (v) => spield().market.quoteBuyPt({ srIn: v.srIn }) },
  { group: 'PT / SR market', title: 'Quote sell PT', method: 'market.quoteSellPt()', mode: 'READ', fields: [fields.ptIn()], run: (v) => spield().market.quoteSellPt({ ptIn: v.ptIn }) },
  { group: 'PT / SR market', title: 'Quote buy YT', method: 'market.quoteBuyYt()', mode: 'READ', fields: [fields.ytOut()], run: (v) => spield().market.quoteBuyYt({ ytOut: v.ytOut }) },
  { group: 'PT / SR market', title: 'Quote sell YT', method: 'market.quoteSellYt()', mode: 'READ', fields: [fields.ytIn()], run: (v) => spield().market.quoteSellYt({ ytIn: v.ytIn }) },
  { group: 'PT / SR market', title: 'Buy PT with SR', method: 'market.buyPt()', mode: 'WRITE', fields: [fields.srIn(), fields.minPtOut(), fields.deadline()], run: (v) => spield().market.buyPt({ srIn: v.srIn, minPtOut: v.minPtOut, deadlineLedger: integer(v.deadlineLedger) }) },
  { group: 'PT / SR market', title: 'Sell PT for SR', method: 'market.sellPt()', mode: 'WRITE', fields: [fields.ptIn(), fields.minSrOut(), fields.deadline()], run: (v) => spield().market.sellPt({ ptIn: v.ptIn, minSrOut: v.minSrOut, deadlineLedger: integer(v.deadlineLedger) }) },
  { group: 'PT / SR market', title: 'Buy exact YT', method: 'market.buyYt()', mode: 'WRITE', fields: [fields.ytOut(), fields.maxSrIn(), fields.deadline()], note: 'Blank max SR uses the SDK’s live-safe 3% pad and automatic refund behavior.', run: (v) => spield().market.buyYt({ ytOut: v.ytOut, maxSrIn: optionalAmount(v.maxSrIn), deadlineLedger: integer(v.deadlineLedger) }) },
  { group: 'PT / SR market', title: 'Sell YT for SR', method: 'market.sellYt()', mode: 'WRITE', fields: [fields.ytIn(), fields.minSrOut(), fields.deadline()], run: (v) => spield().market.sellYt({ ytIn: v.ytIn, minSrOut: v.minSrOut, deadlineLedger: integer(v.deadlineLedger) }) },
  { group: 'PT / SR market', title: 'Add liquidity', method: 'market.addLiquidity()', mode: 'WRITE', fields: [fields.ptIn(), fields.srIn(), fields.minShares()], run: (v) => spield().market.addLiquidity({ ptIn: v.ptIn, srIn: v.srIn, minShares: v.minShares }) },
  { group: 'PT / SR market', title: 'Remove liquidity', method: 'market.removeLiquidity()', mode: 'WRITE', fields: [fields.shares(), fields.minPtOut(), fields.minSrOut()], run: (v) => spield().market.removeLiquidity({ shares: v.shares, minPtOut: v.minPtOut, minSrOut: v.minSrOut }) },
  { group: 'PT / SR market', title: 'Keep LP position alive', method: 'market.bumpLp()', mode: 'WRITE', fields: [fields.owner()], note: 'Latest market ABI only. Permissionless TTL extension.', run: (v) => spield().market.bumpLp({ owner: owner(v) }) },

  { group: 'Fixed-rate vault', title: 'Vault stats', method: 'vault.getStats()', mode: 'READ', run: () => spield().vault.getStats() },
  { group: 'Fixed-rate vault', title: 'Fixed-rate quote', method: 'vault.quoteFixedRate()', mode: 'READ', fields: [fields.amount('100')], run: (v) => spield().vault.quoteFixedRate({ amount: v.amount }) },
  { group: 'Fixed-rate vault', title: 'Get receipt', method: 'vault.getReceipt()', mode: 'READ', fields: [fields.receipt()], run: (v) => spield().vault.getReceipt({ receiptId: integer(v.receiptId) }) },
  { group: 'Fixed-rate vault', title: 'Receipt remaining', method: 'vault.getRedeemRemaining()', mode: 'READ', fields: [fields.receipt()], note: 'Uses redeem_remaining on the latest ABI and derives it from the receipt on the deployed old ABI.', run: (v) => spield().vault.getRedeemRemaining({ receiptId: integer(v.receiptId) }) },
  { group: 'Fixed-rate vault', title: 'Vault surplus', method: 'vault.getSurplus()', mode: 'READ', note: 'Returns null until the latest vault ABI is deployed.', run: () => spield().vault.getSurplus() },
  { group: 'Fixed-rate vault', title: 'Owner receipts', method: 'vault.getOwnerReceipts()', mode: 'READ', fields: [fields.owner(), fields.scan()], run: (v) => spield().vault.getOwnerReceipts({ owner: owner(v), maxScan: integer(v.maxScan, 20) }) },
  { group: 'Fixed-rate vault', title: 'Deposit USDC', method: 'vault.deposit()', mode: 'WRITE', fields: [fields.amount()], run: (v) => spield().vault.deposit({ amount: v.amount }) },
  { group: 'Fixed-rate vault', title: 'Redeem receipt', method: 'vault.redeemReceipt()', mode: 'WRITE', fields: [fields.receipt()], run: (v) => spield().vault.redeemReceipt({ receiptId: integer(v.receiptId) }) },
  { group: 'Fixed-rate vault', title: 'Harvest vault yield', method: 'vault.harvest()', mode: 'WRITE', note: 'Permissionless upkeep. The v2 ABI takes no arguments.', run: () => spield().vault.harvest() },
  { group: 'Fixed-rate vault', title: 'Keep receipt alive', method: 'vault.bumpReceipt()', mode: 'WRITE', fields: [fields.receipt()], note: 'Permissionless TTL extension.', run: (v) => spield().vault.bumpReceipt({ receiptId: integer(v.receiptId) }) },

  { group: 'USDC router', title: 'Quote buy PT', method: 'router.quoteBuyPt()', mode: 'READ', fields: [fields.usdcIn()], run: (v) => spield().router.quoteBuyPt({ usdcIn: v.usdcIn }) },
  { group: 'USDC router', title: 'Quote buy YT', method: 'router.quoteBuyYt()', mode: 'READ', fields: [fields.ytOut()], run: (v) => spield().router.quoteBuyYt({ ytOut: v.ytOut }) },
  { group: 'USDC router', title: 'Quote sell PT', method: 'router.quoteSellPt()', mode: 'READ', fields: [fields.ptIn()], run: (v) => spield().router.quoteSellPt({ ptIn: v.ptIn }) },
  { group: 'USDC router', title: 'Quote sell YT', method: 'router.quoteSellYt()', mode: 'READ', fields: [fields.ytIn()], run: (v) => spield().router.quoteSellYt({ ytIn: v.ytIn }) },
  { group: 'USDC router', title: 'Quote redeem PT/YT', method: 'router.quoteRedeemPy()', mode: 'READ', fields: [fields.amount()], run: (v) => spield().router.quoteRedeemPy({ amount: v.amount }) },
  { group: 'USDC router', title: 'Quote yield claim', method: 'router.quoteClaimYield()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().router.quoteClaimYield({ owner: owner(v) }) },
  { group: 'USDC router', title: 'Buy PT with USDC', method: 'router.buyPt()', mode: 'WRITE', fields: [fields.usdcIn(), fields.minPtOut(), fields.slippage(), fields.deadline()], run: (v) => spield().router.buyPt({ usdcIn: v.usdcIn, minPtOut: optionalAmount(v.minPtOut), slippageBps: integer(v.slippageBps, 100), deadlineLedger: integer(v.deadlineLedger) }) },
  { group: 'USDC router', title: 'Sell PT for USDC', method: 'router.sellPt()', mode: 'WRITE', fields: [fields.ptIn(), fields.minUsdcOut(), fields.slippage(), fields.deadline()], run: (v) => spield().router.sellPt({ ptIn: v.ptIn, minUsdcOut: optionalAmount(v.minUsdcOut), slippageBps: integer(v.slippageBps, 100), deadlineLedger: integer(v.deadlineLedger) }) },
  { group: 'USDC router', title: 'Redeem PT/YT to USDC', method: 'router.redeemPy()', mode: 'WRITE', fields: [fields.amount(), fields.minUsdcOut(), fields.slippage()], run: (v) => spield().router.redeemPy({ amount: v.amount, minUsdcOut: optionalAmount(v.minUsdcOut), slippageBps: integer(v.slippageBps, 100) }) },
  { group: 'USDC router', title: 'Claim yield to USDC', method: 'router.claimYield()', mode: 'WRITE', fields: [fields.minUsdcOut(), fields.slippage()], run: (v) => spield().router.claimYield({ minUsdcOut: optionalAmount(v.minUsdcOut), slippageBps: integer(v.slippageBps, 100) }) },

  { group: 'Tokens', title: 'Token balance', method: 'tokens.getBalance()', mode: 'READ', fields: [fields.owner(), fields.token()], run: (v) => spield().tokens.getBalance({ owner: owner(v), token: v.token as SrTokenKey }) },
  { group: 'Tokens', title: 'All balances', method: 'tokens.getBalances()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().tokens.getBalances({ owner: owner(v) }) },
  { group: 'Tokens', title: 'PT trustline status', method: 'tokens.getPtTrustline()', mode: 'READ', fields: [fields.owner()], run: (v) => spield().tokens.getPtTrustline({ owner: owner(v) }) },
  { group: 'Tokens', title: 'Ensure PT trustline', method: 'tokens.ensurePtTrustline()', mode: 'WRITE', note: 'The only v2 trustline action. Do not create a YT trustline.', run: () => spield().tokens.ensurePtTrustline() },

  { group: 'Portfolio / protocol', title: 'Portfolio', method: 'portfolio.getPortfolio()', mode: 'READ', fields: [fields.owner(), fields.scan()], run: (v) => spield().portfolio.getPortfolio({ owner: owner(v), maxReceiptScan: integer(v.maxScan, 20) }) },
  { group: 'Portfolio / protocol', title: 'Protocol health', method: 'protocol.getHealth()', mode: 'READ', run: () => spield().protocol.getHealth() },
  { group: 'Portfolio / protocol', title: 'Protocol solvency', method: 'protocol.getSolvency()', mode: 'READ', run: () => spield().protocol.getSolvency() },
  { group: 'Two-step YT routes', title: 'YT cost from USDC', method: 'buyYtFromUsdc.quote', mode: 'READ', fields: [fields.ytOut()], run: (v) => spield().quoteBuyYtFromUsdc({ ytOut: v.ytOut }) },
  { group: 'Two-step YT routes', title: 'Buy YT from USDC', method: 'buyYtFromUsdc()', mode: 'WRITE', fields: [fields.ytOut()], note: 'Uses one or two wallet signatures: optional SR wrap, then buy exact YT.', run: async (v) => {
    const progress: string[] = [];
    const result = await spield().buyYtFromUsdc({ ytOut: v.ytOut, onProgress: (step, index, total) => progress.push(`${step} ${index}/${total}`) });
    return { progress, result };
  } },
  { group: 'Two-step YT routes', title: 'Sell YT to USDC', method: 'sellYtToUsdc()', mode: 'WRITE', fields: [fields.ytIn()], note: 'Uses two wallet signatures: sell YT to SR, then unwrap actual SR proceeds.', run: async (v) => {
    const progress: string[] = [];
    const result = await spield().sellYtToUsdc({ ytIn: v.ytIn, onProgress: (step, index, total) => progress.push(`${step} ${index}/${total}`) });
    return { progress, result };
  } },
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
        <p class="eyebrow">Spield SDK · Testnet</p>
        <h1>SDK Test Console</h1>
        <p class="subtle">Current SR stack only · ${actions.length} callable test controls</p>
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
      Inputs are editable; start with small values. The default owner is the deployed testnet admin/LP for useful read data.
    </section>

    <details class="contracts" open>
      <summary>Current Testnet contract configuration</summary>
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
      </div>
    </div>
  </main>
`;

const configPre = document.querySelector<HTMLPreElement>('#contract-config');
if (configPre) configPre.textContent = pretty({ contracts: network.contracts, assets: network.assets });

const walletPicker = document.querySelector<HTMLSelectElement>('#wallet-picker');
if (walletPicker) {
  for (const wallet of protocolWallets) {
    const option = document.createElement('option');
    option.value = wallet.id;
    option.textContent = wallet.name;
    walletPicker.append(option);
  }
}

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
  section.innerHTML = `<div class="group-title"><p class="eyebrow">SDK namespace</p><h2>${escapeHtml(group)}</h2><span>${items.length} controls</span></div><div class="action-grid"></div>`;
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

function renderAction(action: Action): HTMLElement {
  actionNumber += 1;
  const id = `action-${actionNumber}`;
  const card = document.createElement('article');
  card.className = `action-card ${action.mode.toLowerCase()}`;
  card.innerHTML = `
    <div class="action-heading">
      <div>
        <h3>${escapeHtml(action.title)}</h3>
        <code>${escapeHtml(action.method)}</code>
      </div>
      <span class="badge ${action.mode.toLowerCase()}">${action.mode}</span>
    </div>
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
    addLog('request', `${action.method} request`, values);
    if (action.mode === 'WRITE') {
      if (!walletAddress) {
        addLog('error', `${action.method} needs a wallet`, 'Connect a wallet before running a write action.');
        button.disabled = false;
        button.textContent = original;
        return;
      }
      const receiver = values.receiver?.trim();
      if (receiver && receiver !== walletAddress) {
        addLog('system', `${action.method} sends output to another account`, {
          signer: walletAddress, receiver,
        });
      }
    }
    try {
      const result = await action.run(values);
      addLog('success', `${action.method} result`, result);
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
    if (field.key === 'owner' || field.key === 'receiver') input.dataset.ownerInput = 'true';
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
    return JSON.stringify({ name: value.name, message: value.message, ...(value as Error & { code?: string }).code ? { code: (value as Error & { code?: string }).code } : {} }, null, 2);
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
