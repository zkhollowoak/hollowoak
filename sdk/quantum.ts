import { createPublicClient, formatEther, http, type Address, type PublicClient } from 'viem';

/**
 * An address is a hash of a public key. The key itself shows up the first time the account signs something public,
 * and from then on a strong quantum computer could work out the private key. A nonce above zero is that moment.
 */
export type Exposure = 'shown' | 'unseen' | 'contract';
export interface ChainLook { chain: string; coin: string; state: Exposure | 'unknown'; sent: number; holds: string }
export interface QuantumReport { address: Address; state: Exposure | 'unknown'; chains: ChainLook[] }

export const CHAINS = [
  { chain: 'Robinhood Chain', coin: 'ETH', rpc: 'https://rpc.mainnet.chain.robinhood.com' },
  { chain: 'Ethereum', coin: 'ETH', rpc: 'https://ethereum-rpc.publicnode.com' },
  { chain: 'Base', coin: 'ETH', rpc: 'https://base-rpc.publicnode.com' },
  { chain: 'Arbitrum One', coin: 'ETH', rpc: 'https://arbitrum-one-rpc.publicnode.com' },
  { chain: 'BNB Smart Chain', coin: 'BNB', rpc: 'https://bsc-rpc.publicnode.com' },
  { chain: 'Polygon', coin: 'POL', rpc: 'https://polygon-bor-rpc.publicnode.com' },
];

/** EIP-7702: a normal account that points at a contract. Setting that up takes a signature. */
const DELEGATED = '0xef0100';

type Reader = Pick<PublicClient, 'getTransactionCount' | 'getCode' | 'getBalance'>;
const open = (rpc: string): Reader => createPublicClient({ transport: http(rpc, { timeout: 12_000, retryCount: 1 }) });

export async function quantumCheck(address: Address, chains = CHAINS, reader: (rpc: string) => Reader = open): Promise<QuantumReport> {
  const looks = await Promise.all(chains.map(async ({ chain, coin, rpc }): Promise<ChainLook> => {
    try {
      const c = reader(rpc);
      const [sent, code, wei] = await Promise.all([c.getTransactionCount({ address }), c.getCode({ address }), c.getBalance({ address })]);
      const contract = !!code && code !== '0x' && !code.toLowerCase().startsWith(DELEGATED);
      const state = contract ? 'contract' : sent > 0 || (code && code !== '0x') ? 'shown' : 'unseen';
      return { chain, coin, state, sent: contract ? 0 : sent, holds: formatEther(wei) };
    } catch { return { chain, coin, state: 'unknown', sent: 0, holds: '0' }; }
  }));
  const any = (s: ChainLook['state']) => looks.some((l) => l.state === s);
  // One signature on one chain shows the key for all of them. "Unseen" needs every chain to have answered.
  return { address, chains: looks, state: any('shown') ? 'shown' : any('contract') ? 'contract' : any('unknown') ? 'unknown' : 'unseen' };
}
