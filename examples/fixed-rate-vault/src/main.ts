import { SpieldClient, testnet } from '@spield/sdk';

const client = new SpieldClient({ network: testnet() });

const quote = await client.current.vault.quoteFixedRate({ amount: '100' });
const stats = await client.current.vault.getStats();
const solvency = await client.current.protocol.getSolvency();

console.log({
  quote,
  stats,
  solvency,
});
