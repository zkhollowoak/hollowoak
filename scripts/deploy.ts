import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, formatEther, formatUnits, http, parseEther, parseUnits, type Hex } from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { deployAll } from './deploy-lib.ts';

const env = process.env;
const relayers = (env.RELAYER_URLS ?? 'http://127.0.0.1:8787').split(',').map((x) => x.trim()).filter(Boolean);
const targets = {
  local: { id: 31337, rpc: 'http://127.0.0.1:8545', explorer: '', token: undefined, ethCap: '10', tokenCap: '25000', days: 365 },
  testnet: { id: 46630, rpc: 'https://rpc.testnet.chain.robinhood.com', explorer: '', token: undefined, ethCap: '10', tokenCap: '25000', days: 365 },
  mainnet: {
    id: 4663, rpc: 'https://rpc.mainnet.chain.robinhood.com', explorer: 'https://robinhoodchain.blockscout.com',
    token: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' as Hex, ethCap: '1', tokenCap: '2500', days: 180,
  },
};
const name = process.argv[2] as keyof typeof targets;
const t = targets[name];
if (!t) throw new Error('Use: deploy.ts local | testnet | mainnet');
const limits = {
  ethCap: parseEther(env.ETH_CAP ?? t.ethCap), tokenCap: parseUnits(env.USDG_CAP ?? t.tokenCap, 6), days: Number(env.DEPOSIT_DAYS ?? t.days),
};

if (name === 'mainnet') {
  if (existsSync('web/public/deployments/mainnet.json')) throw new Error('web/public/deployments/mainnet.json exists already. Move it away to deploy a second pool.');
  if (!existsSync('keys/transact.zkey')) throw new Error('No ceremony key. Run "npm run ceremony solo" first, or hold one with more people.');
  const { verifierSource } = await import('./circuit-lib.mjs');
  if (await verifierSource('keys/transact.zkey') !== readFileSync('contracts/Verifier.sol', 'utf8')) throw new Error('The verifier does not match the ceremony key. Run "npm run circuit" and "npm run contracts".');
  if (env.ACCEPT_RISK !== 'unaudited') {
    throw new Error('This code has not been audited, and a flaw can lose all funds in the pool. To go on, set ACCEPT_RISK=unaudited in .env.');
  }
}
if (name !== 'local' && !env.DEPLOYER_KEY) throw new Error('Set DEPLOYER_KEY in .env. Use a new wallet that holds only what the deployment needs.');

const account = name === 'local' ? mnemonicToAccount('test test test test test test test test test test test junk') : privateKeyToAccount(env.DEPLOYER_KEY as Hex);
const rpc = name === 'local' ? t.rpc : env.RPC_URL ?? t.rpc;
const chain = defineChain({ id: t.id, name, nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const client = createPublicClient({ chain, transport: http(rpc) });
if (await client.getChainId() !== t.id) throw new Error('The RPC is on another chain.');
const [balance, gasPrice] = await Promise.all([client.getBalance({ address: account.address }), client.getGasPrice()]);
const need = gasPrice * 9_000_000n * 3n / 2n;
console.log(`${name}: deployer ${account.address} holds ${formatEther(balance)} ETH, needs about ${formatEther(need)}`);
console.log(`caps: ${formatEther(limits.ethCap)} ETH and ${formatUnits(limits.tokenCap, 6)} USDG, deposits open ${limits.days} days`);
if (balance < need) throw new Error('Not enough ETH for the deployment.');

const d = await deployAll(client, createWalletClient({ chain, transport: http(rpc), account }), limits, t.token);
mkdirSync('web/public/deployments', { recursive: true });
writeFileSync(`web/public/deployments/${name}.json`, JSON.stringify({
  network: name, chainId: t.id, rpc: t.rpc, explorer: t.explorer, relayers,
  pool: d.pool, token: d.token, verifier: d.verifier, poseidon: d.poseidon, block: Number(d.block), until: Number(d.until),
  ethCap: limits.ethCap.toString(), tokenCap: limits.tokenCap.toString(),
}, null, 2) + '\n');
console.log(d);
process.exit(0);
