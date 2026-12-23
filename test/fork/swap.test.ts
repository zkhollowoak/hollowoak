// Swaps on a private copy of Robinhood Chain mainnet, with the real Uniswap and USDG contracts and our real relayer.
process.env.HARDHAT_CONFIG = 'hardhat.fork.cjs';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { erc20Abi, formatUnits, parseEther, parseUnits, toHex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { Hollowoak } from '../../sdk/client.ts';
import { newPhrase } from '../../sdk/crypto.ts';
import { HOLLOW, PriceMoved, type Step } from '../../sdk/swap.ts';
import { fileStore } from '../../scripts/open.ts';
import { artifacts, start, startRelayer, stopWorkers, type Env } from '../chain.ts';

const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
let env: Env;
let relayer: Awaited<ReturnType<typeof startRelayer>>;
let ana: Hollowoak;
const phrase = newPhrase();
const open = (dir: string) => new Hollowoak({
  deployment: relayer.deployment, phrase, artifacts, store: fileStore(`${relayer.dir}/${dir}`),
  walletKey: toHex(mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 1 }).getHdKey().privateKey!),
});
const total = async (o: Hollowoak) => { const b = await o.balance(); return { eth: Number(b.ETH.total), usdg: Number(b.USDG.total) }; };

before(async () => {
  env = await start({ chainId: 4663, token: USDG, ethCap: parseEther('1'), tokenCap: parseUnits('2500', 6), days: 180 });
  relayer = await startRelayer(env, 18_799);
  ana = open('ana');
  await ana.deposit('0.5', 'ETH');
});
after(async () => { await relayer?.stop(); await stopWorkers(); });

test('ETH becomes USDG and back, and the one-time address keeps nearly nothing', async () => {
  const { gives } = await ana.quote('0.1', 'ETH');
  const steps: Step[] = [];
  const s = await ana.swap('0.1', 'ETH', 0.5, (x) => steps.push(x));
  assert.equal(s.end, 'swapped');
  assert.ok(steps.includes('leave') && steps.includes('trade') && steps.includes('enter'));
  const a = await total(ana);
  assert.ok(Math.abs(a.usdg / Number(gives) - 1) < 0.005, `${a.usdg} against ${gives}`);
  assert.ok(a.eth > 0.3995 && a.eth < 0.4);
  const left = await env.client.getBalance({ address: ana.swapper.address(s.i) });
  assert.ok(left < parseEther('0.0005'), `${left} left behind`);

  const back = await ana.swap('50', 'USDG');
  assert.equal(back.end, 'swapped');
  assert.notEqual(back.i, s.i, 'every swap has its own address');
  const b = await total(ana);
  assert.ok(b.eth > a.eth + 0.02 && b.usdg < a.usdg - 50);
});

test('cut off after the money left: another run carries on, on another start of the app', async () => {
  const before = await total(ana);
  const v = parseEther('0.05');
  const { out } = await ana.swapper.quote('ETH', v);
  const s = await ana.swapper.start('ETH', v, out * 99n / 100n);
  await assert.rejects(ana.swapper.run(s.i, (x) => { if (x === 'trade') throw new Error('power cut'); }), /power cut/);
  await assert.rejects(ana.swapper.forget(s.i), /still holds money/);

  const again = open('ana');
  await again.sync();
  assert.equal(await again.swapper.step(again.swapper.list.find((x) => x.i === s.i)!), 'trade');
  await assert.rejects(again.swapper.run(s.i, (x) => { if (x === 'enter') throw new Error('power cut'); }), /power cut/);
  assert.equal((await again.swapper.run(s.i)).end, 'swapped');
  assert.ok((await total(again)).usdg > before.usdg + 50);
  await again.swapper.forget(s.i);
  ana = again;
});

test('a price below the limit stops the trade, and the money can go back or take the new price', async () => {
  const before = await total(ana);
  const v = parseEther('0.02');
  const { out } = await ana.swapper.quote('ETH', v);
  const s = await ana.swapper.start('ETH', v, out * 101n / 100n);
  await assert.rejects(ana.swapper.run(s.i), PriceMoved);
  assert.equal((await ana.swapper.back(s.i)).end, 'returned');
  const after = await total(ana);
  assert.equal(after.usdg, before.usdg);
  assert.ok(after.eth > before.eth - 0.0005);

  const t = await ana.swapper.start('ETH', v, out * 101n / 100n);
  await assert.rejects(ana.swapper.run(t.i), PriceMoved);
  await ana.swapper.reprice(t.i, 50n);
  assert.equal((await ana.swapper.run(t.i)).end, 'swapped');
});

test('the 24 words alone find money that was left outside', async () => {
  const v = parseEther('0.03');
  const { out } = await ana.swapper.quote('ETH', v);
  const s = await ana.swapper.start('ETH', v, out * 99n / 100n);
  await assert.rejects(ana.swapper.run(s.i, (x) => { if (x === 'trade') throw new Error('lost phone'); }));
  const fresh = open('new-device');
  await fresh.sync();
  assert.equal(await fresh.swapper.search(), 1);
  const before = await total(fresh);
  assert.equal((await fresh.swapper.back(s.i)).end, 'returned');
  assert.ok((await total(fresh)).eth > before.eth + 0.029);
});

test('a swap that could not come back in never starts, and money can always leave', async () => {
  const wait = await ana.swapper.quote('ETH', parseEther('0.02'));
  await assert.rejects(ana.swapper.start('ETH', parseEther('0.02'), parseUnits('2500', 6)), /no room/);
  const s = await ana.swapper.start('ETH', parseEther('0.02'), wait.out * 99n / 100n);
  await assert.rejects(ana.swapper.run(s.i, (x) => { if (x === 'trade') throw new Error('stop'); }));
  const to = '0x00000000000000000000000000000000000Bee77';
  await ana.swapper.sendOut(s.i, to);
  assert.ok(await env.client.getBalance({ address: to }) > parseEther('0.0195'));
});

test('private ETH buys $HOLLOW for an address that never paid for it', async () => {
  const to = '0x00000000000000000000000000000000000beeb1';
  const { gives, impactPercent } = await ana.quoteHollow('0.02');
  assert.ok(Number(gives) > 0 && impactPercent < 10, `${gives}, ${impactPercent}%`);
  const had = (await total(ana)).eth;
  const s = await ana.buyHollow('0.02', to);
  assert.equal(s.end, 'bought');
  const got = await env.client.readContract({ address: HOLLOW, abi: erc20Abi, functionName: 'balanceOf', args: [to] });
  assert.equal(got, BigInt(s.got!));
  assert.ok(Math.abs(Number(formatUnits(got, 18)) / Number(gives) - 1) < 0.01);
  assert.ok(await env.client.getBalance({ address: to }) > 0n, 'what was kept for fees follows');
  assert.ok(Math.abs(had - (await total(ana)).eth - 0.020047) < 1e-9);

  const v = parseEther('0.01');
  const { out } = await ana.swapper.quoteHollow(v);
  await assert.rejects(ana.swapper.start('ETH', v, out, env.pool), /normal address/);
  const t = await ana.swapper.start('ETH', v, out * 2n, to);
  await assert.rejects(ana.swapper.run(t.i), PriceMoved);
  assert.equal((await ana.swapper.back(t.i)).end, 'returned');
  const u = await ana.swapper.start('ETH', v, out * 2n, to);
  await assert.rejects(ana.swapper.run(u.i), PriceMoved);
  await ana.swapper.reprice(u.i, 300n);
  assert.equal((await ana.swapper.run(u.i)).end, 'bought');
});
