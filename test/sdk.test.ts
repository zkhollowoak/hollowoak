import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FIELD, NOTE_BYTES, codeWords, commitment, decodeCode, decodeRequest, decodeViewKey, encodeCode, encodeRequest, encodeViewKey,
  keysFromPhrase, makeReceipt, newPhrase, openNote, randomField, receiptMatches, receiptSigner, sealNote, signReceipt, signerWords, validPhrase,
} from '../sdk/crypto.ts';
import { LEVELS, Tree } from '../sdk/tree.ts';
import { chooseNotes } from '../sdk/transact.ts';
import { poseidon2 } from 'poseidon-lite/poseidon2';

const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168' as const;
const a = keysFromPhrase(newPhrase());
const b = keysFromPhrase(newPhrase());
const note = (owner = a.owner) => ({ asset: USDG, amount: 12_500_000n, owner, blinding: randomField() });

test('keys are repeatable from the phrase and differ between phrases', () => {
  const p = newPhrase();
  assert.deepEqual(keysFromPhrase(p), keysFromPhrase(`  ${p.toUpperCase()} `));
  assert.notEqual(a.owner, b.owner);
  assert.ok(validPhrase(p));
  assert.ok(!validPhrase(p.split(' ').slice(1).join(' ')));
});

test('payment code round-trips and rejects any damage', () => {
  const code = encodeCode(a);
  const back = decodeCode(`${code.slice(0, 50)}\n${code.slice(50)}`);
  assert.equal(back.owner, a.owner);
  assert.deepEqual(back.viewPub, a.viewPub);
  assert.equal(codeWords(back).split(' ').length, 6);
  assert.notEqual(codeWords(a), codeWords(b));
  for (const at of [10, 700, code.length - 3]) {
    const c = code[at] === 'A' ? 'B' : 'A';
    assert.throws(() => decodeCode(code.slice(0, at) + c + code.slice(at + 1)));
  }
  assert.throws(() => decodeCode(code.slice(0, -1)));
  assert.throws(() => decodeCode('hello'));
});

test('only the receiver opens a note, and only on its own leaf', () => {
  const n = note();
  const c = commitment(n);
  const s = sealNote(n, a.viewPub);
  assert.equal(s.length, NOTE_BYTES);
  assert.deepEqual(openNote(s, c, a), n);
  assert.equal(openNote(s, c, b), null);
  assert.equal(openNote(s, c + 1n, a), null);
  for (const at of [5, 1090, 1130, NOTE_BYTES - 1]) { // ML-KEM part, X25519 part, nonce, tag
    const t = s.slice();
    t[at] ^= 1;
    assert.equal(openNote(t, c, a), null);
  }
});

test('a note for another owner is refused even if it decrypts', () => {
  const n = note(b.owner);
  assert.equal(openNote(sealNote(n, a.viewPub), commitment(n), a), null);
});

test('receipts open one note and cannot be bent to another amount', () => {
  const n = note();
  const leaves = [1n, commitment(n)];
  const r = makeReceipt(1, USDG, 1, n);
  assert.ok(receiptMatches(r, 1, USDG, leaves));
  assert.ok(!receiptMatches({ ...r, amount: '1' }, 1, USDG, leaves));
  assert.ok(!receiptMatches({ ...r, amount: (n.amount + FIELD).toString() }, 1, USDG, leaves));
  assert.ok(!receiptMatches({ ...r, index: 0 }, 1, USDG, leaves));
  assert.ok(!receiptMatches(r, 2, USDG, leaves));
});

test('tree paths rebuild the root however leaves arrive', () => {
  const leaves = Array.from({ length: 14 }, (_, i) => BigInt(i + 1));
  const one = new Tree();
  one.append(leaves);
  const many = new Tree();
  for (let i = 0; i < 14; i += 2) many.append(leaves.slice(i, i + 2));
  assert.equal(one.root, many.root);
  for (const i of [0, 5, 13]) {
    let node = leaves[i];
    one.path(i).forEach((s, l) => (node = (i >> l) & 1 ? poseidon2([s, node]) : poseidon2([node, s])));
    assert.equal(node, one.root);
  }
  assert.equal(one.path(0).length, LEVELS);
});

test('note choice uses one note when it can, else the tightest pair', () => {
  const ns = [1n, 5n, 7n, 20n].map((amount, index) => ({ ...note(), amount, index }));
  const pick = (t: bigint) => chooseNotes(ns, t)?.map((n) => n.amount).sort((x, y) => Number(x - y));
  assert.deepEqual(pick(6n), [7n]);
  assert.deepEqual(pick(21n), [1n, 20n]);
  assert.deepEqual(pick(26n), [7n, 20n]);
  assert.equal(pick(28n), undefined);
});

test('signed receipts name their signer and break when edited', () => {
  const r = signReceipt(makeReceipt(1, USDG, 1, note()), a);
  assert.equal(receiptSigner(r), signerWords(a));
  assert.notEqual(signerWords(a), signerWords(b));
  assert.throws(() => receiptSigner({ ...r, amount: '1' }), /not valid/);
  assert.throws(() => receiptSigner({ ...r, by: signReceipt(r, b).by }), /not valid/);
  assert.throws(() => receiptSigner({ ...r, by: undefined }), /not valid/);
  assert.equal(receiptSigner({ ...r, by: undefined, sig: undefined }), null);
});

test('a viewing key opens notes but holds no spend secret', () => {
  const v = decodeViewKey(encodeViewKey(a));
  const n = note();
  assert.deepEqual(openNote(sealNote(n, a.viewPub), commitment(n), v), n);
  assert.ok(!('spend' in v));
  assert.throws(() => decodeViewKey(encodeViewKey(a).slice(0, -2)));
  assert.throws(() => decodeViewKey(encodeCode(a)));
});

test('payment requests survive a link and drop bad fields', () => {
  const code = encodeCode(a);
  assert.deepEqual(decodeRequest(encodeRequest({ code, amount: '12.5', asset: 'USDG', memo: 'Rent & food' })), { code, amount: '12.5', asset: 'USDG', memo: 'Rent & food' });
  assert.equal(decodeRequest(encodeRequest({ code, amount: '-5' }))!.amount, undefined);
  assert.equal(decodeRequest('#hidden'), null);
  assert.throws(() => decodeRequest(encodeRequest({ code: code.slice(0, -5) })));
});
