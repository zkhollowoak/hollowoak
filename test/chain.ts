import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import {
  createPublicClient, createWalletClient, custom, defineChain,
  type Abi, type Hex, type PublicClient, type WalletClient,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { poolAbi } from '../sdk/abi.ts';
import { deployAll } from '../scripts/deploy-lib.ts';

export const artifacts = { wasm: 'build/circuit/transact_js/transact.wasm', zkey: 'build/circuit/transact.zkey' };
const chainOf = (id: number) => defineChain({ id, name: 'test', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [] } } });

/** A private in-process chain for one test file. */
export async function start(opts: { ethCap?: bigint; tokenCap?: bigint; days?: number; chainId?: number; token?: Hex } = {}) {
  const chain = chainOf(opts.chainId ?? 31337);
  const provider = createRequire(import.meta.url)('hardhat').network.provider;
  const transport = custom(provider, { retryCount: 0 });
  const client = createPublicClient({ chain, transport, pollingInterval: 20 }) as PublicClient;
  const account = (i: number) => mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: i });
  const wallet = (i: number) => createWalletClient({ chain, transport, account: account(i) });
  const d = await deployAll(client, wallet(0), {
    ethCap: opts.ethCap ?? 100n * 10n ** 18n, tokenCap: opts.tokenCap ?? 1_000_000n * 10n ** 6n, days: opts.days ?? 365,
  }, opts.token);
  return { provider, chain, client, wallet, account, ...d };
}

export type Env = Awaited<ReturnType<typeof start>>;

export async function send(env: Env, from: number, built: { proof: any; ext: any }, value = 0n) {
  const { request } = await env.client.simulateContract({
    address: env.pool, abi: poolAbi, functionName: 'transact', args: [built.proof, built.ext], value, account: env.account(from),
  });
  const hash = await env.wallet(from).writeContract(request as any);
  return env.client.waitForTransactionReceipt({ hash });
}

export const tokenAbi = JSON.parse(readFileSync('build/contracts/TestUSDG.json', 'utf8')).abi as Abi;
export type { Hex, WalletClient };

/** snarkjs keeps worker threads alive, which would hold the test process open. */
export const stopWorkers = async () => (globalThis as any).curve_bn128?.terminate();

/** The relayer is a separate program, so it gets the in-process chain over HTTP. */
export async function startRelayer(env: Env, port: number) {
  const rpc = createServer(async (req, res) => {
    let s = '';
    for await (const c of req) s += c;
    const { id, method, params } = JSON.parse(s);
    // Hardhat adds a tip of 1 gwei. Robinhood Chain has none and costs 0.02 gwei.
    const real = env.chain.id === 4663 ? { eth_gasPrice: '0x1312d00', eth_maxPriorityFeePerGas: '0x0' }[method as string] : undefined;
    const out = real ? { result: real } : await env.provider.send(method, params ?? []).then((result: unknown) => ({ result }),
      (e: any) => {
        const data = /return data: (0x[0-9a-f]+)/.exec(e.message)?.[1];
        return { error: { code: data ? 3 : /not supported/.test(e.message) ? -32601 : -32000, message: e.message, data } };
      });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id, ...out }));
  });
  await new Promise<void>((r) => rpc.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${port}`;
  const dir = `build/test/${port}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const deployment = {
    chainId: env.chain.id, pool: env.pool, token: env.token, block: Number(env.block), relayers: [url],
    rpc: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`,
  };
  writeFileSync(`${dir}/pool.json`, JSON.stringify(deployment));
  let child: ChildProcess;
  const run = async () => {
    child = spawn(process.execPath, ['--import', 'tsx', 'relayer/server.ts'], {
      stdio: 'inherit',
      env: { ...process.env, NETWORK: 'local', RPC_URL: '', DEPLOYMENT: `${dir}/pool.json`, RELAYER_PORT: String(port), RELAYER_JOBS: `${dir}/jobs.bin`, RELAYER_TICK_MS: '200' },
    });
    for (let i = 0; ; i++) {
      try { return await (await fetch(`${url}/info`)).json(); } catch (e) {
        if (i > 100) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  };
  const halt = () => new Promise<void>((r) => { child.once('exit', () => r()); child.kill(); });
  return { url, dir, deployment, info: await run(), restart: async () => { await halt(); return run(); }, stop: async () => { await halt(); rpc.close(); } };
}
