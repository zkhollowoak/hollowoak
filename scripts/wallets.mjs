// Makes .env with two new wallets. Prints the addresses only; the private keys stay in the file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

if (existsSync('.env')) {
  console.error('.env exists already, so nothing was changed. Its keys may hold funds.');
  process.exit(1);
}
let text = readFileSync('.env.example', 'utf8');
const made = {};
for (const name of ['DEPLOYER_KEY', 'RELAYER_KEY']) {
  const key = generatePrivateKey();
  const next = text.replace(new RegExp(`^${name}=.*$`, 'm'), () => `${name}=${key}`);
  if (next === text) throw new Error(`${name} is missing from .env.example`);
  text = next;
  made[name] = privateKeyToAccount(key).address;
}
writeFileSync('.env', text, { flag: 'wx', mode: 0o600 });
console.log(`Saved .env. Send ETH on Robinhood Chain (chain ID 4663) to:

  Deployer  ${made.DEPLOYER_KEY}
  Relayer   ${made.RELAYER_KEY}

The keys are only in .env. Never share that file, and keep a safe copy while these wallets hold funds.`);
