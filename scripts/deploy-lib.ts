import { readFileSync } from 'node:fs';
import { erc20Abi, type Abi, type Account, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem';
import { poolAbi } from '../sdk/abi.ts';

const load = (n: string) => JSON.parse(readFileSync(`build/contracts/${n}.json`, 'utf8')) as {
  abi: Abi; bytecode: string; links: Record<string, Record<string, { start: number; length: number }[]>>;
};

export interface Limits {
  ethCap: bigint;
  tokenCap: bigint;
  days: number;
}

/** Deploys the library, verifier and pool, plus a worthless test token when no real one is given. Then reads it all back. */
export async function deployAll(client: PublicClient, wallet: WalletClient<Transport, Chain, Account>, limits: Limits, realToken?: Hex) {
  const deploy = async (name: string, args: unknown[] = [], libs: Record<string, Hex> = {}) => {
    const c = load(name);
    let code = c.bytecode;
    for (const file of Object.values(c.links)) {
      for (const [lib, spots] of Object.entries(file)) {
        for (const { start, length } of spots) {
          code = code.slice(0, start * 2) + libs[lib].slice(2).toLowerCase() + code.slice((start + length) * 2);
        }
      }
    }
    const hash = await wallet.deployContract({ abi: c.abi, bytecode: `0x${code}`, args } as never);
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== 'success' || !r.contractAddress) throw new Error(`${name} did not deploy`);
    if (realToken) console.log(`${name}: ${r.contractAddress}`); // so nothing is lost if a later step fails
    return { address: r.contractAddress, block: r.blockNumber };
  };
  if (realToken) {
    const [symbol, decimals] = await Promise.all([
      client.readContract({ address: realToken, abi: erc20Abi, functionName: 'symbol' }),
      client.readContract({ address: realToken, abi: erc20Abi, functionName: 'decimals' }),
    ]);
    if (symbol !== 'USDG' || decimals !== 6) throw new Error(`Expected USDG with 6 decimals, found ${symbol} with ${decimals}.`);
  }
  const { address: poseidon } = await deploy('PoseidonT3');
  const { address: verifier } = await deploy('Groth16Verifier');
  const token = realToken ?? (await deploy('TestUSDG')).address;
  const { timestamp } = await client.getBlock();
  const until = timestamp + BigInt(limits.days) * 86_400n;
  const pool = await deploy('Hollowoak', [verifier, token, limits.ethCap, limits.tokenCap, until], { PoseidonT3: poseidon });

  const read = (functionName: 'verifier' | 'token' | 'ethCap' | 'tokenCap' | 'depositsUntil') =>
    client.readContract({ address: pool.address, abi: poolAbi, functionName });
  const readAll = () => Promise.all([read('verifier'), read('token'), read('ethCap'), read('tokenCap'), read('depositsUntil')]);
  // A public RPC has many servers, and some see a new contract a few seconds late.
  let seen = await readAll().catch(() => null);
  for (let i = 0; !seen && i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    seen = await readAll().catch(() => null);
  }
  if (!seen) throw new Error(`The pool is at ${pool.address}, but the RPC does not show it yet. Do not deploy again. Check that address first.`);
  const want = [verifier, token, limits.ethCap, limits.tokenCap, until];
  if (seen.some((x, i) => String(x).toLowerCase() !== String(want[i]).toLowerCase())) throw new Error('The deployed pool does not match its settings.');
  return { pool: pool.address, block: pool.block, token, verifier, poseidon, until };
}
