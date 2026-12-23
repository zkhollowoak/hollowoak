import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { parseEther, toFunctionSelector } from 'viem';
import { ETH, FIELD, keysFromPhrase, newPhrase } from '../sdk/crypto.ts';
import { Scanner } from '../sdk/scan.ts';
import { buildTransaction } from '../sdk/transact.ts';
import { artifacts, send, start, stopWorkers, type Env } from './chain.ts';

const one = parseEther('1');
const thief = '0x000000000000000000000000000000000000dEaD';
const honest = '0x00000000000000000000000000000000000beef1';
const ana = keysFromPhrase(newPhrase());
let env: Env;
let scan: Scanner;
let base: { chainId: number; pool: `0x${string}`; keys: typeof ana; tree: Scanner['tree']; asset: typeof ETH };
let good: Awaited<ReturnType<typeof buildTransaction>>;

after(stopWorkers);
before(async () => {
  env = await start({ ethCap: 3n * one, days: 10 });
  scan = new Scanner(env.client, env.pool, env.block, ana);
  base = { chainId: 31337, pool: env.pool, keys: ana, tree: scan.tree, asset: ETH };
  await send(env, 1, await buildTransaction({ ...base, inputs: [], deposit: 2n * one }, artifacts), 2n * one);
  await scan.sync();
  good = await buildTransaction({ ...base, inputs: scan.notes, withdraw: one, recipient: honest, relayer: env.account(3).address, fee: 1000n }, artifacts);
});

/** Checks the exact custom error by its 4-byte selector. */
const fails = (p: Promise<unknown>, name: string) =>
  assert.rejects(p, (e: any) => {
    const seen = [e, e.cause, e.cause?.cause, e.cause?.cause?.cause].map((x) => `${x?.message} ${x?.details}`).join(' ');
    assert.ok(seen.includes(`return data: ${toFunctionSelector(`${name}()`)})`), `expected ${name}, got ${seen.slice(-300)}`);
    return true;
  });

test('nothing in a relayed withdrawal can be changed', async () => {
  const { proof, ext } = good;
  await fails(send(env, 2, { proof, ext: { ...ext, recipient: thief } }), 'BadProof');
  await fails(send(env, 2, { proof, ext: { ...ext, relayer: thief } }), 'BadProof');
  await fails(send(env, 2, { proof, ext: { ...ext, fee: 2000n } }), 'BadProof');
  await fails(send(env, 2, { proof, ext: { ...ext, amount: -2n * one } }), 'BadProof');
  await fails(send(env, 2, { proof, ext: { ...ext, asset: env.token } }), 'BadProof');
  await fails(send(env, 2, { proof, ext: { ...ext, note0: ext.note1 } }), 'BadProof');
  await fails(send(env, 2, { proof, ext: { ...ext, note0: '0x' } }), 'BadNote');
  await fails(send(env, 2, { proof: { ...proof, commitments: [1n, 2n] }, ext }), 'BadProof');
  await fails(send(env, 2, { proof: { ...proof, root: 7n }, ext }), 'UnknownRoot');
  await fails(send(env, 2, { proof: { ...proof, nullifiers: [proof.nullifiers[0], proof.nullifiers[0]] }, ext }), 'Spent');
});

test('a proof from another chain or pool is refused', async () => {
  const req = { ...base, inputs: scan.notes, withdraw: one, recipient: honest } as const;
  await fails(send(env, 2, await buildTransaction({ ...req, chainId: 4663 }, artifacts)), 'BadProof');
  await fails(send(env, 2, await buildTransaction({ ...req, pool: env.token }, artifacts)), 'BadProof');
});

test('the circuit refuses notes that are not yours, not real, or do not add up', async () => {
  const [n] = scan.notes;
  const mallory = keysFromPhrase(newPhrase());
  await assert.rejects(buildTransaction({ ...base, keys: mallory, inputs: [n], withdraw: one, recipient: thief }, artifacts), /Assert Failed/);
  await assert.rejects(buildTransaction({ ...base, inputs: [{ ...n, amount: 50n * one }], withdraw: 50n * one, recipient: thief }, artifacts), /Assert Failed/);
  await assert.rejects(buildTransaction({ ...base, inputs: [n], withdraw: 3n * one, recipient: thief }, artifacts), /Not enough/);
  // Relabelling ETH as USDG
  await assert.rejects(buildTransaction({ ...base, asset: env.token, inputs: [n], withdraw: one, recipient: thief }, artifacts), /Assert Failed/);
});

test('the same note twice in one transaction is refused', async () => {
  const [n] = scan.notes;
  const twice = await buildTransaction({ ...base, inputs: [n, n], withdraw: 3n * one, recipient: thief }, artifacts);
  await fails(send(env, 2, twice), 'Spent');
});

test('the good withdrawal still works once, and only once', async () => {
  await send(env, 3, good);
  assert.equal(await env.client.getBalance({ address: honest }), one);
  await fails(send(env, 3, good), 'Spent');
  // Same nullifier in a second encoding
  const p = { ...good.proof, nullifiers: [good.proof.nullifiers[0] + FIELD, good.proof.nullifiers[1] + FIELD] };
  await fails(send(env, 3, { proof: p, ext: good.ext }), 'BadProof');
});

test('caps and value checks hold', async () => {
  await scan.sync();
  const big = await buildTransaction({ ...base, inputs: [], deposit: 3n * one }, artifacts);
  await fails(send(env, 1, big, 3n * one), 'CapReached');
  await fails(send(env, 1, big, one), 'BadValue');
});

test('after the end date deposits stop and withdrawals continue', async () => {
  const late = await buildTransaction({ ...base, inputs: [], deposit: 1n }, artifacts);
  await env.provider.send('evm_increaseTime', [11 * 86_400]);
  await env.provider.send('evm_mine', []);
  await fails(send(env, 1, late, 1n), 'DepositsClosed');
  const r = await send(env, 1, await buildTransaction({ ...base, inputs: scan.notes, withdraw: scan.balance(ETH), recipient: honest }, artifacts));
  assert.equal(r.status, 'success');
});
