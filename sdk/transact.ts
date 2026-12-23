import { encodeAbiParameters, getAbiItem, keccak256, type Address } from 'viem';
import * as snarkjs from 'snarkjs';
import { poolAbi } from './abi.ts';
import {
  ETH, FIELD, commitment, nullifier, randomField, sealNote, toHex,
  type Hex, type Keys, type Note, type PaymentCode,
} from './crypto.ts';
import { poseidon1 } from 'poseidon-lite/poseidon1';
import { LEVELS, type Tree } from './tree.ts';

export interface OwnedNote extends Note {
  index: number;
  block?: number;
  tx?: Hex;
}

export interface ExtData {
  asset: Hex;
  amount: bigint;
  recipient: Address;
  relayer: Address;
  fee: bigint;
  note0: Hex;
  note1: Hex;
}

export interface PoolProof {
  a: [bigint, bigint];
  b: [[bigint, bigint], [bigint, bigint]];
  c: [bigint, bigint];
  root: bigint;
  nullifiers: [bigint, bigint];
  commitments: [bigint, bigint];
}

/** Paths in Node, URLs in the browser. */
export interface Artifacts {
  wasm: string;
  zkey: string;
}

export interface Request {
  chainId: number;
  pool: Hex;
  keys: Keys;
  tree: Tree;
  asset: Hex;
  /** Notes to spend, at most two. */
  inputs: OwnedNote[];
  /** Added to the pool from the caller's wallet. */
  deposit?: bigint;
  /** Paid out of the pool to `recipient`. */
  withdraw?: bigint;
  recipient?: Address;
  relayer?: Address;
  fee?: bigint;
  /** Private payment inside the pool. */
  pay?: { to: PaymentCode; amount: bigint };
  /** Binds the proof to this instead of a payment. The contract can then never accept it. See funds.ts. */
  message?: bigint;
}

const extType = getAbiItem({ abi: poolAbi, name: 'extDataHash' }).inputs[0];

export const extDataHash = (chainId: number, pool: Hex, ext: ExtData) =>
  BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }, extType], [BigInt(chainId), pool, ext]))) % FIELD;

export async function buildTransaction(req: Request, artifacts: Artifacts) {
  const { keys, tree, asset, inputs } = req;
  const { deposit = 0n, withdraw = 0n, fee = 0n } = req;
  if (inputs.length > 2) throw new Error('A transaction can spend two notes at most.');
  if ([deposit, withdraw, fee].some((x) => x < 0n) || (deposit > 0n && (withdraw > 0n || fee > 0n))) throw new Error('Bad amounts.');

  const paid = req.pay?.amount ?? 0n;
  const change = inputs.reduce((s, n) => s + n.amount, 0n) + deposit - withdraw - fee - paid;
  if (change < 0n || paid < 0n) throw new Error('Not enough in the chosen notes.');

  const mine: PaymentCode = { owner: keys.owner, viewPub: keys.viewPub };
  const outs = [
    { to: req.pay?.to ?? mine, amount: paid },
    { to: mine, amount: change },
  ];
  // Random order, so position does not tell payment from change.
  if (crypto.getRandomValues(new Uint8Array(1))[0] & 1) outs.reverse();
  const notes: Note[] = outs.map((o) => ({ asset, amount: o.amount, owner: o.to.owner, blinding: randomField() }));
  const sealed = notes.map((n, i) => toHex(sealNote(n, outs[i].to.viewPub)));

  // Padding inputs use throwaway keys, so their nullifiers look like any other.
  const ins = [0, 1].map((i) => {
    const n = inputs[i];
    if (n) return { note: n as Note, index: n.index, secret: keys.spend, path: tree.path(n.index) };
    return { note: { asset, amount: 0n, owner: 0n, blinding: randomField() }, index: 0, secret: randomField(), path: Array<bigint>(LEVELS).fill(0n) };
  });
  const nullifiers = ins.map((x) => nullifier(x.secret, commitment({ ...x.note, owner: poseidon1([x.secret]) }), x.index)) as [bigint, bigint];
  const commitments = notes.map(commitment) as [bigint, bigint];

  const crosses = deposit + withdraw + fee > 0n;
  const ext: ExtData = {
    asset: crosses ? asset : ETH,
    amount: deposit > 0n ? deposit : -withdraw,
    recipient: req.recipient ?? ETH,
    relayer: req.relayer ?? ETH,
    fee,
    note0: sealed[0],
    note1: sealed[1],
  };
  const root = tree.root;
  const witness = {
    root,
    publicAmount: (deposit - withdraw - fee + FIELD) % FIELD,
    publicAsset: BigInt(ext.asset),
    extDataHash: req.message ?? extDataHash(req.chainId, req.pool, ext),
    nullifier: nullifiers,
    commitment: commitments,
    asset: BigInt(asset),
    inAmount: ins.map((x) => x.note.amount),
    inSecret: ins.map((x) => x.secret),
    inBlinding: ins.map((x) => x.note.blinding),
    inIndex: ins.map((x) => BigInt(x.index)),
    inSiblings: ins.map((x) => x.path),
    outAmount: notes.map((n) => n.amount),
    outOwner: notes.map((n) => n.owner),
    outBlinding: notes.map((n) => n.blinding),
  };
  const { proof: g } = await snarkjs.groth16.fullProve(witness as never, artifacts.wasm, artifacts.zkey);
  const n = (x: string) => BigInt(x);
  const proof: PoolProof = {
    a: [n(g.pi_a[0]), n(g.pi_a[1])],
    b: [[n(g.pi_b[0][1]), n(g.pi_b[0][0])], [n(g.pi_b[1][1]), n(g.pi_b[1][0])]],
    c: [n(g.pi_c[0]), n(g.pi_c[1])],
    root, nullifiers, commitments,
  };
  return { proof, ext, notes };
}

/** Smallest set of at most two notes that covers the target. */
export function chooseNotes(notes: OwnedNote[], target: bigint): OwnedNote[] | null {
  const sorted = [...notes].sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0));
  const one = sorted.find((n) => n.amount >= target);
  if (one) return [one];
  let best: OwnedNote[] | null = null;
  for (let lo = 0, hi = sorted.length - 1; lo < hi; ) {
    const sum = sorted[lo].amount + sorted[hi].amount;
    if (sum < target) lo++;
    else {
      if (!best || sum < best[0].amount + best[1].amount) best = [sorted[lo], sorted[hi]];
      hi--;
    }
  }
  return best;
}
