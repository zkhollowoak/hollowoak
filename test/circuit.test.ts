import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { poseidon1 } from 'poseidon-lite/poseidon1';
import * as snarkjs from 'snarkjs';
import { FIELD as P, commitment, nullifier, type Hex } from '../sdk/crypto.ts';
import { Tree } from '../sdk/tree.ts';
import { artifacts, stopWorkers } from './chain.ts';

// These tests talk to the circuit directly, without the checks in the SDK.
type Row = Map<number, bigint>;
type Input = Record<string, unknown>;
let system: { rows: [Row, Row, Row][]; isInput: (wire: number) => boolean; wires: number };
const s = snarkjs as any;
const mod = (x: bigint) => ((x % P) + P) % P;

const solve = async (input: Input): Promise<bigint[]> => {
  const file = { type: 'mem' };
  await s.wtns.calculate(input, artifacts.wasm, file);
  return (await s.wtns.exportJson(file)).map(BigInt);
};
const at = (row: Row, w: bigint[]) => { let t = 0n; for (const [i, c] of row) t += c * w[i]; return mod(t); };
const holds = (w: bigint[]) => system.rows.every(([a, b, c]) => mod(at(a, w) * at(b, w)) === at(c, w));

const asset = '0x0000000000000000000000000000000000000001' as Hex;
const me = 12345n;
/** Two real notes of 100 and 50 in the tree, both spent into 90 and 60. */
function honest() {
  const notes = [100n, 50n].map((amount, i) => ({ asset, amount, owner: poseidon1([me]), blinding: 7n + BigInt(i) }));
  const tree = new Tree();
  tree.append(notes.map(commitment));
  return build(notes, [0n, 1n], [90n, 60n], tree, 0n);
}
function build(notes: any[], index: bigint[], outAmount: bigint[], tree: Tree, publicAmount: bigint) {
  const outs = outAmount.map((amount, i) => ({ asset, amount, owner: 999n, blinding: 70n + BigInt(i) }));
  return {
    root: tree.root, publicAmount: mod(publicAmount), publicAsset: publicAmount ? 1n : 0n, extDataHash: 42n,
    nullifier: notes.map((n, i) => nullifier(me, commitment(n), index[i] as never)), commitment: outs.map(commitment),
    asset: 1n, inAmount: notes.map((n) => n.amount), inSecret: [me, me], inBlinding: notes.map((n) => n.blinding),
    inIndex: index, inSiblings: [tree.path(0), tree.path(1)],
    outAmount, outOwner: [999n, 999n], outBlinding: outs.map((o) => o.blinding),
  };
}
const refused = (i: Input) => assert.rejects(solve(i), /Assert Failed/);

const inverse = (x: bigint) => {
  let [a, b, u, v] = [mod(x), P, 1n, 0n];
  while (a) { const q = b / a; [a, b, u, v] = [b - q * a, a, v - q * u, u]; }
  return mod(v);
};

/**
 * Finds wires the constraints do not pin down. Takes the derivative of every constraint at one witness and
 * eliminates it as a matrix. A wire without a pivot could take another value near this witness.
 */
function loose(w: bigint[], skip = -1) {
  const users = new Map<number, Set<number>>();
  const rows: Row[] = system.rows.map(([a, b, c], r) => {
    const d: Row = new Map();
    if (r === skip) return d;
    const [va, vb] = [at(a, w), at(b, w)];
    for (const [row, k] of [[a, vb], [b, va], [c, -1n]] as const) {
      for (const [i, x] of row) if (!system.isInput(i)) d.set(i, mod((d.get(i) ?? 0n) + k * x));
    }
    for (const [i, x] of d) {
      if (!x) d.delete(i);
      else if (users.has(i)) users.get(i)!.add(r);
      else users.set(i, new Set([r]));
    }
    return d;
  });
  const fixedBy = new Map<number, number>();
  const live = new Set(rows.flatMap((d, r) => (d.size ? [r] : [])));
  const shortRows = [...live].filter((r) => rows[r].size === 1);
  const rareWires = [...users.keys()].filter((i) => users.get(i)!.size === 1);

  const pivot = (r: number, wire: number) => {
    const from = rows[r];
    const inv = inverse(from.get(wire)!);
    fixedBy.set(wire, r);
    live.delete(r);
    for (const i of from.keys()) users.get(i)!.delete(r);
    for (const u of users.get(wire)!) {
      const to = rows[u];
      const k = mod(-to.get(wire)! * inv);
      for (const [i, x] of from) {
        const next = i === wire ? 0n : mod((to.get(i) ?? 0n) + k * x);
        if (next) { to.set(i, next); if (i !== wire) users.get(i)!.add(u); }
        else if (to.delete(i) && i !== wire) users.get(i)!.delete(u);
      }
      if (to.size === 1) shortRows.push(u);
      if (!to.size) live.delete(u);
    }
    users.delete(wire);
    for (const i of from.keys()) if (users.get(i)?.size === 1) rareWires.push(i);
  };
  while (live.size) {
    const r = shortRows.pop();
    if (r !== undefined) { if (live.has(r) && rows[r].size === 1) pivot(r, rows[r].keys().next().value!); continue; }
    const rare = rareWires.pop();
    if (rare !== undefined) { const u = users.get(rare); if (u?.size === 1) pivot(u.values().next().value!, rare); continue; }
    let best = -1;
    for (const x of live) if (best < 0 || rows[x].size < rows[best].size) best = x;
    let wire = -1;
    for (const i of rows[best].keys()) if (wire < 0 || users.get(i)!.size < users.get(wire)!.size) wire = i;
    pivot(best, wire);
  }
  const free: number[] = [];
  for (let i = 1; i < system.wires; i++) if (!system.isInput(i) && !fixedBy.has(i)) free.push(i);
  return { free, fixedBy };
}

after(stopWorkers);
before(async () => {
  const j = await s.r1cs.exportJson('build/circuit/transact.r1cs');
  const row = (r: Record<string, unknown>): Row => new Map(Object.entries(r).map(([i, c]) => [Number(i), BigInt(c as string)]));
  const named = Number(j.nOutputs) + Number(j.nPubInputs) + Number(j.nPrvInputs);
  system = {
    rows: j.constraints.map((c: any[]) => c.map(row)),
    // The compiler can drop an input that follows from the others, so ask its label map instead of counting.
    isInput: (wire) => Number(j.map[wire]) <= named, wires: Number(j.nVars),
  };
});

test('an honest spend satisfies every constraint', async () => {
  assert.ok(system.rows.length > 10_000);
  assert.ok(holds(await solve(honest())));
});

test('no wire is loose, except one harmless helper per real input', async () => {
  const w = await solve(honest());
  const { free, fixedBy } = loose(w);
  // IsZero() leaves its inverse helper open when the two roots are equal. Its output is still fixed.
  assert.equal(free.length, 2);
  for (const wire of free) {
    const other = [...w];
    other[wire] = 123n;
    assert.ok(holds(other), 'the helper changes nothing else');
  }
  // Control: take away the only constraint that holds one wire, and the search must notice.
  const rowsOf = new Map<number, Set<number>>();
  system.rows.forEach((abc, r) => abc.forEach((x) => { for (const i of x.keys()) rowsOf.set(i, (rowsOf.get(i) ?? new Set()).add(r)); }));
  const wire = [...fixedBy.keys()].find((i) => rowsOf.get(i)!.size === 1)!;
  const [row] = rowsOf.get(wire)!;
  assert.deepEqual(loose(w, row).free.filter((i) => !free.includes(i)), [wire]);
});

test('money cannot be made with negative or wrapped amounts', async () => {
  const good = honest();
  const outs = (outAmount: bigint[]) => ({
    ...good, outAmount, commitment: outAmount.map((amount, i) => commitment({ asset, amount, owner: 999n, blinding: 70n + BigInt(i) })),
  });
  assert.ok(holds(await solve(outs([150n, 0n]))));
  await refused(outs([151n, 0n]));
  await refused(outs([1000n, P - 850n])); // adds up to 150 in the field
  await refused(outs([2n ** 120n, P + 150n - 2n ** 120n]));
});

test('a note has one nullifier', async () => {
  const good = honest();
  const c = commitment({ asset, amount: 100n, owner: poseidon1([me]), blinding: 7n });
  for (const index of [1n, 2n ** 32n, P - 1n]) {
    await refused({ ...good, inIndex: [index, 1n], nullifier: [nullifier(me, c, index as never), good.nullifier[1]] });
  }
  await refused({ ...good, nullifier: [good.nullifier[0] + 1n, good.nullifier[1]] });
});

test('a withdrawal must name the real asset', async () => {
  const good = honest();
  const out = { ...good, publicAmount: P - 50n, publicAsset: 1n, outAmount: [90n, 10n], commitment: [good.commitment[0], commitment({ asset, amount: 10n, owner: 999n, blinding: 71n })] };
  assert.ok(holds(await solve(out)));
  await refused({ ...out, publicAsset: 2n });
  await refused({ ...out, publicAsset: 0n });
});

test('a note that is not in the tree has no value', async () => {
  const good = honest();
  await refused({ ...good, root: good.root + 1n });
  await refused({ ...good, inSiblings: [good.inSiblings[1], good.inSiblings[0]] });
});
