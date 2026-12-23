import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { HttpRequestError, toHex as hexOf } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { Hollowoak } from '../sdk/client.ts';
import { decodeGift, encodeGift, newGiftSecret, newPhrase, openRequest, relayerSeal, sealRequest, type Hex } from '../sdk/crypto.ts';
import { LogReader } from '../sdk/scan.ts';
import { cancelJob, findRelayer, jobState, newTicket, pickTime, sendLater } from '../sdk/relay.ts';
import { fileStore } from '../scripts/open.ts';
import { buildTransaction } from '../sdk/transact.ts';
import { artifacts, start, startRelayer, stopWorkers, type Env } from './chain.ts';

let env: Env;
let relayer: Awaited<ReturnType<typeof startRelayer>>;
let ana: Hollowoak;
let ben: Hollowoak;
const anaPhrase = newPhrase();
const wallet = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 1 });
const open = (phrase: string, dir: string) => new Hollowoak({
  deployment: relayer.deployment, phrase, artifacts, store: fileStore(`${relayer.dir}/${dir}`), walletKey: hexOf(wallet.getHdKey().privateKey!),
});
const phraseOf = (o: Hollowoak) => (o as any).o.phrase as string;
const wei = (who: Hex) => env.client.getBalance({ address: who });
const until = async (ok: () => Promise<boolean>) => {
  for (let i = 0; !(await ok()); i++) {
    if (i > 60) throw new Error('Waited too long.');
    await new Promise((r) => setTimeout(r, 250));
  }
};

before(async () => {
  env = await start();
  relayer = await startRelayer(env, 18_788);
  ana = open(anaPhrase, 'ana');
  ben = open(newPhrase(), 'ben');
});
after(async () => {
  await relayer?.stop();
  await stopWorkers();
});

test('a sealed request opens only with the right key and always has one size', () => {
  const a = relayerSeal(new Uint8Array(32).fill(1));
  const b = relayerSeal(new Uint8Array(32).fill(2));
  const box = sealRequest('hello', a.pub);
  assert.equal(openRequest(box, a.seed), 'hello');
  assert.throws(() => openRequest(box, b.seed));
  assert.equal(box.length, sealRequest('x'.repeat(8000), a.pub).length);
  assert.throws(() => sealRequest('x'.repeat(9000), a.pub), /too large/);
});

test('delayed times are random and never early', () => {
  const times = Array.from({ length: 200 }, () => pickTime(3600, 1000));
  assert.ok(times.every((t) => t >= 4600 && t <= 6400));
  assert.ok(new Set(times).size > 100);
});

test('deposit, pay and withdraw without a browser', async () => {
  await ana.deposit('1', 'ETH');
  await ana.pay(ben.code, '0.25', 'ETH');
  assert.equal((await ben.balance()).ETH.total, '0.25');
  const to = '0x00000000000000000000000000000000000beef3';
  await ben.withdraw(to, '0.1', 'ETH');
  assert.equal(await wei(to), 10n ** 17n);
  await assert.rejects(async () => ben.withdraw(to, '5', 'ETH'), /is ready/);
});

test('a relayer that asks too much is refused', async () => {
  const greedy = new Hollowoak({ deployment: relayer.deployment, phrase: anaPhrase, artifacts, maxFee: { ETH: '0.000000001' } });
  await assert.rejects(greedy.pay(ben.code, '0.1', 'ETH'), /The relayer asks for/);
});

test('a waiting payment reserves its notes, survives a restart, and can be cancelled', async () => {
  const to = '0x00000000000000000000000000000000000beef4';
  const r = await ana.withdraw(to, '0.2', 'ETH', { delay: 3600 });
  assert.ok(r.at! > Date.now() / 1000 + 3500);
  assert.equal((await ana.balance()).ETH.ready, '0');
  assert.ok(!readFileSync(`${relayer.dir}/jobs.bin`).toString('latin1').includes('beef4'), 'the job file is encrypted');

  await relayer.restart();
  const again = open(anaPhrase, 'ana'); // as after closing the app
  assert.equal((await again.balance()).ETH.ready, '0');
  const [job] = await again.waiting();
  assert.equal(job.status?.state, 'waiting');
  assert.equal(await again.cancel(job.ticket), 'cancelled');
  assert.notEqual((await again.balance()).ETH.ready, '0');
  assert.equal(await wei(to), 0n);
  ana = again;
});

test('a due payment leaves by itself, and only its ticket can touch it', async () => {
  const r = await findRelayer([relayer.url], relayer.deployment);
  await ana.sync();
  const to = '0x00000000000000000000000000000000000beef5';
  const tx = await buildTransaction({
    chainId: 31337, pool: env.pool, keys: ana.keys, tree: ana.scan.tree, asset: '0x0000000000000000000000000000000000000000',
    inputs: [ana.scan.ready[0]], withdraw: 1000n, recipient: to, relayer: r.address, fee: r.ethFee,
  }, artifacts);
  const ticket = newTicket();
  await sendLater(r, tx, Math.ceil(Date.now() / 1000) + 2, ticket);
  await assert.rejects(sendLater(r, tx, Math.ceil(Date.now() / 1000) + 2, newTicket()), /already wait/);
  await assert.rejects(cancelJob(r, newTicket()), /does not know/);
  await assert.rejects(sendLater(r, tx, Math.ceil(Date.now() / 1000) + 9 * 86_400, newTicket()), /seven days/);
  assert.equal(await wei(to), 0n);
  await until(async () => (await jobState(r, ticket)).state === 'sent');
  assert.equal(await wei(to), 1000n);
  assert.equal((await cancelJob(r, ticket)).state, 'sent', 'too late to cancel');
});

test('a relayer that disappears cannot lock notes', async () => {
  const cleo = open(newPhrase(), 'cleo');
  await cleo.deposit('0.3', 'ETH');
  await cleo.pay(ben.code, '0.1', 'ETH', { delay: 3600 });
  const [job] = await cleo.waiting();
  assert.ok(cleo.scan.held.size > 0);
  const soon = Date.now;
  Date.now = () => soon() + 5 * 86_400_000;
  try { assert.equal((await cleo.balance()).ETH.ready, '0.3'); } finally { Date.now = soon; }
  await cleo.pay(ben.code, '0.1', 'ETH', { delay: 3600 }).then(() => assert.fail(), (e) => assert.match(e.message, /already wait/));
  await cleo.pay(ben.code, '0.1', 'ETH'); // spending the notes kills the old proof
  assert.ok(job.ticket);
});

test('money in a link: anyone with it can take it once, and the sender can take it back', async () => {
  const dora = open(newPhrase(), 'dora');
  await dora.deposit('0.4', 'ETH');
  const { ethFee } = await dora.relayer();
  const a = await dora.gift('0.1', 'ETH', 'lunch & <b>');
  assert.equal(decodeGift(`https://x.test/app.html${a.link}`)!.memo, 'lunch & <b>');
  assert.equal((await dora.gifts())[0].state, 'waiting');

  const eli = open(newPhrase(), 'eli');
  const [got] = await eli.collect(a.link);
  assert.deepEqual([got.asset, got.amount], ['ETH', '0.1'], 'the fee for taking it was paid by the sender');
  assert.equal((await eli.balance()).ETH.total, '0.1');
  await assert.rejects(ben.collect(a.link), /already took/);

  const again = open(phraseOf(dora), 'dora'); // the list survives closing the app
  assert.equal((await again.gifts())[0].state, 'taken');

  const b = await again.gift('0.05', 'ETH');
  const to = '0x00000000000000000000000000000000000beef6';
  await eli.collect(b.link, to);
  assert.equal(await wei(to), 5n * 10n ** 16n);

  const c = await again.gift('0.05', 'ETH');
  const before = Number((await again.balance()).ETH.total);
  await again.collect(c.link);
  assert.ok(Math.abs(Number((await again.balance()).ETH.total) - before - 0.05) < 1e-9);
  assert.ok(ethFee > 0n);
});

test('a link is written down before money moves, and a failed one leaves nothing behind', async () => {
  const fay = open(newPhrase(), 'fay');
  await assert.rejects(fay.gift('0.1', 'ETH'), /is ready/);
  assert.equal((await fay.gifts()).length, 0);
  const secret = newGiftSecret();
  await assert.rejects(fay.collect(encodeGift({ secret })), /no money behind/);
  const link = encodeGift({ secret });
  assert.throws(() => decodeGift(link.slice(0, -1)), /damaged/);
  assert.throws(() => decodeGift('#gift='), /damaged/);
  assert.throws(() => decodeGift('#gift=%%%'), /damaged/);
  assert.equal(decodeGift('#pay=abc'), null);
});

test('the log reader grows its range, and backs off when the RPC refuses', async () => {
  const asked: bigint[] = [];
  const reader = new LogReader({ getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
    const n = toBlock - fromBlock + 1n; asked.push(n);
    if (n > 2_000_000n) throw new Error('too wide');
    return [];
  } } as never, env.pool);
  let next = 0n;
  for await (const { to } of reader.read(0n, 30_000_000n)) { assert.ok(to >= next); next = to + 1n; }
  assert.equal(next, 30_000_001n);
  assert.ok(asked.length < 30, `${asked.length} requests`);
});

test('a dropped connection does not leave the log reader with tiny ranges', async () => {
  let down = true;
  const asked: bigint[] = [];
  const reader = new LogReader({ getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
    asked.push(toBlock - fromBlock);
    if (down) throw new HttpRequestError({ url: 'http://x', cause: new Error('fetch failed') });
    return [];
  } } as never, env.pool);
  const all = async () => { for await (const _ of reader.read(0n, 30_000_000n)); };
  await assert.rejects(all());
  assert.equal(asked.length, 1);
  down = false;
  await all();
  assert.ok(asked.length < 10);
});

test('an agent can read, and spends only within the daily limit', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/mcp.ts'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, DEPLOYMENT: `${relayer.dir}/pool.json`, OAK_PHRASE: anaPhrase, OAK_DIR: `${relayer.dir}/agent`, OAK_WALLET_KEY: '', OAK_RELAYER: '', RPC_URL: '', OAK_DAILY_ETH: '0.1', OAK_DAILY_USDG: '' },
  });
  const waiting = new Map<number, (m: any) => void>();
  const lines: string[] = [];
  createInterface({ input: child.stdout }).on('line', (l) => { lines.push(l); const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let id = 0;
  const call = (method: string, params: object = {}) => new Promise<any>((ok) => { waiting.set(++id, ok); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const use = async (name: string, args: object = {}) => (await call('tools/call', { name, arguments: args })).result;
  try {
    assert.equal((await call('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'hollowoak');
    assert.equal((await call('tools/list')).result.tools.length, 18);
    assert.ok(JSON.parse((await use('get_balance')).content[0].text).ETH);
    const link = (await use('prove_funds', { amount: '0.05', asset: 'ETH', note: 'For the agent test' })).content[0].text;
    assert.equal(JSON.parse((await use('check_funds', { link })).content[0].text).verdict, 'holds');
    const sealed = (await use('seal_message', { code: ben.code, text: 'hello ben' })).content[0].text;
    assert.equal(new TextDecoder().decode(ben.unseal(sealed).data), 'hello ben');
    assert.match((await use('buy_hollow', { amount: '0.5', to: '0x00000000000000000000000000000000000Bee77' })).content[0].text, /Over the daily limit/);
    assert.match((await use('pay', { code: ben.code, amount: '1', asset: 'USDG' })).content[0].text, /Spending USDG is off/);
    assert.match((await use('pay', { code: ben.code, amount: '0.5', asset: 'ETH' })).content[0].text, /Over the daily limit/);
    const [first, second] = await Promise.all([0, 1].map(() => use('pay', { code: ben.code, amount: '0.06', asset: 'ETH' })));
    assert.equal(first.isError, undefined, first.content[0].text);
    assert.match(second.content[0].text, /0.04 is left/);
    assert.ok(!lines.join('').includes(anaPhrase.split(' ').slice(0, 3).join(' ')));
  } finally {
    child.kill();
  }
});
