import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { toFunctionSelector, toHex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { poolAbi } from '../sdk/abi.ts';
import { Hollowoak } from '../sdk/client.ts';
import { ETH, newPhrase } from '../sdk/crypto.ts';
import { checkFunds, decodeFunds, encodeFunds, proveFunds, type FundsProof } from '../sdk/funds.ts';
import { buildTransaction } from '../sdk/transact.ts';
import { fileStore } from '../scripts/open.ts';
import { artifacts, start, startRelayer, stopWorkers, type Env } from './chain.ts';

let env: Env;
let relayer: Awaited<ReturnType<typeof startRelayer>>;
let ana: Hollowoak;
let link: string;
const verdict = (p: FundsProof) => checkFunds(env.client as never, relayer.deployment as never, p);

before(async () => {
  env = await start();
  relayer = await startRelayer(env, 18_801);
  ana = new Hollowoak({ deployment: relayer.deployment, phrase: newPhrase(), artifacts, store: fileStore(`${relayer.dir}/ana`),
    walletKey: toHex(mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 1 }).getHdKey().privateKey!) });
  await ana.deposit('0.3', 'ETH');
  await ana.deposit('0.2', 'ETH');
});
after(async () => { await relayer?.stop(); await stopWorkers(); });

test('a proof over two notes holds, and says only the lower limit', async () => {
  link = await ana.proveFunds('0.45', 'ETH', 'For Ben, about the house & garden');
  assert.deepEqual(await ana.checkFunds(`https://x/tools.html${link}`), { verdict: 'holds', atLeast: '0.45', asset: 'ETH', note: 'For Ben, about the house & garden' });
  assert.ok(link.length < 1000);
  await assert.rejects(ana.proveFunds('0.51', 'ETH', 'x'), /more than your ready balance/);
  await assert.rejects(ana.proveFunds('0.1', 'ETH', ' '), /who this is for/);
});

test('nothing in a proof can be changed', async () => {
  const p = decodeFunds(link)!;
  assert.equal(await verdict(p), 'holds');
  assert.equal(await verdict({ ...p, min: p.min + 1n }), 'false');
  assert.equal(await verdict({ ...p, min: p.min - 1n }), 'false');
  assert.equal(await verdict({ ...p, note: 'For Eve' }), 'false');
  assert.equal(await verdict({ ...p, asset: relayer.deployment.token }), 'false');
  assert.equal(await verdict({ ...p, proof: { ...p.proof, root: p.proof.root + 1n } }), 'false');
  assert.equal(await verdict({ ...p, proof: { ...p.proof, nullifiers: [p.proof.nullifiers[1], p.proof.nullifiers[0]] } }), 'false');
  assert.deepEqual(decodeFunds(encodeFunds(p)), p);
  assert.throws(() => decodeFunds(link.replace('funds=', 'funds=A')), /damaged/);
  assert.equal(decodeFunds('#pay=x'), null);
});

test('one note cannot count twice', async () => {
  const note = ana.scan.ready.find((n) => n.amount === 300_000_000_000_000_000n)!;
  const real = await proveFunds({ chainId: env.chain.id, pool: env.pool, keys: ana.keys, scan: ana.scan, asset: ETH, min: note.amount, note: 'x' }, artifacts);
  // The honest path never picks a note twice, so this goes around it.
  const scan = { sync: async () => {}, verified: async () => true, ready: [note, { ...note }], tree: ana.scan.tree } as never;
  const twice = await proveFunds({ chainId: env.chain.id, pool: env.pool, keys: ana.keys, scan, asset: ETH, min: note.amount * 2n, note: 'x' }, artifacts);
  assert.equal(await verdict(real), 'holds');
  assert.equal(twice.proof.nullifiers[0], twice.proof.nullifiers[1]);
  assert.equal(await verdict(twice), 'false');
});

test('a proof cannot be turned into a withdrawal', async () => {
  const p = decodeFunds(link)!;
  const thief = '0x00000000000000000000000000000000000Bee77' as const;
  const shape = await buildTransaction({ chainId: env.chain.id, pool: env.pool, keys: ana.keys, tree: ana.scan.tree, asset: ETH, inputs: ana.scan.ready.slice(0, 2), withdraw: p.min, recipient: thief }, artifacts);
  await assert.rejects(env.client.simulateContract({ address: env.pool, abi: poolAbi, functionName: 'transact', args: [p.proof, shape.ext], account: thief }), (e: Error) => e.message.includes(toFunctionSelector('BadProof()')) || e.message.includes('BadProof'));
});

test('ending a proof moves its notes, and the proof says so', async () => {
  const before = Number((await ana.balance()).ETH.total);
  await ana.endProof(link);
  assert.equal((await ana.checkFunds(link)).verdict, 'moved');
  assert.equal((await ana.proofs())[0].over, true);
  assert.ok(Number((await ana.balance()).ETH.total) > before - 0.001);
  await assert.rejects(ana.endProof(link), /moved already/);
});
