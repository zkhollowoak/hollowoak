// Sends withdrawals and private payments so the user's own wallet never appears.
// It cannot change recipient, amount or fee: the proof covers all of them.
import { createServer, type IncomingMessage } from 'node:http';
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, http, isAddress, isHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { poolAbi } from '../sdk/abi.ts';
import { ETH, FIELD, type Hex } from '../sdk/crypto.ts';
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

async function relay(body: unknown): Promise<Hex> {
  const { proof, ext } = parse(body);
  need(ext.relayer.toLowerCase() === account.address.toLowerCase(), 'This proof names another relayer.');
  const eth = BigInt(ext.asset) === 0n;
  need(eth || ext.asset.toLowerCase() === d.token.toLowerCase(), 'Unknown asset.');
  // 20% slack, because gas moves between quote and send.
  need(ext.fee >= (eth ? await ethFee() : await tokenFee()) * 8n / 10n, 'The fee is too low now. Ask for a new quote.');
  need(!proof.nullifiers.some((n) => gone.has(n)), 'This transaction is already being sent.');
  proof.nullifiers.forEach((n) => gone.add(n));
  return inOrder(async () => {
    let request;
    try {
      ({ request } = await client.simulateContract({ account, address: d.pool, abi: poolAbi, functionName: 'transact', args: [proof, ext], gas: GAS }));
    } catch (err: any) {
      const name = /error: (\w+)\(/i.exec(err?.message ?? '')?.[1] ?? /\b(Spent|BadProof|UnknownRoot|PaymentFailed)\b/.exec(err?.message ?? '')?.[1];
      throw new Refused(name === 'Spent' ? 'These notes are already spent.' : `The pool refused this transaction${name ? ` (${name})` : ''}.`);
    }
    const hash = await wallet.writeContract(request);
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Refused('The transaction failed on chain. Your notes are untouched.');
    return hash;
  }).finally(() => proof.nullifiers.forEach((n) => gone.delete(n)));
}

const gone = new Set<bigint>(); // nullifiers now in flight, so a double click does not pay gas twice
const hits = new Map<string, number>();
setInterval(() => hits.clear(), 60_000).unref();

async function read(req: IncomingMessage): Promise<unknown> {
  let s = '';
  for await (const part of req) {
    s += part;
    need(s.length < 20_000, 'Request too large.');
  }
  try {
    return JSON.parse(s);
  } catch {
    throw new Refused('Bad request.');
  }
}

createServer(async (req, res) => {
  const reply = (code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type' });
    res.end(JSON.stringify(body));
  };
  try {
    if (req.method === 'OPTIONS') return reply(200, {});
    if (req.method === 'GET' && req.url === '/info') {
      return reply(200, { address: account.address, ethFee: (await ethFee()).toString(), tokenFee: (await tokenFee()).toString(), chainId: d.chainId, pool: d.pool });
    }
    if (req.method === 'POST' && req.url === '/relay') {
      const who = req.socket.remoteAddress ?? '';
      const n = (hits.get(who) ?? 0) + 1;
      hits.set(who, n);
      if (n > 20) return reply(429, { error: 'Too many requests. Wait a minute.' });
      return reply(200, { hash: await relay(await read(req)) });
    }
    reply(404, { error: 'Not found.' });
  } catch (e) {
    if (e instanceof Refused) return reply(400, { error: e.message });
    console.error('relay failed:', (e as Error).message); // never log request bodies
    reply(500, { error: 'The relayer could not send this. Your notes are untouched unless the pool shows them spent.' });
  }
}).listen(Number(process.env.RELAYER_PORT ?? 8787), () => console.log(`relayer ${account.address} on ${network}`));
