import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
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
