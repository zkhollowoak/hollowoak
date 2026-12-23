import { encodeAbiParameters, keccak256, parseAbi, type PublicClient } from 'viem';
import { poolAbi } from './abi.ts';
import { ETH, FIELD, fromBytes, fromHex, nullifier, openCache, sealCache, toBytes, toHex, type Hex, type Keys } from './crypto.ts';
import type { Scanner, Store } from './scan.ts';
import { buildTransaction, chooseNotes, type Artifacts, type OwnedNote, type PoolProof } from './transact.ts';

/**
 * Proof of funds: "whoever made this holds at least this much in the pool", without the balance, the notes or a wallet.
 *
 * It is the pool's own withdrawal proof, but bound to a sentence instead of a payment. The contract computes that
 * binding itself from the payment it is given, so no payment fits and nobody can use the proof to take money.
 * The deployed verifier judges it, so there is no second circuit and no second setup to trust.
 */
export interface FundsProof { chainId: number; pool: Hex; asset: Hex; min: bigint; note: string; proof: PoolProof }
export type FundsVerdict = 'holds' | 'moved' | 'false';

const MAX = 1n << 119n;
export const NOTE_MAX = 120;

const messageOf = (p: Pick<FundsProof, 'chainId' | 'pool' | 'asset' | 'min' | 'note'>) => BigInt(keccak256(encodeAbiParameters(
  [{ type: 'string' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'string' }],
  ['hollowoak/funds/v1', BigInt(p.chainId), p.pool, p.asset, p.min, p.note]))) % FIELD;

export async function proveFunds(o: { chainId: number; pool: Hex; keys: Keys; scan: Scanner; asset: Hex; min: bigint; note: string }, artifacts: Artifacts): Promise<FundsProof> {
  const { chainId, pool, asset, min } = o;
  const note = o.note.trim();
  if (min <= 0n || min >= MAX) throw new Error('The amount must be above zero.');
  if (!note) throw new Error('Say who this is for. Without that, anyone who gets the proof can show it as their own.');
  if (note.length > NOTE_MAX) throw new Error(`Keep the text under ${NOTE_MAX} characters.`);
  await o.scan.sync();
  if (!(await o.scan.verified())) throw new Error('The chain does not confirm what this app read. Wait a moment and try again.');
  const mine = o.scan.ready.filter((n) => BigInt(n.asset) === BigInt(asset));
  if (mine.reduce((s, n) => s + n.amount, 0n) < min) throw new Error('That is more than your ready balance.');
  const inputs = chooseNotes(mine, min);
  if (!inputs) throw new Error('This amount sits in more than two notes. Merge notes first.');
  const { proof } = await buildTransaction({ chainId, pool, keys: o.keys, tree: o.scan.tree, asset, inputs, withdraw: min, message: messageOf({ chainId, pool, asset, min, note }) }, artifacts);
  return { chainId, pool, asset, min, note, proof };
}

const verifierAbi = parseAbi(['function verifyProof(uint256[2] a, uint256[2][2] b, uint256[2] c, uint256[8] signals) view returns (bool)']);

/** Asks the contracts, now. "moved" means the proof was true once, and the money has left those notes since. */
export async function checkFunds(client: PublicClient, d: { chainId: number; pool: Hex; token: Hex }, p: FundsProof): Promise<FundsVerdict> {
  if (p.chainId !== d.chainId || BigInt(p.pool) !== BigInt(d.pool)) throw new Error('This proof is about another pool.');
  if (BigInt(p.asset) !== 0n && BigInt(p.asset) !== BigInt(d.token)) return 'false';
  if (p.min <= 0n || p.min >= MAX) return 'false';
  const { a, b, c, root, nullifiers, commitments } = p.proof;
  // The contract refuses to spend one note twice. Here that has to be checked by hand, or one note would count double.
  if (nullifiers[0] === nullifiers[1]) return 'false';
  const at = { address: d.pool, abi: poolAbi } as const;
  const [verifier, known, ...spent] = await Promise.all([
    client.readContract({ ...at, functionName: 'verifier' }), client.readContract({ ...at, functionName: 'knownRoot', args: [root] }),
    ...nullifiers.map((n) => client.readContract({ ...at, functionName: 'spent', args: [n] })),
  ]);
  if (!known) return 'false';
  const good = await client.readContract({
    address: verifier, abi: verifierAbi, functionName: 'verifyProof',
    args: [a, b, c, [root, FIELD - p.min, BigInt(p.asset), messageOf(p), ...nullifiers, ...commitments]],
  });
  return !good ? 'false' : spent.some(Boolean) ? 'moved' : 'holds';
}

const numbers = (p: PoolProof) => [...p.a, ...p.b[0], ...p.b[1], ...p.c, p.root, ...p.nullifiers, ...p.commitments];

/** Lives after the # of a link. Meant to be shown, so it holds no secret. */
export function encodeFunds(p: FundsProof): string {
  const body = numbers(p.proof).map((x) => toHex(toBytes(x, 32)).slice(2)).join('');
  const s = btoa(String.fromCharCode(...fromHex(body))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `#${new URLSearchParams({ funds: s, min: p.min.toString(), asset: p.asset, chain: String(p.chainId), pool: p.pool, for: p.note })}`;
}

/** Takes a whole link or the part after the #. Null when it is not a proof of funds, an error when it is damaged. */
export function decodeFunds(text: string): FundsProof | null {
  const q = new URLSearchParams(text.trim().replace(/^[^#]*#/, ''));
  const s = q.get('funds');
  if (s === null) return null;
  try {
    const raw = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    if (raw.length !== 13 * 32) throw 0;
    const n = Array.from({ length: 13 }, (_, i) => fromBytes(raw.slice(i * 32, i * 32 + 32)));
    const [min, asset, chain, pool, note] = ['min', 'asset', 'chain', 'pool', 'for'].map((k) => q.get(k) ?? '');
    if (!/^\d{1,37}$/.test(min) || !/^\d{1,10}$/.test(chain) || ![asset, pool].every((x) => /^0x[0-9a-f]{40}$/i.test(x)) || !note || note.length > NOTE_MAX) throw 0;
    return {
      chainId: Number(chain), pool: pool as Hex, asset: asset as Hex, min: BigInt(min), note,
      proof: { a: [n[0], n[1]], b: [[n[2], n[3]], [n[4], n[5]]], c: [n[6], n[7]], root: n[8], nullifiers: [n[9], n[10]], commitments: [n[11], n[12]] },
    };
  } catch { throw new Error('This proof is damaged. Ask for the link again.'); }
}

/** A proof we made. Kept on this device, encrypted, so it can be ended later. */
export interface MadeProof { link: string; nullifiers: string[]; at: number }

export class ProofBook {
  list: MadeProof[] = [];
  private readonly slot: string;
  constructor(private store: Store, pool: Hex, private keys: Keys) {
    this.slot = `funds:${pool.toLowerCase()}:${keys.owner.toString(36)}`;
  }
  async load(): Promise<void> {
    const box = await this.store.get(this.slot).catch(() => undefined);
    try { this.list = box ? JSON.parse(openCache(box, this.keys.view)) : []; } catch { this.list = []; }
  }
  private save = () => this.store.set(this.slot, sealCache(JSON.stringify(this.list), this.keys.view));
  async add(p: FundsProof): Promise<MadeProof> {
    const m = { link: encodeFunds(p), nullifiers: p.proof.nullifiers.map(String), at: Math.floor(Date.now() / 1000) };
    this.list = [m, ...this.list];
    await this.save();
    return m;
  }
  async remove(link: string): Promise<void> {
    this.list = this.list.filter((x) => x.link !== link);
    await this.save();
  }
  over = (m: MadeProof, scan: Scanner) => m.nullifiers.some((n) => scan.isSpent(BigInt(n)));
  /** The notes a proof shows. Paying them to yourself ends the proof and cuts the link to what you do next. */
  notes = (m: MadeProof, scan: Scanner): OwnedNote[] =>
    scan.ready.filter((n) => m.nullifiers.includes(nullifier(this.keys.spend, scan.tree.leaves[n.index], n.index).toString()));
}

export const fundsAsset = (p: Pick<FundsProof, 'asset'>) => (BigInt(p.asset) === BigInt(ETH) ? 'ETH' : 'USDG');
