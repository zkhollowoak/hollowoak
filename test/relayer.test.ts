import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { parseEther } from 'viem';
import { ETH, keysFromPhrase, newPhrase, type Hex } from '../sdk/crypto.ts';
import { Scanner } from '../sdk/scan.ts';
import { buildTransaction } from '../sdk/transact.ts';
import { artifacts, send, start, stopWorkers, type Env } from './chain.ts';

const PORT = 18_787;
const url = `http://127.0.0.1:${PORT}`;
const ana = keysFromPhrase(newPhrase());
let env: Env;
let rpc: Server;
let relayer: ChildProcess;
let scan: Scanner;
let info: { address: Hex; ethFee: string };

const body = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
const relay = async (x: unknown) => {
  const r = await fetch(`${url}/relay`, { method: 'POST', body: body(x) });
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
  // The relayer is a separate program, so give it the in-process chain over HTTP.
  rpc = createServer(async (req, res) => {
    let s = '';
    for await (const c of req) s += c;
    const { id, method, params } = JSON.parse(s);
    const out = await env.provider.send(method, params ?? []).then((result: unknown) => ({ result }),
      (e: any) => {
        const data = /return data: (0x[0-9a-f]+)/.exec(e.message)?.[1];
        return { error: { code: data ? 3 : /not supported/.test(e.message) ? -32601 : -32000, message: e.message, data } };
      });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id, ...out }));
  });
  await new Promise<void>((r) => rpc.listen(0, '127.0.0.1', r));
  mkdirSync('build/test', { recursive: true });
  const file = 'build/test/relayer.json';
  writeFileSync(file, JSON.stringify({ chainId: 31337, pool: env.pool, token: env.token, rpc: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}` }));
  relayer = spawn(process.execPath, ['--import', 'tsx', 'relayer/server.ts'], {
    stdio: 'inherit', env: { ...process.env, NETWORK: 'local', RPC_URL: '', DEPLOYMENT: file, RELAYER_PORT: String(PORT) },
  });
  for (let i = 0; ; i++) {
    try { info = await (await fetch(`${url}/info`)).json(); break; } catch (e) {
      if (i > 100) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  scan = new Scanner(env.client, env.pool, env.block, ana);
  const one = parseEther('1');
  await send(env, 1, await buildTransaction({ chainId: 31337, pool: env.pool, keys: ana, tree: scan.tree, asset: ETH, inputs: [], deposit: one }, artifacts), one);
});
after(async () => {
  relayer?.kill();
  rpc?.close();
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
