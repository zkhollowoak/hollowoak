// Read-only check against the real Robinhood Chain Testnet: sends no transaction, needs no key.
// It runs the whole pool in one eth_call by overriding code, so it shows the chain accepts our bytecode and proofs.
import { readFileSync } from 'node:fs';
import { createPublicClient, encodeFunctionData, http, type Hex } from 'viem';
import { ETH, keysFromPhrase, newPhrase } from '../sdk/crypto.ts';
import { Tree } from '../sdk/tree.ts';
import { buildTransaction } from '../sdk/transact.ts';

const client = createPublicClient({ transport: http('https://rpc.testnet.chain.robinhood.com') });
const id = await client.getChainId();
const load = (n: string) => JSON.parse(readFileSync(`build/contracts/${n}.json`, 'utf8'));
const from = '0x00000000000000000000000000000000000a11ce' as const;
const rich = [{ address: from, balance: 10n ** 20n }];

for (const n of ['PoseidonT3', 'Groth16Verifier']) {
  const gas = await client.estimateGas({ account: from, data: `0x${load(n).bytecode}`, stateOverride: rich });
  console.log(`${n} deploys on chain ${id}, gas ${gas}`);
}
const v = load('Groth16Verifier');
const { data: code } = await client.call({ account: from, data: `0x${v.bytecode}`, stateOverride: rich });
const at = '0x00000000000000000000000000000000000c0de1' as const;
const { proof, ext } = await buildTransaction(
  { chainId: id, pool: at, keys: keysFromPhrase(newPhrase()), tree: new Tree(), asset: ETH, inputs: [], deposit: 1n },
  { wasm: 'build/circuit/transact_js/transact.wasm', zkey: 'build/circuit/transact.zkey' });
const { extDataHash } = await import('../sdk/transact.ts');
const signals = [proof.root, 1n, 0n, extDataHash(id, at, ext), ...proof.nullifiers, ...proof.commitments];
const ask = async (s: bigint[]) => (await client.call({
  account: from, to: at, stateOverride: [...rich, { address: at, code: code as Hex }],
  data: encodeFunctionData({ abi: v.abi, functionName: 'verifyProof', args: [proof.a, proof.b, proof.c, s] }),
})).data;
console.log('real proof accepted:', BigInt((await ask(signals))!) === 1n);
signals[1] = 2n;
console.log('changed amount accepted:', BigInt((await ask(signals))!) === 1n);
process.exit(0);
