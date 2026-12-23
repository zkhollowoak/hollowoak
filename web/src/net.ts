import {
  createPublicClient, createWalletClient, custom, defineChain, erc20Abi, http, parseAbi,
  type Address, type Hex, type PublicClient, type WalletClient,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { poolAbi } from '../../sdk/abi.ts';
import { ETH } from '../../sdk/crypto.ts';
import { findRelayer } from '../../sdk/relay.ts';
import type { ExtData, PoolProof } from '../../sdk/transact.ts';

export { sendRelayed, type RelayerInfo } from '../../sdk/relay.ts';

export interface Deployment {
  network: string; chainId: number; rpc: string; explorer: string; relayers: string[];
  pool: Address; token: Address; block: number; until: number; ethCap: string; tokenCap: string;
}

export async function loadDeployment(): Promise<Deployment> {
  for (const name of import.meta.env.VITE_NETWORK ? [import.meta.env.VITE_NETWORK] : import.meta.env.PROD ? ['mainnet', 'testnet'] : ['local', 'mainnet', 'testnet']) {
    const r = await fetch(`/deployments/${name}.json`).catch(() => null);
    if (r?.ok && r.headers.get('content-type')?.includes('json')) {
      const d: Deployment = await r.json();
      // A mirror, such as an onion site, can serve the RPC and the relayer from its own address: "/rpc", "/relayer".
      const full = (u: string) => (u.startsWith('/') ? location.origin + u : u);
      return { ...d, rpc: ownRpc() || full(d.rpc), relayers: d.relayers.map(full) };
    }
  }
  throw new Error('The pool is not deployed yet. Come back later, or run it on your own computer with the steps in the docs.');
}

export const chainOf = (d: Deployment) => defineChain({
  id: d.chainId, name: { local: 'Local test chain', testnet: 'Robinhood Chain Testnet' }[d.network] ?? 'Robinhood Chain',
  ...(d.explorer && { blockExplorers: { default: { name: 'Blockscout', url: d.explorer } } }),
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [d.rpc] } },
});

export const clientOf = (d: Deployment) => createPublicClient({ chain: chainOf(d), transport: http(d.rpc), pollingInterval: 500 }) as PublicClient;

export interface Wallet {
  address: Address;
  client: WalletClient;
}

declare global {
  interface Window { ethereum?: any }
}

export interface Found { name: string; provider: any }

/** Every wallet extension that announces itself (EIP-6963), or the single injected one. */
export async function findWallets(): Promise<Found[]> {
  const seen = new Map<string, Found>();
  const hear = (e: any) => seen.set(e.detail.info.uuid, { name: String(e.detail.info.name), provider: e.detail.provider });
  window.addEventListener('eip6963:announceProvider', hear);
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  await new Promise((r) => setTimeout(r, 250));
  window.removeEventListener('eip6963:announceProvider', hear);
  return seen.size ? [...seen.values()] : window.ethereum ? [{ name: 'Browser wallet', provider: window.ethereum }] : [];
}

export async function connect(d: Deployment, provider: any): Promise<Wallet> {
  const chain = chainOf(d);
  const client = createWalletClient({ chain, transport: custom(provider) });
  const [address] = await client.requestAddresses();
  if (await client.getChainId() !== d.chainId) {
    try {
      await client.switchChain({ id: d.chainId });
    } catch (e: any) {
      if (e?.code !== 4902 && e?.cause?.code !== 4902) throw e;
      await client.addChain({ chain });
      await client.switchChain({ id: d.chainId });
    }
  }
  return { address, client: createWalletClient({ account: address, chain, transport: custom(provider) }) };
}

/** Hardhat's published test account. Only offered on the local chain. */
export function testWallet(d: Deployment): Wallet {
  if (d.chainId !== 31337) throw new Error('Test wallets only work on the local chain.');
  const account = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 1 });
  return { address: account.address, client: createWalletClient({ account, chain: chainOf(d), transport: http(d.rpc) }) };
}

const done = async (c: PublicClient, hash: Hex) => {
  const r = await c.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error('The transaction failed on chain. Nothing moved.');
  return hash;
};

export async function publicBalance(c: PublicClient, d: Deployment, who: Address, asset: Hex) {
  return asset === ETH ? c.getBalance({ address: who }) : c.readContract({ address: d.token, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
}

export async function mintTest(c: PublicClient, d: Deployment, w: Wallet) {
  const abi = parseAbi(['function mint(address to, uint256 amount)']);
  return done(c, await w.client.writeContract({ chain: chainOf(d), account: w.client.account!, address: d.token, abi, functionName: 'mint', args: [w.address, 1_000_000_000n] }));
}

export async function approve(c: PublicClient, d: Deployment, w: Wallet, amount: bigint) {
  const allowed = await c.readContract({ address: d.token, abi: erc20Abi, functionName: 'allowance', args: [w.address, d.pool] });
  if (allowed >= amount) return;
  await done(c, await w.client.writeContract({ chain: chainOf(d), account: w.client.account!, address: d.token, abi: erc20Abi, functionName: 'approve', args: [d.pool, amount] }));
}

export async function sendDirect(c: PublicClient, d: Deployment, w: Wallet, tx: { proof: PoolProof; ext: ExtData }) {
  const value = tx.ext.amount > 0n && tx.ext.asset === ETH ? tx.ext.amount : 0n;
  const { request } = await c.simulateContract({ account: w.client.account!, address: d.pool, abi: poolAbi, functionName: 'transact', args: [tx.proof, tx.ext], value });
  return done(c, await w.client.writeContract(request as never));
}

const RELAYER_SLOT = 'hollowoak.relayer';
const RPC_SLOT = 'hollowoak.rpc';
export const ownRelayer = () => localStorage.getItem(RELAYER_SLOT) ?? '';
export const ownRpc = () => localStorage.getItem(RPC_SLOT) ?? '';

function safeUrl(text: string): URL {
  const u = new URL(text);
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname) && !u.hostname.endsWith('.onion')) throw new Error('The address must start with https://');
  return u;
}
export function setOwnRelayer(url: string) {
  if (!url) return localStorage.removeItem(RELAYER_SLOT);
  localStorage.setItem(RELAYER_SLOT, safeUrl(url).href.replace(/\/$/, ''));
}
/** Checked against the pool's chain before it is saved. */
export async function setOwnRpc(url: string, chainId: number) {
  if (!url) return localStorage.removeItem(RPC_SLOT);
  const href = safeUrl(url).href;
  const id = await createPublicClient({ transport: http(href, { retryCount: 0, timeout: 8000 }) }).getChainId().catch(() => null);
  if (id !== chainId) throw new Error(id === null ? 'That RPC does not answer.' : `That RPC is on chain ${id}. This pool is on chain ${chainId}.`);
  localStorage.setItem(RPC_SLOT, href);
}

export const relayerInfo = (d: Deployment) => findRelayer([ownRelayer(), ...d.relayers].filter(Boolean), d);

/** Turns library errors into one plain sentence. */
export function explain(e: any): string {
  const m = String(e?.shortMessage ?? e?.message ?? e);
  const full = String(e?.message ?? '') + String(e?.cause?.message ?? '');
  if (/user rejected|denied/i.test(full)) return 'You declined it in your wallet. Nothing moved.';
  if (/CapReached/.test(full)) return 'The pool is at its deposit cap. Try a smaller amount.';
  if (/DepositsClosed/.test(full)) return 'This pool no longer takes deposits.';
  if (/insufficient funds|exceeds the balance|exceeds balance/i.test(full)) return 'Your wallet does not hold enough, including network fees.';
  if (/failed to fetch|http request failed/i.test(full)) return 'No connection to the chain or the relayer. Try again.';
  return m.split('\n')[0];
}
