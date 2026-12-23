import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { parseEther } from 'viem';
import { ETH, keysFromPhrase, newPhrase, type Hex } from '../sdk/crypto.ts';
import { Scanner } from '../sdk/scan.ts';
import { buildTransaction } from '../sdk/transact.ts';
import { artifacts, send, start, startRelayer, stopWorkers, type Env } from './chain.ts';

const ana = keysFromPhrase(newPhrase());
let env: Env;
let relayer: Awaited<ReturnType<typeof startRelayer>>;
let scan: Scanner;
let info: { address: Hex; ethFee: string };

const body = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
const relay = async (x: unknown) => {
  const r = await fetch(`${relayer.url}/relay`, { method: 'POST', body: body(x) });
  return { status: r.status, ...(await r.json()) } as { status: number; hash?: Hex; error?: string };
};
const withdraw = async (recipient: Hex, fee: bigint) => {
  await scan.sync();
  return buildTransaction({
    chainId: 31337, pool: env.pool, keys: ana, tree: scan.tree, asset: ETH, inputs: [scan.notes[0]],
    withdraw: 1000n, recipient, relayer: info.address, fee,
  }, artifacts);
};

before(async () => {
  env = await start();
  relayer = await startRelayer(env, 18_787);
  info = relayer.info;
  scan = new Scanner(env.client, env.pool, env.block, ana);
  const one = parseEther('1');
  await send(env, 1, await buildTransaction({ chainId: 31337, pool: env.pool, keys: ana, tree: scan.tree, asset: ETH, inputs: [], deposit: one }, artifacts), one);
});
after(async () => {
  await relayer?.stop();
  await stopWorkers();
});

test('sends a paid withdrawal once', async () => {
  const to = '0x00000000000000000000000000000000000beef2';
  const tx = await withdraw(to, BigInt(info.ethFee));
  assert.equal((await relay(tx)).status, 200);
  assert.equal(await env.client.getBalance({ address: to }), 1000n);
  assert.match((await relay(tx)).error!, /already spent/);
});

test('refuses a low fee and a proof made for another relayer', async () => {
  assert.match((await relay(await withdraw(env.account(5).address, 1n))).error!, /fee is too low/);
  const tx = await withdraw(env.account(5).address, BigInt(info.ethFee));
  assert.match((await relay({ ...tx, ext: { ...tx.ext, relayer: env.account(6).address } })).error!, /another relayer/);
});

test('a recipient that burns gas cannot drain the relayer', async () => {
  const c = JSON.parse(readFileSync('build/contracts/GasBurner.json', 'utf8'));
  const hash = await env.wallet(1).deployContract({ abi: c.abi, bytecode: `0x${c.bytecode}` });
  const { contractAddress } = await env.client.waitForTransactionReceipt({ hash });
  const r = await relay(await withdraw(contractAddress!, BigInt(info.ethFee)));
  const used = r.hash ? (await env.client.getTransactionReceipt({ hash: r.hash })).gasUsed : 0n;
  // The fee pays for 1.8 million gas.
  assert.ok(used <= 1_800_000n, `the relayer paid for ${used} gas`);
});
