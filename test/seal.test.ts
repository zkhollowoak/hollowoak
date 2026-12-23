import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeWords, keysFromPhrase, newPhrase, signerWords } from '../sdk/crypto.ts';
import { quantumCheck } from '../sdk/quantum.ts';
import { readSealedText, seal, sealedText, unseal } from '../sdk/seal.ts';

const a = keysFromPhrase(newPhrase());
const b = keysFromPhrase(newPhrase());
const text = (s: string) => new TextEncoder().encode(s);

test('only the receiver opens it, and sees who signed', () => {
  const box = seal(b, text('meet at the oak'), { sign: a });
  const r = unseal(readSealedText(`${sealedText(box).slice(0, 700)}\n ${sealedText(box).slice(700)}`), b);
  assert.equal(new TextDecoder().decode(r.data), 'meet at the oak');
  assert.equal(r.from, signerWords(a));
  assert.notEqual(r.from, codeWords(a));
  assert.equal(r.name, null);
  assert.throws(() => unseal(box, a), /somebody else/);
  assert.equal(unseal(seal(b, text('x')), b).from, null);
});

test('a file keeps its name and bytes, and any change is caught', () => {
  const data = new Uint8Array(300_000).map((_, i) => i * 7);
  const box = seal(b, data, { name: 'plan.pdf', sign: a });
  const r = unseal(box, b);
  assert.equal(r.name, 'plan.pdf');
  assert.deepEqual(r.data, data);
  for (const at of [9, 1110, 1140, box.length - 1]) {
    const t = box.slice();
    t[at] ^= 1;
    assert.throws(() => unseal(t, b));
  }
  assert.throws(() => unseal(box.slice(0, 500), b), /not something sealed/);
  assert.throws(() => readSealedText('hello'), /oakseal1/);
  assert.throws(() => seal(b, new Uint8Array()), /nothing to seal/);
});

test('short messages all have one size', () => {
  assert.equal(seal(b, text('yes')).length, seal(b, text('no, not before the winter')).length);
  assert.equal(seal(b, text('yes'), { sign: a }).length, seal(b, text('no'), { sign: a }).length);
});

test('one transaction on one chain shows the key everywhere', async () => {
  const chains = ['one', 'two'].map((chain) => ({ chain, coin: 'ETH', rpc: chain }));
  const who = '0x00000000000000000000000000000000000Bee77';
  const world = (x: Record<string, { n?: number; code?: string } | null>) => (rpc: string) => ({
    getTransactionCount: async () => { if (!x[rpc]) throw new Error('down'); return x[rpc]!.n ?? 0; },
    getCode: async () => x[rpc]?.code, getBalance: async () => 5n,
  }) as never;
  const state = async (x: Parameters<typeof world>[0]) => (await quantumCheck(who, chains, world(x))).state;
  assert.equal(await state({ one: {}, two: {} }), 'unseen');
  assert.equal(await state({ one: {}, two: { n: 1 } }), 'shown');
  assert.equal(await state({ one: null, two: { n: 1 } }), 'shown');
  assert.equal(await state({ one: null, two: {} }), 'unknown', 'silence is not an all-clear');
  assert.equal(await state({ one: {}, two: { code: '0x6001', n: 1 } }), 'contract');
  assert.equal(await state({ one: {}, two: { code: `0xef0100${'11'.repeat(20)}` } }), 'shown', 'EIP-7702 needs a signature');
});
