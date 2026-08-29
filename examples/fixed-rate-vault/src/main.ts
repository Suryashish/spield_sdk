import { SpieldClient, testnet } from '@spield/sdk';

const client = new SpieldClient({ network: testnet() });

const quote = await client.vault.quoteFixedRate({ amount: '100' });
const stats = await client.vault.getStats();
const solvency = await client.protocol.getSolvency();

console.log({
  quote,
  stats,
  solvency,
});
