// Command line for a private balance. Also the way out when the website is gone.
import { parseArgs } from 'node:util';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { isAddress } from 'viem';
import { decodeCode, newPhrase, type Hex } from '../sdk/crypto.ts';
import { quantumCheck } from '../sdk/quantum.ts';
import { seal } from '../sdk/seal.ts';
import type { Asset } from '../sdk/client.ts';
import { openFromEnv } from './open.ts';

const help = `npm run oak -- <command>

  new                             make 24 words for a new balance
  code                            show your payment code
  balance                         read your balance from the chain
  deposit  <amount> <ETH|USDG>    needs OAK_WALLET_KEY
  pay      <oak1 code> <amount> <ETH|USDG>
  withdraw <0x address> <amount> <ETH|USDG>
  swap     <amount> <ETH|USDG>    trade it for the other one, on Uniswap, from an address used once
  swaps    [number] [back]        swaps you made. With a number: finish it, or put the money back
  hollow   <amount in ETH> <0x address>   buy $HOLLOW with private ETH, for that address
  prove    <amount> <ETH|USDG> <who it is for>   show that you hold at least this much
  check    <link>                 is somebody's proof of funds true right now
  proofs   [number] end           proofs you made. End one by moving its notes to yourself
  seal     <oak1 code> <text or file>   seal it so that only they can open it
  open     <oakseal1 text or file>
  quantum  <0x address>           has this address shown its public key
  gift     <amount> <ETH|USDG> [note]   put money in a link
  gifts                           links you made, and whether they were taken
  collect  <link> [0x address]    take the money in a link, yours or somebody else's
  merge    <ETH|USDG>             join your two largest notes
  waiting                         payments that leave later
  cancel   <ticket>               stop one of them

  --in <30m|6h|2d>   send later, at a random time after that
  --self             send from OAK_WALLET_KEY, without a relayer
  --force            with cancel: free the notes even if the relayer does not answer

Settings come from .env: OAK_PHRASE, OAK_WALLET_KEY, OAK_RELAYER, NETWORK, RPC_URL.`;

const APP = process.env.OAK_APP ?? 'https://hollowoak.xyz/app.html';
const { positionals: [cmd, ...args], values } = parseArgs({ allowPositionals: true, options: { in: { type: 'string' }, self: { type: 'boolean' }, force: { type: 'boolean' } } });
const asset = (x?: string): Asset => {
  const a = x?.toUpperCase();
  if (a !== 'ETH' && a !== 'USDG') throw new Error('Name the asset: ETH or USDG.');
  return a;
};
const arg = (i: number, what: string) => { if (!args[i]) throw new Error(`Missing: ${what}.`); return args[i]; };
const delay = () => {
  if (!values.in) return undefined;
  const m = /^(\d+)([mhd])$/.exec(values.in);
  if (!m) throw new Error('Write the delay like 30m, 6h or 2d.');
  return Number(m[1]) * { m: 60, h: 3600, d: 86_400 }[m[2] as 'm' | 'h' | 'd'];
};
const told = (r: { hash?: Hex; at?: number; fee: string }) => console.log(r.at ? `Waiting. It leaves around ${new Date(r.at * 1000).toLocaleString()}. Fee ${r.fee}.` : `Sent: ${r.hash}. Fee ${r.fee}.`);

const commands: Record<string, () => Promise<void> | void> = {
  new: () => console.log(`${newPhrase()}\n\nWrite these words on paper. Whoever has them can spend the balance, and nobody can recover them for you.`),
  code: () => console.log(openFromEnv().code),
  balance: async () => {
    for (const [a, b] of Object.entries(await openFromEnv().balance())) console.log(`${a.padEnd(5)}${b.total}${b.ready === b.total ? '' : `  (${b.ready} ready)`}  in ${b.notes} notes`);
  },
  deposit: async () => console.log(`Deposited: ${await openFromEnv().deposit(arg(0, 'amount'), asset(args[1]))}`),
  pay: async () => told(await openFromEnv().pay(arg(0, 'payment code'), arg(1, 'amount'), asset(args[2]), { delay: delay(), self: values.self })),
  withdraw: async () => told(await openFromEnv().withdraw(arg(0, 'address'), arg(1, 'amount'), asset(args[2]), { delay: delay(), self: values.self })),
  swap: async () => {
    const oak = openFromEnv();
    const a = asset(args[1]);
    const q = await oak.quote(arg(0, 'amount'), a);
    console.log(`About ${q.gives} ${q.asset}, at least 99.5% of that.`);
    const s = await oak.swap(args[0], a, 0.5, (x) => console.log(`  ${x}`));
    console.log(`Got ${oak.format(BigInt(s.got ?? 0), q.asset)} ${q.asset}.`);
  },
  swaps: async () => {
    const oak = openFromEnv();
    await oak.sync();
    if (args[0]) {
      const s = args[1] === 'back' ? await oak.swapper.back(Number(args[0])) : await oak.swapper.run(Number(args[0]), (x) => console.log(`  ${x}`));
      return console.log(s.end);
    }
    await oak.swapper.search();
    if (!oak.swapper.list.length) console.log('No swaps, and no money left outside.');
    for (const s of oak.swapper.list) console.log(`${s.i}: ${oak.format(BigInt(s.amount), s.from)} ${s.from}, ${new Date(s.at * 1000).toLocaleString()}, ${s.end ?? 'not finished'}, one-time address ${oak.swapper.address(s.i)}`);
  },
  hollow: async () => {
    const oak = openFromEnv();
    const q = await oak.quoteHollow(arg(0, 'amount'));
    console.log(`About ${Number(q.gives).toLocaleString('en-US')} HOLLOW, at least 97% of that. Price impact ${q.impactPercent}%.`);
    const s = await oak.buyHollow(args[0], arg(1, 'address'), 3, (x) => console.log(`  ${x}`));
    console.log(`Bought ${Number(oak.format(BigInt(s.got ?? 0), 'ETH')).toLocaleString('en-US')} HOLLOW for ${s.buy}.`);
  },
  prove: async () => console.log(`${APP.replace('app.html', 'tools.html')}${await openFromEnv().proveFunds(arg(0, 'amount'), asset(args[1]), arg(2, 'who it is for'))}\n\nWhoever has this link sees the amount and your text, and later sees when these notes move.`),
  check: async () => {
    const r = await openFromEnv().checkFunds(arg(0, 'link'));
    console.log(`${{ holds: 'True right now', moved: 'Was true, but the money has moved since', false: 'False' }[r.verdict]}: at least ${r.atLeast} ${r.asset}. Made for: ${r.note}`);
  },
  proofs: async () => {
    const oak = openFromEnv();
    const list = await oak.proofs();
    if (args[0]) {
      if (args[1] !== 'end' || !list[Number(args[0])]) throw new Error('Write: proofs <number> end');
      return told(await oak.endProof(list[Number(args[0])].link, { self: values.self }));
    }
    if (!list.length) console.log('You made no proofs yet.');
    list.forEach((m, i) => console.log(`${i}: ${new Date(m.at * 1000).toLocaleString()}, ${m.over ? 'over' : 'still holds'}\n  ${APP.replace('app.html', 'tools.html')}${m.link}`));
  },
  seal: () => {
    const [to, what] = [arg(0, 'payment code'), arg(1, 'text or file')];
    const oak = openFromEnv();
    if (!existsSync(what)) return console.log(oak.seal(to, what));
    const out = `${basename(what)}.oakseal`;
    if (existsSync(out)) throw new Error(`${out} exists already.`);
    writeFileSync(out, seal(decodeCode(to), new Uint8Array(readFileSync(what)), { name: basename(what), sign: oak.keys }));
    console.log(`Wrote ${out}.`);
  },
  open: () => {
    const what = arg(0, 'text or file');
    const r = openFromEnv().unseal(existsSync(what) ? new Uint8Array(readFileSync(what)) : what);
    console.log(r.from ? `Signed by: ${r.from}` : 'Not signed.');
    if (r.name === null) return console.log(new TextDecoder().decode(r.data));
    // The sender picked this name, so only its last part counts and nothing is overwritten.
    const out = r.name.replace(/^.*[\\/]/, '').replace(/[^\w.\- ]/g, '_').replace(/^\.+/, '') || 'opened';
    if (existsSync(out)) throw new Error(`${out} exists already.`);
    writeFileSync(out, r.data);
    console.log(`Wrote ${out}.`);
  },
  quantum: async () => {
    const who = arg(0, 'address');
    if (!isAddress(who)) throw new Error('That is not a full 0x address.');
    const r = await quantumCheck(who);
    console.log({ shown: 'The public key is out. A strong quantum computer could work out the private key.', unseen: 'No transaction yet, so the chains have not seen the public key.', contract: 'This is a contract. It has no key of its own.', unknown: 'Not every chain answered.' }[r.state]);
    for (const c of r.chains) console.log(`  ${c.chain.padEnd(16)}${c.state === 'unknown' ? 'no answer' : `${c.sent} sent, holds ${Number(c.holds).toFixed(4)} ${c.coin}`}`);
  },
  gift: async () => {
    const r = await openFromEnv().gift(arg(0, 'amount'), asset(args[1]), args[2], { self: values.self });
    console.log(`${APP}${r.link}\n\nWhoever opens this link first takes the money. Send it like cash. Fee ${r.fee}.`);
  },
  gifts: async () => {
    const list = await openFromEnv().gifts();
    if (!list.length) console.log('You made no links yet.');
    for (const g of list) console.log(`${g.amount} ${BigInt(g.asset) === 0n ? 'ETH' : 'USDG'}, ${new Date(g.at * 1000).toLocaleString()}, ${{ missing: 'not on the chain', waiting: 'not taken yet', taken: 'taken' }[g.state]}\n  ${APP}${g.link}`);
  },
  collect: async () => {
    for (const x of await openFromEnv().collect(arg(0, 'link'), args[1], { self: values.self })) console.log(`Took ${x.amount} ${x.asset}: ${x.hash}`);
  },
  merge: async () => told(await openFromEnv().merge(asset(args[0]), { self: values.self })),
  waiting: async () => {
    const list = await openFromEnv().waiting();
    if (!list.length) console.log('Nothing is waiting.');
    for (const j of list) console.log(`${j.ticket}\n  ${j.kind} to ${j.to.slice(0, 14)}…, ${new Date(j.at * 1000).toLocaleString()}, ${j.status?.state ?? 'relayer does not answer'}${j.status?.error ? `: ${j.status.error}` : ''}`);
  },
  cancel: async () => console.log((await openFromEnv().cancel(arg(0, 'ticket') as Hex, values.force))),
};
try {
  if (!cmd || !Object.hasOwn(commands, cmd)) console.log(help);
  else await commands[cmd]();
  process.exit(0); // snarkjs keeps worker threads alive
} catch (e: any) {
  console.error(e?.shortMessage ?? e?.message ?? e);
  process.exit(1);
}
