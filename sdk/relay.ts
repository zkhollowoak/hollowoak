import type { Address } from 'viem';
import { fromHex, randomBytes, sealRequest, toHex, type Hex } from './crypto.ts';
import type { ExtData, PoolProof } from './transact.ts';

export interface RelayerInfo { url: string; address: Address; ethFee: bigint; tokenFee: bigint; seal: Uint8Array; maxDelay: number }
export interface JobState { state: 'waiting' | 'sent' | 'failed' | 'cancelled'; at: number; hash?: Hex; error?: string }
type Tx = { proof: PoolProof; ext: ExtData };

/** The first relayer that answers for this pool. */
export async function findRelayer(urls: string[], d: { chainId: number; pool: string }): Promise<RelayerInfo> {
  for (const url of urls) {
    try {
      const r = await fetch(`${url}/info`, { signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      if (r.ok && j.chainId === d.chainId && j.pool.toLowerCase() === d.pool.toLowerCase()) {
        return { url, address: j.address, ethFee: BigInt(j.ethFee), tokenFee: BigInt(j.tokenFee), seal: fromHex(j.seal), maxDelay: Number(j.maxDelay) };
      }
    } catch { /* try the next one */ }
  }
  throw new Error('No relayer answers.');
}

/** A clear no from the relayer. Anything else, such as a lost connection, leaves the outcome open. */
export class RelayerRefused extends Error {}

async function ask(to: Pick<RelayerInfo, 'url' | 'seal'>, path: string, body: unknown) {
  const text = JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
  const r = await fetch(`${to.url}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ box: sealRequest(text, to.seal) }),
  });
  const j = await r.json();
  if (!r.ok) throw new (r.status < 500 ? RelayerRefused : Error)(j.error ?? 'The relayer refused this.');
  return j;
}

export const sendRelayed = async (to: RelayerInfo, tx: Tx): Promise<Hex> => (await ask(to, '/relay', tx)).hash;

/** Hands over a finished proof to be sent at `at` (unix seconds). The ticket is the only way to ask about it or cancel it. */
export const sendLater = (to: RelayerInfo, tx: Tx, at: number, ticket: Hex): Promise<JobState> => ask(to, '/later', { ...tx, at, ticket });
export const newTicket = () => toHex(randomBytes(32));
export const jobState = (to: RelayerInfo, ticket: Hex): Promise<JobState> => ask(to, '/job', { ticket });
export const cancelJob = (to: RelayerInfo, ticket: Hex): Promise<JobState> => ask(to, '/cancel', { ticket });

/** A random second in a window after the chosen delay, so nobody can count back to when it was made. */
export function pickTime(delay: number, now = Date.now() / 1000): number {
  const spread = Math.max(60, Math.round(delay / 2));
  const [r] = crypto.getRandomValues(new Uint32Array(1));
  return Math.floor(now + delay + (r / 2 ** 32) * spread);
}
