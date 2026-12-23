import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { parseAbi } from 'viem';
import { poolAbi } from '../sdk/abi.ts';
import { ETH, keysFromPhrase, newPhrase, type Hex } from '../sdk/crypto.ts';
import { Scanner } from '../sdk/scan.ts';
import { buildTransaction, chooseNotes } from '../sdk/transact.ts';
import { artifacts, send, start, stopWorkers, tokenAbi, type Env } from './chain.ts';

// A fixed seed makes a failure repeatable. Set SEED to try another run.
let seed = Number(process.env.SEED ?? 4663);
const STEPS = Number(process.env.STEPS ?? 24);
const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };

const people = [0, 1].map(() => keysFromPhrase(newPhrase()));
let env: Env;
let scans: Scanner[];
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);

after(stopWorkers);
before(async () => {
  env = await start();
  scans = people.map((k) => new Scanner(env.client, env.pool, env.block, k));
  for (const [functionName, args] of [['mint', [env.account(1).address, 10n ** 10n]], ['approve', [env.pool, 10n ** 10n]]] as const) {
    const hash = await env.wallet(1).writeContract({ address: env.token, abi: tokenAbi, functionName, args } as any);
    await env.client.waitForTransactionReceipt({ hash });
  }
});

test('after every random step the pool holds exactly what its notes are worth', async () => {
  const done = { deposit: 0, pay: 0, withdraw: 0 };
  for (let step = 0; step < STEPS; step++) {
    const who = random(2);
    const asset: Hex = random(2) ? env.token : ETH;
    const scan = scans[who];
    const have = scan.balance(asset);
    const base = { chainId: 31337, pool: env.pool, keys: people[who], tree: scan.tree, asset };
    const fee = have > 0n ? BigInt(random(3)) : 0n;
    const amount = have > fee ? 1n + (have - fee) * BigInt(random(1000)) / 1000n : 0n;
    const inputs = amount && amount + fee <= have ? chooseNotes(scan.notes.filter((n) => n.asset.toLowerCase() === asset.toLowerCase()), amount + fee) : null;
    const relayer = fee ? env.account(3).address : undefined;
    if (!inputs || random(3) === 0) {
      const deposit = 1n + BigInt(random(1_000_000));
      await send(env, 1, await buildTransaction({ ...base, inputs: [], deposit }, artifacts), asset === ETH ? deposit : 0n);
      done.deposit++;
    } else if (random(2)) {
      const to = people[1 - who];
      await send(env, 2, await buildTransaction({ ...base, inputs, fee, relayer, pay: { to, amount } }, artifacts));
      done.pay++;
    } else {
      await send(env, 2, await buildTransaction({ ...base, inputs, fee, relayer, withdraw: amount, recipient: env.account(4).address }, artifacts));
      done.withdraw++;
    }
    await Promise.all(scans.map((x) => x.sync()));
    const root = await env.client.readContract({ address: env.pool, abi: poolAbi, functionName: 'root' });
    for (const x of scans) assert.equal(x.tree.root, root);
    for (const a of [ETH, env.token] as Hex[]) {
      const [held, real] = await Promise.all([
        env.client.readContract({ address: env.pool, abi: poolAbi, functionName: 'held', args: [a] }),
        a === ETH ? env.client.getBalance({ address: env.pool }) : env.client.readContract({ address: a, abi: erc20, functionName: 'balanceOf', args: [env.pool] }),
      ]);
      assert.equal(held, real, `step ${step}`);
      assert.equal(scans.reduce((t, x) => t + x.balance(a), 0n), held, `step ${step}`);
    }
  }
  assert.ok(done.deposit && done.pay && done.withdraw, JSON.stringify(done));
});
