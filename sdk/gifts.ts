import type { Address } from 'viem';
import { commitment, fromHex, giftPhrase, keysFromPhrase, nullifier, openCache, sealCache, toHex, type Hex, type Keys, type PaymentCode } from './crypto.ts';
import type { RelayerInfo } from './relay.ts';
import type { Scanner, Store } from './scan.ts';
import { buildTransaction, type Artifacts } from './transact.ts';

type Tx = Awaited<ReturnType<typeof buildTransaction>>;

/** A link we made. Kept on this device, encrypted, so the money can be taken back. */
export interface SentGift { secret: Hex; commit: string; asset: Hex; amount: string; at: number; memo?: string }
export type GiftState = 'missing' | 'waiting' | 'taken';

export const giftKeys = (secret: Uint8Array) => keysFromPhrase(giftPhrase(secret));

export class GiftBook {
  list: SentGift[] = [];
  private readonly slot: string;

  constructor(private store: Store, pool: Hex, private keys: Keys) {
    this.slot = `gifts:${pool.toLowerCase()}:${keys.owner.toString(36)}`;
  }

  async load(): Promise<void> {
    const box = await this.store.get(this.slot).catch(() => undefined);
    try { this.list = box ? JSON.parse(openCache(box, this.keys.view)) : []; } catch { this.list = []; }
  }

  /** Call this before the money moves. A link that was never written down is money nobody can reach. */
  async add(secret: Uint8Array, tx: Tx, g: Pick<SentGift, 'amount' | 'memo'>): Promise<void> {
    const owner = giftKeys(secret).owner;
    const note = tx.notes.find((n) => n.owner === owner)!;
    this.list = [{ ...g, secret: toHex(secret), commit: commitment(note).toString(), asset: note.asset, at: Math.floor(Date.now() / 1000) }, ...this.list];
    await this.save();
  }

  async remove(secret: Hex): Promise<void> {
    this.list = this.list.filter((g) => g.secret !== secret);
    await this.save();
  }

  /** Reads what our own scan already holds, so it costs no request. */
  state(g: SentGift, scan: Scanner): GiftState {
    const commit = BigInt(g.commit);
    const index = scan.tree.leaves.indexOf(commit);
    if (index < 0) return 'missing';
    return scan.isSpent(nullifier(giftKeys(fromHex(g.secret)).spend, commit, index)) ? 'taken' : 'waiting';
  }

  private save = () => this.store.set(this.slot, sealCache(JSON.stringify(this.list), this.keys.view));
}

/** What a balance would give after fees, per asset. */
export function takeable(scan: Scanner, feeOf: (asset: Hex) => bigint): { asset: Hex; amount: bigint }[] {
  const assets = [...new Set(scan.ready.map((n) => n.asset))];
  return assets.map((asset) => {
    const sums = pairs(scan, asset).map((p) => p.reduce((t, n) => t + n.amount, 0n) - feeOf(asset)).filter((x) => x > 0n);
    return { asset, amount: sums.reduce((t, x) => t + x, 0n) };
  }).filter((x) => x.amount > 0n);
}

const pairs = (scan: Scanner, asset: Hex) => {
  const mine = scan.ready.filter((n) => BigInt(n.asset) === BigInt(asset)).sort((a, b) => (a.amount > b.amount ? -1 : 1));
  return Array.from({ length: Math.ceil(mine.length / 2) }, (_, i) => mine.slice(i * 2, i * 2 + 2));
};

export const emptyReason = (scan: Scanner) => (scan.notes.length ? 'This link holds less than the fee for taking it.'
  : scan.history.length ? 'Somebody already took this money.' : 'There is no money behind this link yet. Try again in a minute.');

/** Moves everything a balance holds to a payment code (private) or a 0x address (public). */
export async function takeAll(o: {
  chainId: number; pool: Hex; keys: Keys; scan: Scanner; artifacts: Artifacts; to: PaymentCode | Address;
  /** Null sends without a fee. `send` then has to use a wallet of its own. */
  relayer: RelayerInfo | null; send: (tx: Tx) => Promise<Hex>;
}): Promise<{ asset: Hex; amount: bigint; hash: Hex }[]> {
  await o.scan.sync();
  if (!(await o.scan.verified())) throw new Error('The chain does not confirm what was read. Wait a moment and try again.');
  const feeOf = (asset: Hex) => (!o.relayer ? 0n : BigInt(asset) === 0n ? o.relayer.ethFee : o.relayer.tokenFee);
  const out: { asset: Hex; amount: bigint; hash: Hex }[] = [];
  for (const { asset } of takeable(o.scan, feeOf)) {
    for (const inputs of pairs(o.scan, asset)) {
      const fee = feeOf(asset);
      const amount = inputs.reduce((t, n) => t + n.amount, 0n) - fee;
      if (amount <= 0n) continue;
      const tx = await buildTransaction({
        chainId: o.chainId, pool: o.pool, keys: o.keys, tree: o.scan.tree, asset, inputs, fee, relayer: o.relayer?.address,
        ...(typeof o.to === 'string' ? { withdraw: amount, recipient: o.to } : { pay: { to: o.to, amount } }),
      }, o.artifacts);
      out.push({ asset, amount, hash: await o.send(tx) });
    }
  }
  if (!out.length) throw new Error(emptyReason(o.scan));
  await o.scan.sync();
  return out;
}
