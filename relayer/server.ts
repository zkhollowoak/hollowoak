// Sends withdrawals and private payments so the user's own wallet never appears.
// It cannot change recipient, amount or fee: the proof covers all of them.
import { createServer, type IncomingMessage } from 'node:http';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createPublicClient, createWalletClient, defineChain, http, isAddress, isHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { poolAbi } from '../sdk/abi.ts';
import { FIELD, digest, fromHex, openCache, openRequest, relayerSeal, sealCache, toHex, type Hex } from '../sdk/crypto.ts';
import type { JobState } from '../sdk/relay.ts';
import type { ExtData, PoolProof } from '../sdk/transact.ts';

const network = process.env.NETWORK ?? 'local';
const d = JSON.parse(readFileSync(process.env.DEPLOYMENT ?? `web/public/deployments/${network}.json`, 'utf8'));
// Hardhat's published test account 9. It holds nothing anywhere except on a local chain.
const LOCAL_KEY = '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6';
const key = network === 'local' ? LOCAL_KEY : process.env.RELAYER_KEY;
if (!key) throw new Error('Set RELAYER_KEY in .env');
const account = privateKeyToAccount(key as Hex);
const rpc = process.env.RPC_URL || d.rpc;
const chain = defineChain({ id: d.chainId, name: network, nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const client = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ chain, transport: http(rpc), account });

// USDG pays for ETH gas, so the relayer needs a price. Set it a little above the market.
const minTokenFee = BigInt(process.env.RELAYER_TOKEN_FEE ?? 50_000); // 0.05 USDG
const ethUsd = BigInt(process.env.RELAYER_ETH_USD ?? 4000);
// Above the measured maximum; see docs/PROTOCOL.md. Also the hard limit per transaction: the recipient of an ETH
// withdrawal can be a contract that burns all gas it gets, and the fee only pays for this much.
const GAS = 1_800_000n;
const origin = process.env.WEB_ORIGIN ?? '*';
const seal = relayerSeal(fromHex(key));

const MAX_DELAY = 7 * 86_400;
const GRACE = 86_400; // how long a due job may wait for gas to get cheaper or the RPC to come back
const MAX_JOBS = 1000;
const jobFile = process.env.RELAYER_JOBS ?? `data/jobs-${network}-${d.pool.toLowerCase()}.bin`;

/** Rounded up to two digits, so a fee does not mark one quote among many. */
const round = (v: bigint) => {
  const step = 10n ** BigInt(Math.max(0, v.toString().length - 2));
  return (v + step - 1n) / step * step;
};
// Hardhat's gas price is far above the real one. Use the mainnet level of 0.02 gwei there.
const gasPrice = async () => (network === 'local' ? 20_000_000n : client.getGasPrice());
const ethFee = async () => round((await gasPrice()) * GAS * 13n / 10n);
const tokenFee = async () => {
  const fee = round((await ethFee()) * ethUsd / 10n ** 12n);
  return fee > minTokenFee ? fee : minTokenFee;
};

class Refused extends Error {}
function need(ok: unknown, why: string): asserts ok {
  if (!ok) throw new Refused(why);
}

const num = (x: unknown): bigint => {
  need(typeof x === 'string' && /^\d{1,78}$/.test(x), 'Bad number.');
  const v = BigInt(x as string);
  need(v < 1n << 256n, 'Bad number.');
  return v;
};
const pair = (x: unknown): [bigint, bigint] => {
  need(Array.isArray(x) && x.length === 2, 'Bad proof.');
  return [num(x[0]), num(x[1])];
};

function parse(body: any): { proof: PoolProof; ext: ExtData } {
  const p = body?.proof;
  const e = body?.ext;
  need(p && e && Array.isArray(p.b) && p.b.length === 2, 'Bad request.');
  const proof: PoolProof = {
    a: pair(p.a), b: [pair(p.b[0]), pair(p.b[1])], c: pair(p.c),
    root: num(p.root), nullifiers: pair(p.nullifiers), commitments: pair(p.commitments),
  };
  need([proof.root, ...proof.nullifiers, ...proof.commitments].every((x) => x < FIELD), 'Bad proof.');
  need(typeof e.amount === 'string' && /^(0|-\d{1,40})$/.test(e.amount), 'The relayer only sends withdrawals and private payments.');
  for (const a of [e.asset, e.recipient, e.relayer]) need(typeof a === 'string' && isAddress(a, { strict: false }), 'Bad address.');
  for (const n of [e.note0, e.note1]) need(typeof n === 'string' && n.length === 2458 && isHex(n), 'Bad note.');
  return { proof, ext: { asset: e.asset, amount: BigInt(e.amount), recipient: e.recipient, relayer: e.relayer, fee: num(e.fee), note0: e.note0, note1: e.note1 } };
}

// One at a time, so nonces stay in order.
let queue: Promise<unknown> = Promise.resolve();
const inOrder = <T>(job: () => Promise<T>): Promise<T> => {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
};

type Tx = { proof: PoolProof; ext: ExtData };

function vet({ ext }: Tx) {
  need(ext.relayer.toLowerCase() === account.address.toLowerCase(), 'This proof names another relayer.');
  need(BigInt(ext.asset) === 0n || ext.asset.toLowerCase() === d.token.toLowerCase(), 'Unknown asset.');
}
// 20% slack, because gas moves between quote and send.
const paysEnough = async ({ ext }: Tx) => ext.fee >= (BigInt(ext.asset) === 0n ? await ethFee() : await tokenFee()) * 8n / 10n;

async function simulate({ proof, ext }: Tx) {
  try {
    return (await client.simulateContract({ account, address: d.pool, abi: poolAbi, functionName: 'transact', args: [proof, ext], gas: GAS })).request;
  } catch (err: any) {
    if (/out of gas|gas required exceeds/i.test(String(err?.details ?? err?.message))) throw new Refused('This transaction needs more gas than the fee pays for.');
    // No answer from the RPC says nothing about the transaction.
    if (!err?.walk?.((e: any) => e.name === 'ContractFunctionRevertedError')) throw err;
    const name = /error: (\w+)\(/i.exec(err?.message ?? '')?.[1] ?? /\b(Spent|BadProof|UnknownRoot|PaymentFailed)\b/.exec(err?.message ?? '')?.[1];
    throw new Refused(name === 'Spent' ? 'These notes are already spent.' : `The pool refused this transaction${name ? ` (${name})` : ''}.`);
  }
}

const gone = new Set<bigint>(); // nullifiers now in flight, so a double click does not pay gas twice

async function send(tx: Tx): Promise<Hex> {
  need(!tx.proof.nullifiers.some((n) => gone.has(n)), 'This transaction is already being sent.');
  tx.proof.nullifiers.forEach((n) => gone.add(n));
  return inOrder(async () => {
    const hash = await wallet.writeContract(await simulate(tx));
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Refused('The transaction failed on chain. Your notes are untouched.');
    return hash;
  }).finally(() => tx.proof.nullifiers.forEach((n) => gone.delete(n)));
}

async function relay(body: unknown) {
  const tx = parse(body);
  vet(tx);
  need(await paysEnough(tx), 'The fee is too low now. Ask for a new quote.');
  return { hash: await send(tx) };
}

// ---- payments that leave later -----------------------------------------------------------------
// Pool roots never expire, so a finished proof stays valid until its notes are spent.

interface Job extends JobState { tx?: Tx; done?: number }
const pack = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? `n${x}` : x));
const unpack = (t: string) => JSON.parse(t, (_, x) => (typeof x === 'string' && /^n-?\d+$/.test(x) ? BigInt(x.slice(1)) : x));
/** By the hash of the ticket, so the file does not hold what is needed to cancel. */
const jobs = new Map<string, Job>();
try {
  for (const [id, j] of unpack(openCache(new Uint8Array(readFileSync(jobFile)), seal.seed))) jobs.set(id, j);
} catch (e: any) {
  // Starting empty would silently drop payments people count on.
  if (e?.code !== 'ENOENT') throw new Error(`${jobFile} cannot be read with this RELAYER_KEY. Move it away to start without its payments.`);
}
function saveJobs() {
  mkdirSync(dirname(jobFile), { recursive: true });
  writeFileSync(`${jobFile}.new`, sealCache(pack([...jobs]), seal.seed), { mode: 0o600 });
  renameSync(`${jobFile}.new`, jobFile);
}
const finish = (j: Job, state: JobState['state'], more: Partial<Job> = {}) => {
  Object.assign(j, more, { state, done: Date.now() / 1000 });
  delete j.tx; // nothing to keep once it is over
  saveJobs();
};
const view = ({ state, at, hash, error }: Job): JobState => ({ state, at, hash, error });
const ticketOf = (body: any) => {
  need(typeof body?.ticket === 'string' && /^0x[0-9a-f]{64}$/.test(body.ticket), 'Bad ticket.');
  return digest(body.ticket);
};
const jobOf = (body: unknown) => {
  const j = jobs.get(ticketOf(body));
  need(j, 'This relayer does not know that payment.');
  return j;
};

async function later(body: any): Promise<JobState> {
  const id = ticketOf(body);
  const tx = parse(body);
  vet(tx);
  const now = Date.now() / 1000;
  need(Number.isSafeInteger(body.at) && body.at > now - 60 && body.at <= now + MAX_DELAY, 'Pick a time within the next seven days.');
  need(await paysEnough(tx), 'The fee is too low now. Ask for a new quote.');
  await simulate(tx); // a real note stands behind every job, so the list cannot be filled with junk
  need(!jobs.has(id), 'This payment is already waiting.');
  const open = [...jobs.values()].filter((j) => j.tx);
  need(open.length < MAX_JOBS, 'Too many payments are waiting here. Send it now instead.');
  need(!open.some((j) => j.tx!.proof.nullifiers.some((n) => tx.proof.nullifiers.includes(n))), 'These notes already wait for another payment.');
  const job: Job = { state: 'waiting', at: body.at, tx };
  jobs.set(id, job);
  saveJobs();
  return view(job);
}

function cancel(body: unknown): JobState {
  const j = jobOf(body);
  if (j.state === 'waiting') {
    need(!j.tx!.proof.nullifiers.some((n) => gone.has(n)), 'It is being sent right now.');
    finish(j, 'cancelled');
  }
  return view(j);
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now() / 1000;
    for (const [id, j] of jobs) {
      if (j.done && now - j.done > MAX_DELAY) { jobs.delete(id); saveJobs(); }
      if (j.state !== 'waiting' || j.at > now) continue;
      try {
        if (await paysEnough(j.tx!)) {
          if (j.state === 'waiting') finish(j, 'sent', { hash: await send(j.tx!) });
        } else if (now - j.at > GRACE) finish(j, 'failed', { error: 'Gas stayed too expensive for the fee. Your notes are untouched.' });
      } catch (e) {
        if (e instanceof Refused) finish(j, 'failed', { error: e.message });
        else if (now - j.at > GRACE) finish(j, 'failed', { error: 'The relayer could not reach the chain in time.' });
        else console.error('later:', (e as Error).message.split('\n')[0]);
      }
    }
  } finally {
    ticking = false;
  }
}
setInterval(() => void tick(), Number(process.env.RELAYER_TICK_MS ?? 15_000)).unref();

const hits = new Map<string, number>();
setInterval(() => hits.clear(), 60_000).unref();

async function read(req: IncomingMessage): Promise<unknown> {
  let s = '';
  for await (const part of req) {
    s += part;
    need(s.length < 20_000, 'Request too large.');
  }
  let body: any;
  try {
    body = JSON.parse(s);
    if (typeof body?.box === 'string') body = JSON.parse(openRequest(body.box, seal.seed));
  } catch {
    throw new Refused('Bad request.');
  }
  return body;
}

const actions: Record<string, (body: unknown) => unknown> = { '/relay': relay, '/later': later, '/job': (b) => view(jobOf(b)), '/cancel': cancel };

createServer(async (req, res) => {
  const reply = (code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type' });
    res.end(JSON.stringify(body));
  };
  try {
    if (req.method === 'OPTIONS') return reply(200, {});
    if (req.method === 'GET' && req.url === '/info') {
      return reply(200, { address: account.address, ethFee: (await ethFee()).toString(), tokenFee: (await tokenFee()).toString(), chainId: d.chainId, pool: d.pool, seal: toHex(seal.pub), maxDelay: MAX_DELAY });
    }
    const act = req.method === 'POST' && Object.hasOwn(actions, req.url ?? '') ? actions[req.url!] : null;
    if (act) {
      // Our own proxy puts the caller last. Without a proxy anyone could write this header, so it must be turned on.
      const who = (process.env.TRUST_PROXY && String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim()) || (req.socket.remoteAddress ?? '');
      const n = (hits.get(who) ?? 0) + 1;
      hits.set(who, n);
      if (n > 60) return reply(429, { error: 'Too many requests. Wait a minute.' });
      return reply(200, await act(await read(req)));
    }
    reply(404, { error: 'Not found.' });
  } catch (e) {
    if (e instanceof Refused) return reply(400, { error: e.message });
    console.error('request failed:', (e as Error).message.split('\n')[0]); // the rest can hold the request itself
    reply(500, { error: 'The relayer could not send this. Your notes are untouched unless the pool shows them spent.' });
  }
}).listen(Number(process.env.RELAYER_PORT ?? 8787), () => console.log(`relayer ${account.address} on ${network}`));
