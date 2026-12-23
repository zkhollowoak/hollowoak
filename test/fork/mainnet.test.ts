// Runs the whole flow on a private copy of Robinhood Chain mainnet, with the real USDG contract.
process.env.HARDHAT_CONFIG = 'hardhat.fork.cjs';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { erc20Abi, parseEther, parseUnits } from 'viem';
import { ETH, keysFromPhrase, newPhrase } from '../../sdk/crypto.ts';
import { Scanner } from '../../sdk/scan.ts';
import { buildTransaction } from '../../sdk/transact.ts';
import { artifacts, send, start, stopWorkers } from '../chain.ts';

const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const HOLDER = '0x8366a39CC670B4001A1121B8F6A443A643e40951'; // a large public USDG balance, borrowed on the copy only

after(stopWorkers);

test('real USDG and ETH go in, move privately and come out', { timeout: 90_000 }, async () => {
  const env = await start({ chainId: 4663, token: USDG, ethCap: parseEther('1'), tokenCap: parseUnits('2500', 6), days: 180 });
  const ana = keysFromPhrase(newPhrase());
  const budi = keysFromPhrase(newPhrase());
  const a = new Scanner(env.client, env.pool, env.block, ana);
  const b = new Scanner(env.client, env.pool, env.block, budi);
  const base = { chainId: 4663, pool: env.pool };
  const usdg = (v: string) => parseUnits(v, 6);
  const bal = (who: `0x${string}`) => env.client.readContract({ address: USDG, abi: erc20Abi, functionName: 'balanceOf', args: [who] });

  await env.provider.send('hardhat_impersonateAccount', [HOLDER]);
  await env.provider.send('hardhat_setBalance', [HOLDER, '0xde0b6b3a7640000']);
  const { encodeFunctionData } = await import('viem');
  await env.provider.send('eth_sendTransaction', [{ from: HOLDER, to: USDG, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [env.account(1).address, usdg('500')] }) }]);
  assert.equal(await bal(env.account(1).address), usdg('500'));

  await env.wallet(1).writeContract({ address: USDG, abi: erc20Abi, functionName: 'approve', args: [env.pool, usdg('500')] });
  await send(env, 1, await buildTransaction({ ...base, keys: ana, tree: a.tree, asset: USDG, inputs: [], deposit: usdg('500') }, artifacts));
  await a.sync();
  await send(env, 2, await buildTransaction({ ...base, keys: ana, tree: a.tree, asset: USDG, inputs: a.notes, pay: { to: budi, amount: usdg('200') } }, artifacts));
  await Promise.all([a.sync(), b.sync()]);
  assert.equal(a.balance(USDG), usdg('300'));

  const fresh = '0x00000000000000000000000000000000000beef1';
  const before = await bal(fresh);
  await send(env, 3, await buildTransaction({
    ...base, keys: budi, tree: b.tree, asset: USDG, inputs: b.notes, withdraw: usdg('150'), fee: usdg('0.25'), recipient: fresh, relayer: env.account(3).address,
  }, artifacts));
  await b.sync();
  assert.equal(await bal(fresh) - before, usdg('150'));
  assert.equal(await bal(env.account(3).address), usdg('0.25'));
  assert.equal(b.balance(USDG), usdg('49.75'));
  assert.equal(await bal(env.pool), usdg('349.75'));

  await a.sync();
  await send(env, 1, await buildTransaction({ ...base, keys: ana, tree: a.tree, asset: ETH, inputs: [], deposit: parseEther('1') }, artifacts), parseEther('1'));
  await a.sync();
  const over = await buildTransaction({ ...base, keys: ana, tree: a.tree, asset: ETH, inputs: [], deposit: 1n }, artifacts);
  await assert.rejects(send(env, 1, over, 1n), 'the 1 ETH cap holds');
  await send(env, 1, await buildTransaction({ ...base, keys: ana, tree: a.tree, asset: ETH, inputs: a.notes.filter((n) => n.asset === ETH), withdraw: parseEther('1'), recipient: fresh }, artifacts));
});
