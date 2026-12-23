// Model Context Protocol server over stdio, so an AI agent can use a private balance.
// It can only read until its owner sets a daily limit. The agent never sees the 24 words.
import { createInterface } from 'node:readline';
import type { Asset, Hollowoak } from '../sdk/client.ts';
import type { Hex } from '../sdk/crypto.ts';
import { fileStore, openFromEnv } from './open.ts';

console.log = console.error; // stdout belongs to the protocol
let oak: Hollowoak | undefined;
const open = () => (oak ??= openFromEnv());
const store = fileStore(process.env.OAK_DIR || '.hollowoak');
const limits: Record<Asset, string> = { ETH: process.env.OAK_DAILY_ETH || '0', USDG: process.env.OAK_DAILY_USDG || '0' };

/** Counts what left today, before sending, so a crash can only make the limit stricter. */
async function allow(amount: string, a: Asset) {
  const o = open();
  const limit = Number(limits[a]) ? o.parse(limits[a], a) : 0n;
  if (!limit) throw new Error(`Spending ${a} is off. The owner of this server can set OAK_DAILY_${a}.`);
  const slot = `agent:${o.keys.owner.toString(36)}:${new Date().toISOString().slice(0, 10)}:${a}`;
  const used = BigInt(new TextDecoder().decode(await store.get(slot)) || '0');
  const v = o.parse(amount, a);
  if (used + v > limit) throw new Error(`Over the daily limit of ${limits[a]} ${a}. ${o.format(limit - used, a)} is left today.`);
  await store.set(slot, new TextEncoder().encode((used + v).toString()));
}

const asset = { type: 'string', enum: ['ETH', 'USDG'] };
const amount = { type: 'string', description: 'Decimal amount, for example "12.5"' };
const delay = { type: 'integer', minimum: 0, maximum: 400_000, description: 'Seconds to wait before it leaves. The real time is random after that.' };
const tool = (description: string, properties: object, required: string[], run: (a: any) => Promise<unknown> | unknown) =>
  ({ description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, run });

const tools: Record<string, ReturnType<typeof tool>> = {
  get_status: tool('Relayer fees and the daily spending limits of this server.', {}, [], async () => {
    const r = await open().relayer().catch(() => null);
    return { relayer: r && { feeETH: open().format(r.ethFee, 'ETH'), feeUSDG: open().format(r.tokenFee, 'USDG') }, dailyLimits: limits };
  }),
  get_balance: tool('The private balance. "ready" can be spent now.', {}, [], () => open().balance()),
  get_payment_code: tool('The code other people need to pay this balance.', {}, [], () => open().code),
  pay: tool('Pay another Hollowoak user privately. Cannot be undone.', { code: { type: 'string', description: 'Starts with oak1' }, amount, asset, delay }, ['code', 'amount', 'asset'],
    async (a) => { await allow(a.amount, a.asset); return open().pay(a.code, a.amount, a.asset, { delay: a.delay }); }),
  withdraw: tool('Pay a 0x address. The address and the amount become public. Cannot be undone.', { to: { type: 'string' }, amount, asset, delay }, ['to', 'amount', 'asset'],
    async (a) => { await allow(a.amount, a.asset); return open().withdraw(a.to, a.amount, a.asset, { delay: a.delay }); }),
  list_waiting: tool('Payments that leave later.', {}, [], () => open().waiting()),
  cancel: tool('Stop a waiting payment.', { ticket: { type: 'string' } }, ['ticket'], (a) => open().cancel(a.ticket as Hex)),
};

const reply = (id: unknown, body: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`);

async function handle(m: any) {
  if (m.id === undefined) return; // a notification
  if (m.method === 'initialize') {
    return reply(m.id, { result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'hollowoak', version: '0.2.0' } } });
  }
  if (m.method === 'ping') return reply(m.id, { result: {} });
  if (m.method === 'tools/list') return reply(m.id, { result: { tools: Object.entries(tools).map(([name, { run: _, ...t }]) => ({ name, ...t })) } });
  if (m.method !== 'tools/call') return reply(m.id, { error: { code: -32601, message: 'Unknown method' } });
  const name = m.params?.name;
  if (!Object.hasOwn(tools, name)) return reply(m.id, { error: { code: -32602, message: 'Unknown tool' } });
  try {
    const args = m.params.arguments ?? {};
    for (const k of (tools[name].inputSchema as any).required) if (typeof args[k] !== 'string') throw new Error(`Missing: ${k}.`);
    if (args.asset !== undefined && args.asset !== 'ETH' && args.asset !== 'USDG') throw new Error('The asset is ETH or USDG.');
    const out = await tools[name].run(args);
    reply(m.id, { result: { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }] } });
  } catch (e: any) {
    reply(m.id, { result: { isError: true, content: [{ type: 'text', text: String(e?.shortMessage ?? e?.message ?? e) }] } });
  }
}

// One at a time: two calls at once could both pass the daily limit.
let last: Promise<unknown> = Promise.resolve();
createInterface({ input: process.stdin }).on('line', (line) => {
  let m: any;
  try { m = JSON.parse(line); } catch { return reply(null, { error: { code: -32700, message: 'Not JSON' } }); }
  last = last.then(() => handle(m));
}).on('close', () => void last.then(() => process.exit(0)));
