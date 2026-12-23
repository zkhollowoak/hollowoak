import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { parseEther, parseUnits } from 'viem';
import { poolAbi } from '../sdk/abi.ts';
import { ETH, codeWords, decodeCode, encodeCode, keysFromPhrase, newPhrase } from '../sdk/crypto.ts';
import { Scanner } from '../sdk/scan.ts';
import { buildTransaction, chooseNotes } from '../sdk/transact.ts';
import { artifacts, send, start, stopWorkers, tokenAbi } from './chain.ts';

after(stopWorkers);

test('deposit, private payment and relayed withdrawal, in ETH and USDG', async () => {
  const env = await start();
  const ana = keysFromPhrase(newPhrase());
  const budi = keysFromPhrase(newPhrase());
  const scanA = new Scanner(env.client, env.pool, env.block, ana);
  const scanB = new Scanner(env.client, env.pool, env.block, budi);
  const base = { chainId: 31337, pool: env.pool };
  const root = () => env.client.readContract({ address: env.pool, abi: poolAbi, functionName: 'root' });

  await scanA.sync();
  assert.equal(await root(), scanA.tree.root, 'empty tree matches the contract');

  // ETH in
  const dep = await buildTransaction({ ...base, keys: ana, tree: scanA.tree, asset: ETH, inputs: [], deposit: parseEther('2') }, artifacts);
  const r1 = await send(env, 1, dep, parseEther('2'));
  console.log('gas: deposit', r1.gasUsed);
  await scanA.sync();
  assert.equal(scanA.balance(ETH), parseEther('2'));
  assert.equal(await root(), scanA.tree.root);

  // USDG in, same tree
  const amount = parseUnits('100', 6);
  await env.wallet(1).writeContract({ address: env.token, abi: tokenAbi, functionName: 'mint', args: [env.account(1).address, amount] });
  await env.wallet(1).writeContract({ address: env.token, abi: tokenAbi, functionName: 'approve', args: [env.pool, amount] });
  await send(env, 1, await buildTransaction({ ...base, keys: ana, tree: scanA.tree, asset: env.token, inputs: [], deposit: amount }, artifacts));
  await scanA.sync();
  assert.equal(scanA.balance(env.token), amount);

  // Private payment to Budi's code. The public part says nothing.
  const code = decodeCode(encodeCode(budi));
  assert.equal(codeWords(code), codeWords(budi));
  const pay = await buildTransaction({
    ...base, keys: ana, tree: scanA.tree, asset: env.token,
    inputs: chooseNotes(scanA.notes.filter((n) => n.asset === env.token.toLowerCase()), parseUnits('30', 6))!,
    pay: { to: code, amount: parseUnits('30', 6) },
  }, artifacts);
  assert.equal(pay.ext.asset, ETH);
  assert.equal(pay.ext.amount, 0n);
  const r2 = await send(env, 2, pay);
  console.log('gas: private payment', r2.gasUsed);
  await Promise.all([scanA.sync(), scanB.sync()]);
  assert.equal(scanA.balance(env.token), parseUnits('70', 6));
  assert.equal(scanB.balance(env.token), parseUnits('30', 6));
  assert.equal(scanB.balance(ETH), 0n);

  // Budi leaves through a relayer to an address that never held ETH.
  const fresh = '0x00000000000000000000000000000000000beef1';
  const out = await buildTransaction({
    ...base, keys: budi, tree: scanB.tree, asset: env.token, inputs: scanB.notes,
    withdraw: parseUnits('12', 6), fee: parseUnits('1', 6), recipient: fresh, relayer: env.account(3).address,
  }, artifacts);
  const r3 = await send(env, 3, out);
  console.log('gas: withdrawal', r3.gasUsed);
  await scanB.sync();
  const bal = (who: string) => env.client.readContract({ address: env.token, abi: tokenAbi, functionName: 'balanceOf', args: [who] });
  assert.equal(await bal(fresh), parseUnits('12', 6));
  assert.equal(await bal(env.account(3).address), parseUnits('1', 6));
  assert.equal(scanB.balance(env.token), parseUnits('17', 6));

  // Two notes at once, ETH out
  await scanA.sync();
  const more = await buildTransaction({ ...base, keys: ana, tree: scanA.tree, asset: ETH, inputs: [], deposit: parseEther('1') }, artifacts);
  await send(env, 1, more, parseEther('1'));
  await scanA.sync();
  const all = scanA.notes.filter((n) => n.asset === ETH);
  assert.equal(all.length, 2);
  await send(env, 3, await buildTransaction({
    ...base, keys: ana, tree: scanA.tree, asset: ETH, inputs: all, withdraw: parseEther('3'), recipient: fresh,
  }, artifacts));
  await scanA.sync();
  assert.equal(await env.client.getBalance({ address: fresh }), parseEther('3'));
  assert.equal(scanA.balance(ETH), 0n);
  assert.equal(await env.client.getBalance({ address: env.pool }), 0n);
  assert.equal(await root(), scanA.tree.root);

  // The cache restores the same state, and is dropped when the contract does not know its root.
  const box = new Map<string, Uint8Array>();
  const store = { get: async (k: string) => box.get(k), set: async (k: string, v: Uint8Array) => void box.set(k, v) };
  await new Scanner(env.client, env.pool, env.block, budi, store).sync();
  assert.equal(box.size, 1);
  let read = 0;
  const counting = { ...env.client, getLogs: (q: any) => (read++, assert.ok(q.fromBlock > env.block + 5n), env.client.getLogs(q)) } as any;
  const again = new Scanner(counting, env.pool, env.block, budi, store);
  await again.sync();
  assert.equal(again.balance(env.token), parseUnits('17', 6));
  assert.deepEqual(again.history, scanB.history);
  assert.equal(await again.verified(), true);

  // A viewing key sees what came in, not what was spent.
  const watch = new Scanner(env.client, env.pool, env.block, { owner: budi.owner, view: budi.view, viewPub: budi.viewPub });
  await watch.sync();
  assert.equal(watch.history.length, scanB.history.length);
  assert.ok(watch.history.every((n) => !n.spent));
});
