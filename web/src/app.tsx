import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { formatUnits, http, isAddress, parseUnits, type PublicClient } from 'viem';
import {
  ETH, codeWords, commitment, decodeCode, decodeGift, decodeRequest, decodeViewKey, encodeCode, encodeGift, encodeRequest, encodeViewKey, fromHex, keysFromPhrase,
  makeReceipt, newGiftSecret, newPhrase, receiptMatches, receiptSigner, signReceipt, signerWords, validPhrase,
  toHex, type Gift, type Hex, type Keys, type Note, type PayRequest, type PaymentCode, type ViewKeys,
} from '../../sdk/crypto.ts';
import { NOTE_MAX, ProofBook, decodeFunds, fundsAsset, proveFunds, type MadeProof } from '../../sdk/funds.ts';
import { JobBook, type Job } from '../../sdk/jobs.ts';
import { readSealedText, unseal } from '../../sdk/seal.ts';
import { GiftBook, emptyReason, giftKeys, takeAll, takeable, type SentGift } from '../../sdk/gifts.ts';
import { RelayerRefused, pickTime, type JobState } from '../../sdk/relay.ts';
import { Scanner } from '../../sdk/scan.ts';
import { PriceMoved, Swapper, canSwap, other, type Quote, type Step, type Swap } from '../../sdk/swap.ts';
import { buildTransaction, chooseNotes, type OwnedNote, type Request } from '../../sdk/transact.ts';
import {
  approve, chainOf, clientOf, connect, explain, findWallets, loadDeployment, mintTest, ownRelayer, ownRpc, publicBalance, relayerInfo, sendDirect, sendRelayed,
  setOwnRelayer, setOwnRpc, testWallet, type Deployment, type Found, type RelayerInfo, type Wallet,
} from './net.ts';
import { SealForm, saveFile } from './seal.tsx';
import { Footer, Logo, mount } from './shared.tsx';
import { browserStore } from './store.ts';
import { dropVault, hasVault, openVault, saveVault } from './vault.ts';

const artifacts = { wasm: '/circuit/transact.wasm', zkey: '/circuit/transact.zkey' };

type Symbol_ = 'USDG' | 'ETH';
const DECIMALS = { USDG: 6, ETH: 18 };
const show = (v: bigint, s: Symbol_) => {
  const [a, b = ''] = formatUnits(v, DECIMALS[s]).split('.');
  return `${a.replace(/\B(?=(\d{3})+$)/g, ',')}${b ? `.${b.slice(0, 6)}` : ''} ${s}`;
};
function parse(text: string, s: Symbol_): bigint {
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error('Enter an amount, for example 25 or 0.05.');
  if ((text.split('.')[1] ?? '').length > DECIMALS[s]) throw new Error(`${s} has ${DECIMALS[s]} decimals at most.`);
  const v = parseUnits(text, DECIMALS[s]);
  if (v === 0n) throw new Error('The amount must be above zero.');
  return v;
}

type Say = { kind: 'good' | 'bad' | 'warn' | ''; text: ReactNode } | null;
const Message = ({ say }: { say: Say }) => <div aria-live="polite">{say && <div className={`say ${say.kind}`}>{say.text}</div>}</div>;

/** One running action per form, with a status line. */
function useAction() {
  const [say, setSay] = useState<Say>(null);
  const [busy, setBusy] = useState(false);
  const run = async (job: (step: (t: string) => void) => Promise<Say>) => {
    setBusy(true);
    try {
      setSay(await job((text) => setSay({ kind: '', text })));
    } catch (e) {
      setSay({ kind: 'bad', text: explain(e) });
    } finally {
      setBusy(false);
    }
  };
  return { say, setSay, busy, run };
}

function Copy({ text, children }: { text: string; children: string }) {
  const [state, setState] = useState('');
  return (
    <button type="button" className="btn quiet small" onClick={async () => {
      await navigator.clipboard.writeText(text).then(() => setState('Copied'), () => setState('Copy blocked by browser'));
      setTimeout(() => setState(''), 1800);
    }}>{state || children}</button>
  );
}

// ---- getting in -------------------------------------------------------------------------------

type Entry = Keys | ViewKeys;
const canSpend = (k: Entry): k is Keys => 'spend' in k;

function Gate({ enter }: { enter: (k: Entry) => void }) {
  const [mode, setMode] = useState<'unlock' | 'start' | 'new' | 'restore' | 'watch'>(hasVault() ? 'unlock' : 'start');
  const [phrase, setPhrase] = useState('');
  const [password, setPassword] = useState('');
  const [saved, setSaved] = useState(false);
  const { say, setSay, busy, run } = useAction();
  const go = (m: typeof mode, p = '') => {
    setMode(m); setPhrase(p); setPassword(''); setSaved(false); setSay(null);
  };

  if (mode === 'start') {
    return (
      <main className="gate">
        <h2>Make a private balance</h2>
        <p>It has its own 24 words, separate from your wallet. This app has no accounts and cannot recover them for you.</p>
        <div className="row">
          <button className="btn" onClick={() => go('new', newPhrase())}>Create new</button>
          <button className="btn quiet" onClick={() => go('restore')}>I have 24 words</button>
        </div>
        <p style={{ marginTop: 22 }}><button className="link" onClick={() => go('watch')}>Look at a balance with a viewing key</button></p>
      </main>
    );
  }
  if (mode === 'unlock') {
    return (
      <main className="gate">
        <h2>Unlock your balance</h2>
        <p>Your words are stored on this device, encrypted with your password.</p>
        <form onSubmit={(e) => { e.preventDefault(); run(async (step) => { step('Unlocking'); enter(keysFromPhrase(await openVault(password))); return null; }); }}>
          <label>Password<input type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <div className="row">
            <button className="btn" disabled={busy || !password}>Unlock</button>
            <button type="button" className="link" onClick={() => {
              if (confirm('Remove the saved balance from this device? You need your 24 words to open it again.')) { dropVault(); go('start'); }
            }}>Remove from this device</button>
          </div>
        </form>
        <Message say={say} />
      </main>
    );
  }
  if (mode === 'watch') {
    return (
      <main className="gate">
        <h2>Look, without spending</h2>
        <p>A viewing key shows every payment that came in. It cannot move funds, and it does not show what was spent. It is not saved on this device.</p>
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { enter(decodeViewKey(phrase)); return null; }); }}>
          <label>Viewing key<textarea spellCheck={false} placeholder="oakview1…" value={phrase} onChange={(e) => setPhrase(e.target.value)} /></label>
          <div className="row"><button className="btn" disabled={busy || !phrase}>Open</button><button type="button" className="link" onClick={() => go('start')}>Back</button></div>
        </form>
        <Message say={say} />
      </main>
    );
  }
  const fresh = mode === 'new';
  return (
    <main className="gate">
      <h2>{fresh ? 'Write these 24 words down' : 'Restore with your 24 words'}</h2>
      <p>{fresh ? 'On paper, in order. Whoever has them can spend this balance. If you lose them, the funds are gone.' : 'Use words made by Hollowoak. Do not type the phrase of your normal wallet here.'}</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        run(async (step) => {
          if (!validPhrase(phrase)) throw new Error('Those are not 24 valid words. Check the spelling and the order.');
          step('Encrypting');
          await saveVault(phrase, password);
          enter(keysFromPhrase(phrase));
          return null;
        });
      }}>
        {fresh
          ? <ol className="words">{phrase.split(' ').map((w, i) => <li key={i}>{w}</li>)}</ol>
          : <label>24 words<textarea autoCapitalize="none" autoCorrect="off" spellCheck={false} value={phrase} onChange={(e) => setPhrase(e.target.value)} /></label>}
        <label>Password for this device<input type="password" autoComplete="new-password" minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} /><small>At least 10 characters.</small></label>
        {fresh && <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I wrote the words down</label>}
        <div className="row">
          <button className="btn" disabled={busy || password.length < 10 || (fresh && !saved)}>{fresh ? 'Open my balance' : 'Restore'}</button>
          <button type="button" className="link" onClick={() => go('start')}>Back</button>
        </div>
      </form>
      <Message say={say} />
    </main>
  );
}

// ---- the desk ---------------------------------------------------------------------------------

interface Ctx {
  d: Deployment; client: PublicClient; keys: Keys; scan: Scanner; wallet: Wallet | null;
  setWallet: (w: Wallet) => void; refresh: () => Promise<void>;
  assetOf: (s: Symbol_) => Hex;
  request: PayRequest | null;
  book: JobBook; gifts: GiftBook; swaps: Swapper; proofs: ProofBook; go: (t: Tab) => void;
}

function Amount({ text, setText, sym, setSym, hint }: { text: string; setText: (t: string) => void; sym: Symbol_; setSym: (s: Symbol_) => void; hint?: string }) {
  return (
    <label>Amount
      <span className="amount">
        <input inputMode="decimal" placeholder="0" value={text} onChange={(e) => setText(e.target.value.trim())} />
        <select aria-label="Asset" value={sym} onChange={(e) => setSym(e.target.value as Symbol_)}><option>USDG</option><option>ETH</option></select>
      </span>
      {hint && <small>{hint}</small>}
    </label>
  );
}

const COMMON = { USDG: ['10', '50', '100', '500'], ETH: ['0.01', '0.05', '0.1', '0.5'] };

/** Everyone who uses the same few amounts hides everyone else. */
const Common = ({ sym, pick }: { sym: Symbol_; pick: (t: string) => void }) => (
  <div className="chips"><span>Amounts others use too</span>{COMMON[sym].map((x) => <button key={x} type="button" onClick={() => pick(x)}>{x}</button>)}</div>
);

function WalletRow({ c }: { c: Ctx }) {
  const { say, busy, run } = useAction();
  const [choices, setChoices] = useState<Found[]>([]);
  if (c.wallet) return <p className="hint">Wallet <span className="mono">{c.wallet.address.slice(0, 6)}…{c.wallet.address.slice(-4)}</span></p>;
  const use = (f: Found) => run(async (step) => { step(`Waiting for ${f.name}`); c.setWallet(await connect(c.d, f.provider)); return null; });
  return (
    <div className="stack">
      <div className="row">
        {choices.length === 0 && <button type="button" className="btn" disabled={busy} onClick={() => run(async () => {
          const found = await findWallets();
          if (!found.length) throw new Error('No browser wallet found. Install one, then reload this page.');
          if (found.length === 1) c.setWallet(await connect(c.d, found[0].provider));
          else setChoices(found);
          return null;
        })}>Connect wallet</button>}
        {choices.map((f, i) => <button key={i} type="button" className="btn quiet" disabled={busy} onClick={() => use(f)}>{f.name}</button>)}
        {c.d.chainId === 31337 && <button type="button" className="btn quiet" onClick={() => c.setWallet(testWallet(c.d))}>Use test wallet</button>}
      </div>
      <Message say={say} />
    </div>
  );
}

function Deposit({ c }: { c: Ctx }) {
  const [text, setText] = useState('');
  const [sym, setSym] = useState<Symbol_>('USDG');
  const [have, setHave] = useState<bigint | null>(null);
  const live = c.d.network === 'mainnet';
  const [ok, setOk] = useState(!live);
  const cap = BigInt(sym === 'ETH' ? c.d.ethCap : c.d.tokenCap);
  const inside = c.scan.movements.filter((m) => BigInt(m.asset) === BigInt(c.assetOf(sym))).reduce((t, m) => t + m.amount - m.fee, 0n);
  const { say, busy, run } = useAction();
  const load = useCallback(async () => {
    if (c.wallet) setHave(await publicBalance(c.client, c.d, c.wallet.address, c.assetOf(sym)).catch(() => null));
  }, [c.wallet, sym]);
  useEffect(() => { setHave(null); load(); }, [load]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(async (step) => {
      const amount = parse(text, sym);
      if (have !== null && amount > have) throw new Error(`Your wallet holds ${show(have, sym)}.`);
      const asset = c.assetOf(sym);
      if (asset !== ETH) { step('Approve this exact amount in your wallet'); await approve(c.client, c.d, c.wallet!, amount); }
      step('Making the proof on this device');
      await c.scan.sync();
      const tx = await buildTransaction({ chainId: c.d.chainId, pool: c.d.pool, keys: c.keys, tree: c.scan.tree, asset, inputs: [], deposit: amount }, artifacts);
      step('Confirm the deposit in your wallet');
      tx.proof.commitments.forEach((x) => madeHere.add(x));
      await sendDirect(c.client, c.d, c.wallet!, tx);
      await Promise.all([c.refresh(), load()]);
      setText('');
      return { kind: 'good', text: `${show(amount, sym)} is in your private balance. Wait for other deposits before you take the same amount out.` };
    });
  };
  return (
    <section className="pane">
      <h2>Put funds in</h2>
      <p>Everyone can see this deposit: your wallet, the asset and the amount.</p>
      <div className="stack">
        <WalletRow c={c} />
        {c.wallet && (
          <form onSubmit={submit}>
            <Amount {...{ text, setText, sym, setSym }} hint={`${have === null ? 'Reading your wallet' : `Your wallet holds ${show(have, sym)}`}. The pool has room for ${show(cap > inside ? cap - inside : 0n, sym)}.`} />
            <Common sym={sym} pick={setText} />
            {live && <label className="check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />I know this code has not been audited, and that I could lose everything I deposit.</label>}
            <div className="row">
              <button className="btn" disabled={busy || !text || !ok}>Deposit</button>
              {!live && sym === 'USDG' && <button type="button" className="btn quiet" disabled={busy} onClick={() => run(async (step) => { step('Minting test USDG'); await mintTest(c.client, c.d, c.wallet!); await load(); return { kind: 'good', text: 'You got 1,000 test USDG. It is worth nothing.' }; })}>Get test USDG</button>}
            </div>
          </form>
        )}
        <Message say={say} />
      </div>
    </section>
  );
}

/** Shared by payments, withdrawals and merges: pick notes, prove, hand to the relayer. */
function useSpend(c: Ctx) {
  const [relayer, setRelayer] = useState<RelayerInfo | null | undefined>(undefined);
  const [direct, setDirect] = useState(false);
  const [delay, setDelay] = useState(0);
  useEffect(() => {
    const ask = () => relayerInfo(c.d).then(setRelayer, () => setRelayer(null));
    ask();
    const t = setInterval(ask, 15_000);
    return () => clearInterval(t);
  }, [c.d]);
  const feeOf = (s: Symbol_) => (direct || !relayer ? 0n : s === 'ETH' ? relayer.ethFee : relayer.tokenFee);

  const spend = async (sym: Symbol_, extra: Pick<Request, 'pay' | 'withdraw' | 'recipient'>, step: (t: string) => void, fixed?: OwnedNote[], later?: string, before?: (tx: Awaited<ReturnType<typeof buildTransaction>>) => Promise<void>) => {
    if (!direct && !relayer) throw new Error('The relayer does not answer. You can send from your own wallet instead.');
    if (direct && !c.wallet) throw new Error('Connect a wallet first, or use the relayer.');
    await c.scan.sync();
    if (!(await c.scan.verified())) throw new Error('The chain does not confirm what this app read. Wait a moment and try again.');
    const asset = c.assetOf(sym);
    const mine = c.scan.ready.filter((n) => BigInt(n.asset) === BigInt(asset));
    const now = direct ? null : await relayerInfo(c.d);
    const fee = now ? (sym === 'ETH' ? now.ethFee : now.tokenFee) : 0n;
    if (fee > feeOf(sym) * 5n / 4n) throw new Error(`The fee went up to ${show(fee, sym)}. Check it and try again.`);
    const target = (extra.pay?.amount ?? 0n) + (extra.withdraw ?? 0n) + fee;
    const total = c.scan.readyBalance(asset);
    if (target > total) throw new Error(`You need ${show(target, sym)} with the fee. ${show(total, sym)} is ready to use.`);
    const inputs = fixed ?? chooseNotes(mine, target);
    if (!inputs) throw new Error('This amount needs more than two of your notes. Merge notes under Notes, then try again.');
    step('Making the proof on this device');
    const tx = await buildTransaction({ chainId: c.d.chainId, pool: c.d.pool, keys: c.keys, tree: c.scan.tree, asset, inputs, fee, relayer: now?.address, ...extra }, artifacts);
    tx.proof.commitments.forEach((x) => madeHere.add(x));
    if (later && now && delay) {
      const at = pickTime(delay);
      step('Handing it to the relayer');
      await c.book.schedule(now, tx, { at, kind: extra.pay ? 'pay' : 'withdraw', asset, amount: (extra.pay?.amount ?? extra.withdraw!).toString(), to: later }, inputs, c.scan);
      await c.refresh();
      return { hash: null, tx, at };
    }
    await before?.(tx);
    step(direct ? 'Confirm in your wallet' : 'The relayer is sending it');
    const hash = direct ? await sendDirect(c.client, c.d, c.wallet!, tx) : await sendRelayed(now!, tx);
    await c.refresh();
    return { hash, tx, at: 0 };
  };
  const Route = (
    <div className="stack">
      {relayer === null && <div className="say warn">The relayer does not answer. You can still send from your own wallet.</div>}
      <label className="check"><input type="checkbox" checked={direct} onChange={(e) => setDirect(e.target.checked)} /><span>Send from my own wallet, without the relayer<br /><small>Works when the relayer is down, but publicly ties your wallet to this transaction.</small></span></label>
      {direct && <WalletRow c={c} />}
    </div>
  );
  const When = !direct && (
    <label>When it leaves<select value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
      <option value={0}>Right away</option><option value={3600}>In 1 to 1.5 hours</option><option value={21_600}>In 6 to 9 hours</option><option value={86_400}>In 1 to 1.5 days</option><option value={259_200}>In 3 to 4.5 days</option>
    </select><small>{delay ? 'At a random time in that range, and you can close this page. Until then the notes it uses are reserved, change included, and the relayer knows the details.' : 'Time gives people away. Waiting makes it harder to match this with something you did today.'}</small></label>
  );
  return { spend, feeOf, Route, When, relayer, direct };
}

const Summary = ({ rows }: { rows: [string, string][] }) => (
  <dl className="sum">{rows.map(([a, b]) => [<dt key={a}>{a}</dt>, <dd key={`${a}v`}>{b}</dd>])}</dl>
);

const WAYS = {
  one: { name: 'With their code', title: 'Pay someone inside', text: 'They need their own Hollowoak balance. Nobody else learns who paid, who received, or how much.', Form: PayOne },
  link: { name: 'With a link', title: 'Put money in a link', text: 'For someone without a balance. They open the link and choose where the money goes. Whoever opens it first can take it, so send it like cash.', Form: PayLink },
  many: { name: 'Many people', title: 'Pay many people', text: 'One line per person, inside the pool or at any 0x address. Each payment is its own transaction, so only their timing can show that they belong together.', Form: PayMany },
};

function Pay({ c }: { c: Ctx }) {
  const [way, setWay] = useState<keyof typeof WAYS>('one');
  const { title, text, Form } = WAYS[way];
  return (
    <section className="pane">
      <div className="chips ways" role="group" aria-label="How to pay">{(Object.keys(WAYS) as (keyof typeof WAYS)[]).map((k) => <button key={k} type="button" aria-pressed={k === way} onClick={() => setWay(k)}>{WAYS[k].name}</button>)}</div>
      <h2>{title}</h2>
      <p>{text}</p>
      <Form c={c} />
    </section>
  );
}

const giftLink = (g: Gift) => `${location.origin}${location.pathname}${encodeGift(g)}`;

function PayLink({ c }: { c: Ctx }) {
  const [text, setText] = useState('');
  const [sym, setSym] = useState<Symbol_>('USDG');
  const [memo, setMemo] = useState('');
  const [made, setMade] = useState('');
  const s = useSpend(c);
  const { say, busy, run } = useAction();
  const taking = !s.relayer ? 0n : sym === 'ETH' ? s.relayer.ethFee : s.relayer.tokenFee;
  let amount: bigint | null = null;
  try { amount = parse(text, sym); } catch { /* still typing */ }
  return (
    <>
      <form onSubmit={(e) => {
        e.preventDefault();
        run(async (step) => {
          const v = parse(text, sym);
          if (!s.relayer) throw new Error('The relayer does not answer, and the other side needs it to take the money. Try again later.');
          const secret = newGiftSecret();
          const note = memo.trim() || undefined;
          setMade('');
          try {
            await s.spend(sym, { pay: { to: giftKeys(secret), amount: v + taking } }, step, undefined, undefined, (tx) => c.gifts.add(secret, tx, { amount: text, memo: note }));
          } catch (err) {
            if (err instanceof RelayerRefused || /You declined it/.test(explain(err))) await c.gifts.remove(toHex(secret));
            throw err;
          }
          setMade(giftLink({ secret, memo: note }));
          setText(''); setMemo('');
          return { kind: 'good', text: `The link holds ${show(v, sym)}. You can take it back below until someone opens it.` };
        });
      }}>
        <Amount {...{ text, setText, sym, setSym }} hint={`${show(c.scan.readyBalance(c.assetOf(sym)), sym)} is ready to use.`} />
        <label>Note for them<input maxLength={120} value={memo} onChange={(e) => setMemo(e.target.value)} /><small>Optional. Travels inside the link only.</small></label>
        <Summary rows={[
          ['Fee for sending', s.direct ? 'None' : s.relayer ? show(s.feeOf(sym), sym) : 'Unknown'],
          ['Fee for taking it, paid by you', s.relayer ? show(taking, sym) : 'Unknown'],
          ['Leaves your balance', amount === null ? 'Enter an amount' : show(amount + taking + s.feeOf(sym), sym)],
        ]} />
        {s.Route}
        <div className="row"><button className="btn" disabled={busy || !text}>Make the link</button></div>
        <Message say={say} />
        {made && <><label>Your link<textarea readOnly value={made} onFocus={(e) => e.target.select()} /></label><div className="row"><Copy text={made}>Copy link</Copy></div></>}
      </form>
      <Links c={c} />
    </>
  );
}

const STATE = { missing: 'Not on the chain', waiting: 'Not taken yet', taken: 'Taken' };

function Links({ c }: { c: Ctx }) {
  const { say, busy, run } = useAction();
  if (!c.gifts.list.length && !say) return null;
  const back = (g: SentGift) => run(async (step) => {
    step('Reading the link');
    const keys = giftKeys(fromHex(g.secret));
    const scan = new Scanner(c.client, c.d.pool, BigInt(c.d.block), keys);
    const relayer = await relayerInfo(c.d);
    await scan.sync();
    step('Making the proof on this device');
    const got = await takeAll({ chainId: c.d.chainId, pool: c.d.pool, keys, scan, artifacts, relayer, to: c.keys, send: (tx) => { tx.proof.commitments.forEach((x) => madeHere.add(x)); return sendRelayed(relayer, tx); } });
    await c.refresh();
    return { kind: 'good', text: `${got.map((x) => show(x.amount, symOf(x))).join(' and ')} is back in your balance.` };
  });
  return (
    <div className="stack block">
      <h3>Links you made</h3>
      <ul className="list">{c.gifts.list.map((g) => {
        const state = c.gifts.state(g, c.scan);
        return (
          <li key={g.secret}><span>{g.amount} {symOf(g)}{g.memo && <span className="hint"> {g.memo}</span>}<br /><span className="hint">{STATE[state]}, made {when(g.at)}</span></span>
            <span className="row">
              {state === 'waiting' && <><Copy text={giftLink({ secret: fromHex(g.secret), memo: g.memo })}>Copy link</Copy><button type="button" className="btn quiet small" disabled={busy} onClick={() => back(g)}>Take back</button></>}
              {state === 'taken' && <button type="button" className="btn quiet small" disabled={busy} onClick={() => run(async () => { await c.gifts.remove(g.secret); return null; })}>Clear</button>}
            </span></li>
        );
      })}</ul>
      <p className="hint">This list is stored on this device only. Your 24 words do not bring it back, so keep a link until it is taken.</p>
      <Message say={say} />
    </div>
  );
}

/** Opens a link with money in it. Needs no balance and no account. */
function Take({ d, gift, keys, wantKeys, close }: { d: Deployment; gift: Gift; keys: Keys | null; wantKeys: () => void; close: () => void }) {
  const mine = useRef(giftKeys(gift.secret)).current;
  const scan = useRef<Scanner>(null as never);
  scan.current ??= new Scanner(clientOf(d), d.pool, BigInt(d.block), mine);
  const [relayer, setRelayer] = useState<RelayerInfo | null>(null);
  const [sums, setSums] = useState<{ asset: Hex; amount: bigint }[] | null>(null);
  const [to, setTo] = useState('');
  const [done, setDone] = useState(false);
  const { say, busy, run } = useAction();
  const look = () => run(async (step) => {
    step('Reading the pool');
    const r = await relayerInfo(d);
    await scan.current.sync();
    const all = takeable(scan.current, (a) => (BigInt(a) === 0n ? r.ethFee : r.tokenFee));
    setRelayer(r);
    setSums(all);
    return all.length ? null : { kind: 'warn', text: emptyReason(scan.current) };
  });
  useEffect(() => { look(); }, []);
  const total = sums?.map((x) => show(x.amount, symOf(x))).join(' and ');
  const take = (target: Keys | Hex) => run(async (step) => {
    step('Making the proof on this device');
    const got = await takeAll({ chainId: d.chainId, pool: d.pool, keys: mine, scan: scan.current, artifacts, relayer, to: target, send: (tx) => { step('The relayer is sending it'); return sendRelayed(relayer!, tx); } });
    setDone(true);
    const sum = got.map((x) => show(x.amount, symOf(x))).join(' and ');
    return { kind: 'good', text: typeof target === 'string'
      ? <>{sum} went to {target.slice(0, 8)}…{target.slice(-6)}.{d.explorer && <> <a href={`${d.explorer}/tx/${got[0].hash}`} target="_blank" rel="noreferrer noopener">See the transaction</a></>}</>
      : `${sum} is in your private balance.` };
  });
  return (
    <main className="gate">
      <h2>{total ? <>Someone sent you {total}</> : 'Someone sent you money'}</h2>
      {gift.memo && <p>They wrote: “{gift.memo}”</p>}
      {!done && total && <p>Take it soon. Anyone who has this link can, and so can the person who made it. The fee is already paid.</p>}
      <div className="stack">
        {!done && total && (keys
          ? <div className="row"><button className="btn" disabled={busy} onClick={() => take(keys)}>Take it into this balance</button><button type="button" className="link" onClick={close}>Not now</button></div>
          : <>
            <form onSubmit={(e) => { e.preventDefault(); if (isAddress(to) && BigInt(to) !== 0n) take(to); else run(async () => { throw new Error('Enter a full address that starts with 0x.'); }); }}>
              <label>Your wallet address on Robinhood Chain<input className="mono" spellCheck={false} placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value.trim())} /><small>The address and the amount become public. Who sent it does not.</small></label>
              <div className="row"><button className="btn" disabled={busy || !to}>Send it there</button></div>
            </form>
            <p><button className="link" disabled={busy} onClick={wantKeys}>Keep it private in a Hollowoak balance instead</button></p>
          </>)}
        <Message say={say} />
        {!total && !busy && <div className="row"><button className="btn quiet" onClick={look}>Look again</button><button type="button" className="link" onClick={close}>Open the app</button></div>}
        {done && <div className="row"><button className="btn quiet" onClick={close}>{keys ? 'Go to my balance' : 'Open the app'}</button></div>}
      </div>
    </main>
  );
}

/** A receipt for a payment we just made, signed with our ML-DSA key. */
function receiptFor(c: Ctx, sent: Note) {
  const index = c.scan.tree.leaves.indexOf(commitment(sent));
  return JSON.stringify(signReceipt(makeReceipt(c.d.chainId, c.d.pool, index, sent), c.keys));
}

const when = (at: number) => new Date(at * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const leaves = (at: number) => `It leaves around ${when(at)}. You can close this page. See or cancel it under Overview.`;

function PayOne({ c }: { c: Ctx }) {
  const [code, setCode] = useState(c.request?.code ?? '');
  const [text, setText] = useState(c.request?.amount ?? '');
  const [sym, setSym] = useState<Symbol_>(c.request?.asset ?? 'USDG');
  const s = useSpend(c);
  const { say, busy, run } = useAction();
  let to: PaymentCode | null = null;
  let bad = '';
  try { if (code) to = decodeCode(code); } catch (e) { bad = (e as Error).message; }
  const self = to?.owner === c.keys.owner;
  const asked = c.request && code === c.request.code;
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      run(async (step) => {
        const amount = parse(text, sym);
        const { tx, at } = await s.spend(sym, { pay: { to: to!, amount } }, step, undefined, code);
        if (at) { setText(''); setCode(''); return { kind: 'good', text: leaves(at) }; }
        const sent = tx.notes.find((n) => n.owner === to!.owner && n.amount === amount)!;
        const receipt = receiptFor(c, sent);
        setText(''); setCode('');
        return { kind: 'good', text: (
          <div className="stack"><span>Paid {show(amount, sym)}. The receiver sees it the next time their app reads the pool.</span>
            <span className="row"><Copy text={receipt}>Copy receipt</Copy></span>
            <span className="hint">The receipt proves this one payment, signed by you, to whoever you give it to. It is not saved after you leave this tab.</span></div>
        ) };
      });
    }}>
      {asked && <div className="say">This came from a payment link{c.request!.memo ? <>. The sender wrote: “{c.request!.memo}”</> : ''}. Links can be faked, so check the six words.</div>}
      <label>Their payment code<textarea spellCheck={false} placeholder="oak1…" value={code} onChange={(e) => setCode(e.target.value)} aria-invalid={!!bad} />{bad && <small>{bad}</small>}</label>
      {to && <div className={`say ${self ? 'warn' : ''}`}><span className="finger">{codeWords(to)}</span><br />{self ? 'This is your own code.' : 'Call them and check that they see the same six words.'}</div>}
      <Amount {...{ text, setText, sym, setSym }} />
      <Summary rows={[['Relayer fee', s.direct ? 'None' : s.relayer ? show(s.feeOf(sym), sym) : 'Unknown'], ['What the chain shows', s.direct ? 'Your wallet, no amount' : 'The fee and its asset']]} />
      {s.When}
      {s.Route}
      <div className="row"><button className="btn" disabled={busy || !to || !text}>Pay privately</button></div>
      <Message say={say} />
    </form>
  );
}

const MANY = 10;

function PayMany({ c }: { c: Ctx }) {
  const [list, setList] = useState('');
  const [sym, setSym] = useState<Symbol_>('USDG');
  const [receipts, setReceipts] = useState<string[]>([]);
  const [pauses, setPauses] = useState(false);
  const s = useSpend(c);
  const { say, busy, run } = useAction();
  const rows = list.split('\n').map((x) => x.trim()).filter(Boolean).map((line) => {
    try {
      const m = /^([\d.]+)[\s,;]+(oak1\S+|0x[0-9a-fA-F]{40})$/.exec(line);
      if (!m) throw new Error('Write the amount, a space, then a code or an 0x address.');
      const amount = parse(m[1], sym);
      if (m[2].startsWith('oak1')) return { amount, to: decodeCode(m[2]), out: null, error: '' };
      if (!isAddress(m[2]) || BigInt(m[2]) === 0n) throw new Error('That address has a typo.');
      return { amount, to: null, out: m[2], error: '' };
    } catch (e) {
      return { amount: 0n, to: null, out: null, error: (e as Error).message };
    }
  });
  const bad = rows.some((x) => x.error) || rows.length > MANY;
  const total = rows.reduce((t, x) => t + x.amount + s.feeOf(sym), 0n);
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      run(async (step) => {
        const have = c.scan.readyBalance(c.assetOf(sym));
        if (total > have) throw new Error(`You need ${show(total, sym)} with fees. ${show(have, sym)} is ready to use.`);
        const done: string[] = [];
        setReceipts([]);
        for (const [i, row] of rows.entries()) {
          try {
            if (pauses && i) {
              const [x] = crypto.getRandomValues(new Uint32Array(1));
              for (let left = 20 + (x % 160); left > 0; left--) { step(`Payment ${i + 1} of ${rows.length} leaves in ${left} seconds. Keep this page open.`); await new Promise((ok) => setTimeout(ok, 1000)); }
            }
            const what = row.out ? { withdraw: row.amount, recipient: row.out as Hex } : { pay: { to: row.to!, amount: row.amount } };
            const { tx } = await s.spend(sym, what, (t) => step(`Payment ${i + 1} of ${rows.length}: ${t}`));
            if (row.to) done.push(receiptFor(c, tx.notes.find((n) => n.owner === row.to!.owner && n.amount === row.amount)!));
            setReceipts([...done]);
          } catch (err) {
            setList(list.split('\n').map((x) => x.trim()).filter(Boolean).slice(i).join('\n'));
            throw new Error(`${i} of ${rows.length} went out. Payment ${i + 1} stopped: ${explain(err)} The unpaid lines are still here.`);
          }
        }
        setList('');
        return { kind: 'good', text: `All ${rows.length} payments went out.` };
      });
    }}>
      <label>Asset<select value={sym} onChange={(e) => setSym(e.target.value as Symbol_)}><option>USDG</option><option>ETH</option></select></label>
      <label>Payments<textarea style={{ minHeight: 190, whiteSpace: 'pre', overflowX: 'auto' }} wrap="off" spellCheck={false} placeholder={'25 oak1…\n40.5 0x…'} value={list} disabled={busy} onChange={(e) => setList(e.target.value)} /><small>Amount, a space, then a payment code or an 0x address. {MANY} lines at most.</small></label>
      {rows.length > 0 && <ul className="list">{rows.map((x, i) => <li key={i}><span>{x.to ? codeWords(x.to) : x.out ? <span className="mono">{x.out.slice(0, 8)}…{x.out.slice(-6)}</span> : `Line ${i + 1}`}{!x.error && <span className="hint"> {x.to ? 'private' : 'address and amount are public'}</span>}</span><strong>{x.error || show(x.amount, sym)}</strong></li>)}</ul>}
      <Summary rows={[['Fees', s.direct ? 'None' : s.relayer ? show(s.feeOf(sym) * BigInt(rows.length), sym) : 'Unknown'], ['Total', bad ? 'Fix the lines first' : show(total, sym)]]} />
      <label className="check"><input type="checkbox" checked={pauses} onChange={(e) => setPauses(e.target.checked)} /><span>Random pauses between payments<br /><small>Up to three minutes each, so they do not look like one batch.</small></span></label>
      {s.Route}
      <div className="row"><button className="btn" disabled={busy || bad || !rows.length}>Pay {rows.length || ''}</button>{receipts.length > 0 && <Copy text={`[${receipts.join(',\n')}]`}>{`Copy ${receipts.length} receipts`}</Copy>}</div>
      <Message say={say} />
    </form>
  );
}

function Withdraw({ c }: { c: Ctx }) {
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  const [sym, setSym] = useState<Symbol_>('USDG');
  const s = useSpend(c);
  const { say, busy, run } = useAction();
  const asset = c.assetOf(sym);
  const deposits = c.scan.movements.filter((m) => m.amount > 0n && BigInt(m.asset) === BigInt(asset));
  let amount: bigint | null = null;
  try { amount = parse(text, sym); } catch { /* still typing */ }
  const same = amount === null ? 0 : deposits.filter((m) => m.amount === amount).length;
  const sameWithFee = amount === null ? 0 : deposits.filter((m) => m.amount === amount! + s.feeOf(sym)).length;
  const risk = amount === null ? null
    : deposits.length < 10 ? `Only ${deposits.length} ${sym} deposit${deposits.length === 1 ? ' has' : 's have'} ever entered this pool. That is too few to hide among.`
    : same === 1 || sameWithFee === 1 ? 'Exactly one deposit has this amount, so anyone can match the two. Pick another amount.' : null;
  const linked = c.wallet && to.toLowerCase() === c.wallet.address.toLowerCase();
  return (
    <section className="pane">
      <h2>Take funds out</h2>
      <p>The receiving address and the amount become public. Where it came from does not.</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        run(async (step) => {
          const v = parse(text, sym);
          if (!isAddress(to) || BigInt(to) === 0n) throw new Error('Enter a full address that starts with 0x.');
          const { at } = await s.spend(sym, { withdraw: v, recipient: to }, step, undefined, to);
          setText('');
          if (at) return { kind: 'good', text: leaves(at) };
          return { kind: 'good', text: `${show(v, sym)} went to ${to.slice(0, 8)}…${to.slice(-6)}.` };
        });
      }}>
        <label>Receiving address<input className="mono" spellCheck={false} placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value.trim())} />{linked && <small>This is the wallet you deposit from. Use a new address to keep them apart.</small>}</label>
        <Amount {...{ text, setText, sym, setSym }} hint={`${show(c.scan.readyBalance(asset), sym)} is ready to use.`} />
        <Common sym={sym} pick={setText} />
        {risk && <div className="say warn">{risk}</div>}
        <Summary rows={[['Relayer fee', s.direct ? 'None' : s.relayer ? show(s.feeOf(sym), sym) : 'Unknown'], ['Leaves your balance', amount === null ? 'Enter an amount' : show(amount + s.feeOf(sym), sym)]]} />
        {s.When}
        {s.Route}
        <div className="row"><button className="btn" disabled={busy || !to || !text}>Withdraw</button></div>
        <Message say={say} />
      </form>
    </section>
  );
}

const DOING: Record<Step, string> = {
  gas: 'Sending ETH for network fees to the one-time address', leave: 'Taking the money out through the relayer', arriving: 'Waiting for the chain',
  trade: 'Trading on Uniswap', enter: 'Putting the result into your private balance', over: 'Done',
};
const SLIPS = [['0.1', 10n], ['0.5', 50n], ['1', 100n], ['3', 300n]] as const;

function SwapPane({ c }: { c: Ctx }) {
  const [buying, setBuying] = useState(false);
  const [text, setText] = useState('');
  const [sym, setSym] = useState<Symbol_>('ETH');
  const [slip, setSlip] = useState(50n);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [trouble, setTrouble] = useState('');
  const [relayer, setRelayer] = useState<RelayerInfo | null>(null);
  const { say, busy, run } = useAction();
  const to = other(sym);
  const here = canSwap(c.d.chainId);
  let amount: bigint | null = null;
  try { amount = parse(text, sym); } catch { /* still typing */ }
  useEffect(() => {
    setQuote(null); setTrouble('');
    if (amount === null || !here || busy) return;
    let old = false;
    const ask = () => c.swaps.quote(sym, amount!).then((q) => { if (!old) { setQuote(q); setTrouble(''); } }, (e) => { if (!old) { setQuote(null); setTrouble(explain(e)); } });
    const wait = setTimeout(ask, 500);
    const again = setInterval(ask, 15_000);
    return () => { old = true; clearTimeout(wait); clearInterval(again); };
  }, [text, sym, busy]);
  useEffect(() => { relayerInfo(c.d).then(setRelayer, () => setRelayer(null)); }, [c.d, busy]);

  const deposits = c.scan.movements.filter((m) => m.amount > 0n).length;
  const ready = c.scan.readyBalance(c.assetOf(sym));
  const min = quote && quote.out * (10_000n - slip) / 10_000n;
  if (!here) return <section className="pane"><h2>Swap in private</h2><p>There is no exchange on this network. Swaps work on Robinhood Chain mainnet.</p></section>;
  return (
    <section className="pane">
      <h2>Swap in private</h2>
      <div className="chips ways"><button type="button" aria-pressed={!buying} onClick={() => setBuying(false)}>ETH and USDG</button><button type="button" aria-pressed={buying} onClick={() => setBuying(true)}>Buy $HOLLOW</button></div>
      {buying ? <BuyHollow c={c} /> : <>
      <p>Your money leaves the pool to an address used only once, trades on Uniswap, and comes back into your balance. Everyone can see the trade. Whose it is stays hidden.</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        run(async (step) => {
          const v = parse(text, sym);
          step('Checking the price');
          const now = await c.swaps.quote(sym, v);
          if (!min || now.out < min) { setQuote(now); throw new Error('The price just moved. Look at the new one and try again.'); }
          const r = await relayerInfo(c.d);
          const fee = sym === 'ETH' ? r.ethFee : r.tokenFee;
          if (v + fee > c.scan.readyBalance(c.assetOf(sym))) throw new Error(`You need ${show(v + fee, sym)} with the relayer fee. ${show(ready, sym)} is ready to use.`);
          if (sym === 'USDG' && now.reserve + r.ethFee > c.scan.readyBalance(ETH)) throw new Error(`Swapping USDG also needs ${show(now.reserve + r.ethFee, 'ETH')} in your private balance, for network fees. Deposit a little ETH first.`);
          const s = await c.swaps.start(sym, v, min);
          setText('');
          return finish(c, s.i, step);
        });
      }}>
        <Amount {...{ text, setText, sym, setSym }} hint={`${show(ready, sym)} is ready to use.`} />
        <Common sym={sym} pick={setText} />
        <label>Give up if the price gets worse by<select value={String(slip)} onChange={(e) => setSlip(BigInt(e.target.value))}>{SLIPS.map(([t, v]) => <option key={t} value={String(v)}>{t}%</option>)}</select></label>
        <Summary rows={[
          ['You get about', amount === null ? 'Enter an amount' : quote ? show(quote.out, to) : trouble ? 'No price' : 'Asking Uniswap'],
          ['At least', min ? show(min, to) : ''],
          ['Uniswap pool fee, included', quote ? `${quote.fee / 10_000}%` : ''],
          ['Relayer fee', !relayer ? 'Unknown' : sym === 'ETH' ? show(relayer.ethFee, 'ETH') : `${show(relayer.tokenFee, 'USDG')} and ${show(relayer.ethFee, 'ETH')}`],
          ['Kept for network fees', quote ? `up to ${show(quote.reserve, 'ETH')}` : ''],
        ]} />
        {trouble && <div className="say bad">{trouble}</div>}
        {deposits < 10 && <div className="say warn">Only {deposits} deposit{deposits === 1 ? ' has' : 's have'} ever entered this pool. If you swap soon after your own deposit, people can guess it is you.</div>}
        <div className="row"><button className="btn" disabled={busy || !quote || !!trouble}>Swap to {to}</button></div>
        <p className="hint">It takes about a minute. Keep this page open. If it closes, you can continue here later. The RPC you use sees your IP address next to the trade.</p>
        <Message say={say} />
      </form></>}
      <Swaps c={c} />
    </section>
  );
}

const hollow = (v: bigint) => `${Number(formatUnits(v, 18)).toLocaleString('en-US', { maximumFractionDigits: v < 10n ** 20n ? 2 : 0 })} HOLLOW`;
/** What a swap brings, named. */
const brings = (s: Swap, v: bigint) => (s.buy ? hollow(v) : show(v, other(s.from)));

function BuyHollow({ c }: { c: Ctx }) {
  const [text, setText] = useState('');
  const [to, setTo] = useState('');
  const [slip, setSlip] = useState(300n);
  const [quote, setQuote] = useState<Awaited<ReturnType<Swapper['quoteHollow']>> | null>(null);
  const [trouble, setTrouble] = useState('');
  const [relayer, setRelayer] = useState<RelayerInfo | null>(null);
  const { say, busy, run } = useAction();
  let amount: bigint | null = null;
  try { amount = parse(text, 'ETH'); } catch { /* still typing */ }
  useEffect(() => {
    setQuote(null); setTrouble('');
    if (amount === null || busy) return;
    let old = false;
    const ask = () => c.swaps.quoteHollow(amount!).then((q) => { if (!old) { setQuote(q); setTrouble(''); } }, (e) => { if (!old) { setQuote(null); setTrouble(explain(e)); } });
    const wait = setTimeout(ask, 500);
    const again = setInterval(ask, 15_000);
    return () => { old = true; clearTimeout(wait); clearInterval(again); };
  }, [text, busy]);
  useEffect(() => { relayerInfo(c.d).then(setRelayer, () => setRelayer(null)); }, [c.d, busy]);
  const min = quote && quote.out * (10_000n - slip) / 10_000n;
  const ready = c.scan.readyBalance(ETH);
  return (
    <>
      <p>Pays with your private ETH. The $HOLLOW goes to an address you choose, because the pool can only hold ETH and USDG. Everyone sees that address buy. Nobody sees who paid.</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        run(async (step) => {
          const v = parse(text, 'ETH');
          if (!isAddress(to) || BigInt(to) === 0n) throw new Error('Enter a full address that starts with 0x.');
          step('Checking the price');
          const now = await c.swaps.quoteHollow(v);
          if (!min || now.out < min) { setQuote(now); throw new Error('The price just moved. Look at the new one and try again.'); }
          const r = await relayerInfo(c.d);
          if (v + r.ethFee > c.scan.readyBalance(ETH)) throw new Error(`You need ${show(v + r.ethFee, 'ETH')} with the relayer fee. ${show(c.scan.readyBalance(ETH), 'ETH')} is ready to use.`);
          const s = await c.swaps.start('ETH', v, min, to);
          setText('');
          return finish(c, s.i, step);
        });
      }}>
        <label>Amount in ETH<input inputMode="decimal" placeholder="0" value={text} onChange={(e) => setText(e.target.value.trim())} /><small>{show(ready, 'ETH')} is ready to use.</small></label>
        <Common sym="ETH" pick={setText} />
        <label>Address that gets the $HOLLOW<input className="mono" spellCheck={false} placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value.trim())} /><small>Use one that nobody ties to you. The ETH left from network fees goes there too, so it can pay for its first transaction.</small></label>
        {c.wallet && to.toLowerCase() === c.wallet.address.toLowerCase() && <div className="say warn">This is the wallet you connected here. If you deposited from it, buying to it ties the two together again.</div>}
        <label>Give up if the price gets worse by<select value={String(slip)} onChange={(e) => setSlip(BigInt(e.target.value))}>{[1, 3, 5, 10].map((p) => <option key={p} value={p * 100}>{p}%</option>)}</select></label>
        <Summary rows={[
          ['You get about', amount === null ? 'Enter an amount' : quote ? hollow(quote.out) : trouble ? 'No price' : 'Asking Uniswap'],
          ['At least', min ? hollow(min) : ''],
          ['Your trade moves the price by', quote ? `${quote.impact.toFixed(1)}%` : ''],
          ['Relayer fee', relayer ? show(relayer.ethFee, 'ETH') : 'Unknown'],
          ['Kept for network fees', quote ? `up to ${show(quote.reserve, 'ETH')}` : ''],
        ]} />
        {trouble && <div className="say bad">{trouble}</div>}
        {quote && quote.impact > 5 && <div className="say warn">Few people trade $HOLLOW yet, so this amount pushes the price up against you. A smaller one gets a better price.</div>}
        <div className="row"><button className="btn" disabled={busy || !quote || !!trouble || !to}>Buy $HOLLOW</button></div>
        <p className="hint">The price of a small token can fall to nothing. It cannot be swapped back in here. Keep this page open for about a minute, or continue later.</p>
        <Message say={say} />
      </form>
    </>
  );
}

async function finish(c: Ctx, i: number, step: (t: string) => void): Promise<Say> {
  try {
    const s = await c.swaps.run(i, (x) => step(DOING[x]));
    if (s.buy && s.end === 'bought') return { kind: 'good', text: s.got ? `Done. ${hollow(BigInt(s.got))} is at ${s.buy.slice(0, 8)}…${s.buy.slice(-4)}.` : 'Done. The $HOLLOW is at your address.' };
    return { kind: 'good', text: s.got ? `Done. ${show(BigInt(s.got), s.end === 'returned' ? s.from : other(s.from))} is in your private balance.` : 'Done.' };
  } finally {
    await c.refresh();
  }
}

const ENDS = { bought: 'Bought', swapped: 'Swapped', returned: 'Put back, not swapped', sent: 'Sent to an address' };

function Swaps({ c }: { c: Ctx }) {
  const { say, setSay, busy, run } = useAction();
  const [moved, setMoved] = useState<{ i: number; out: bigint } | null>(null);
  const [out, setOut] = useState<number | null>(null);
  const [address, setAddress] = useState('');
  const go = (i: number, before?: () => Promise<unknown>) => run(async (step) => {
    setMoved(null);
    try {
      await before?.();
      return await finish(c, i, step);
    } catch (e) {
      if (e instanceof PriceMoved) setMoved({ i, out: e.out });
      throw e;
    }
  });
  const row = (s: Swap) => {
    const moving = c.swaps.moving(s.i);
    return (
      <li key={s.i}><span>{s.found ? `${show(BigInt(s.amount), s.from)}, found again` : `${show(BigInt(s.amount), s.from)} to ${s.got && (s.end === 'swapped' || s.end === 'bought') ? brings(s, BigInt(s.got)) : s.buy ? 'HOLLOW' : other(s.from)}`}<br />
        <span className="hint">{s.end ? `${ENDS[s.end]}, ` : moving ? 'Moving, ' : 'Not finished, '}{when(s.at)}{c.d.explorer && <>, <a href={`${c.d.explorer}/address/${c.swaps.address(s.i)}`} target="_blank" rel="noreferrer noopener">one-time address</a></>}</span></span>
        {!moving && <span className="row">
          {s.end ? <button type="button" className="btn quiet small" disabled={busy} onClick={() => run(async () => { await c.swaps.forget(s.i); return null; })}>Clear</button> : <>
            <button type="button" className="btn small" disabled={busy} onClick={() => (moved?.i === s.i || s.found ? go(s.i, () => c.swaps.reprice(s.i, s.buy ? 300n : 50n)) : go(s.i))}>{moved?.i === s.i ? `Take ${brings(s, moved.out)}` : s.found ? `Swap to ${other(s.from)}` : 'Continue'}</button>
            <button type="button" className="btn quiet small" disabled={busy} onClick={() => run(async (step) => {
              step('Checking where the money is');
              const at = await c.swaps.step(s);
              // Nothing has left the pool yet, so there is nothing to put back.
              if (at === 'gas' || at === 'leave') { await c.swaps.forget(s.i); return { kind: 'good', text: 'Stopped. The money never left your balance.' }; }
              step('Putting it back');
              const r = await c.swaps.back(s.i);
              await c.refresh();
              return { kind: 'good', text: `${show(BigInt(r.got!), r.from)} is back in your balance, not swapped.` };
            })}>Put it back</button>
            <button type="button" className="link" disabled={busy} onClick={() => { setSay(null); setOut(out === s.i ? null : s.i); }}>Send out</button>
          </>}
        </span>}</li>
    );
  };
  return (
    <div className="stack block">
      {c.swaps.list.length > 0 && <><h3>Your swaps</h3><ul className="list swaps">{c.swaps.list.map(row)}</ul></>}
      {out !== null && c.swaps.open.some((s) => s.i === out) && (
        <form onSubmit={(e) => { e.preventDefault(); run(async (step) => {
          if (!isAddress(address) || BigInt(address) === 0n) throw new Error('Enter a full address that starts with 0x.');
          step('Sending');
          await c.swaps.sendOut(out, address);
          setOut(null); setAddress('');
          return { kind: 'good', text: 'Everything at the one-time address was sent.' };
        }); }}>
          <label>Send the money to this address instead<input className="mono" spellCheck={false} placeholder="0x…" value={address} onChange={(e) => setAddress(e.target.value.trim())} /><small>For when the pool takes no more deposits. The address and the amount are public.</small></label>
          <div className="row"><button className="btn quiet" disabled={busy || !address}>Send everything there</button></div>
        </form>
      )}
      <Message say={say} />
      <p><button type="button" className="link" disabled={busy} onClick={() => run(async (step) => {
        step('Looking at your one-time addresses');
        const n = await c.swaps.search();
        return { kind: n ? 'warn' : 'good', text: n ? `Found ${n} with money in ${n === 1 ? 'it' : 'them'}. See the list above.` : 'No money was left outside.' };
      })}>Find a swap I started on another device</button></p>
    </div>
  );
}

const TOOLS = { prove: 'Prove what you hold', seal: 'Seal a message', open: 'Open a sealed one' };

function Tools({ c }: { c: Ctx }) {
  const [way, setWay] = useState<keyof typeof TOOLS>('prove');
  const Pane = { prove: ProveFunds, seal: SealFor, open: OpenSealed }[way];
  return (
    <section className="pane">
      <h2>{{ prove: 'Show an amount, not your balance', seal: 'Seal it so only they can read it', open: 'Open what was sealed to you' }[way]}</h2>
      <div className="chips ways">{Object.entries(TOOLS).map(([k, t]) => <button key={k} type="button" aria-pressed={way === k} onClick={() => setWay(k as keyof typeof TOOLS)}>{t}</button>)}</div>
      <Pane c={c} />
    </section>
  );
}

const proofLink = (m: Pick<MadeProof, 'link'>) => `${location.origin}/tools.html${m.link}`;

function ProveFunds({ c }: { c: Ctx }) {
  const [text, setText] = useState('');
  const [sym, setSym] = useState<Symbol_>('ETH');
  const [note, setNote] = useState('');
  const [made, setMade] = useState<MadeProof | null>(null);
  const { say, busy, run } = useAction();
  const end = useAction();
  const s = useSpend(c);
  return (
    <>
      <p>Makes a link that says: whoever made this holds at least this much in the pool. It does not say how much more, and it names no wallet. Nothing is sent and nothing moves.</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        setMade(null);
        run(async (step) => {
          const min = parse(text, sym);
          step('Making the proof on this device');
          const p = await proveFunds({ chainId: c.d.chainId, pool: c.d.pool, keys: c.keys, scan: c.scan, asset: c.assetOf(sym), min, note }, artifacts);
          setMade(await c.proofs.add(p));
          return { kind: 'good', text: 'Your proof is ready. Send the link to the person it is for.' };
        });
      }}>
        <Amount {...{ text, setText, sym, setSym }} hint={`${show(c.scan.readyBalance(c.assetOf(sym)), sym)} is ready to use. Prove less than you hold.`} />
        <label>Who is it for, and why<input maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For Ben, about the flat, 24 December" /><small>Part of the proof, and everyone with the link reads it. It stops others from showing your proof as theirs.</small></label>
        <div className="row"><button className="btn" disabled={busy || !note.trim()}>Make the proof</button></div>
        <Message say={say} />
        {made && <><textarea readOnly aria-label="Link to the proof" value={proofLink(made)} /><div className="row"><Copy text={proofLink(made)}>Copy link</Copy></div></>}
      </form>
      <p className="hint block">The proof holds until these notes move. Its reader can see that moment, and which transaction it was. Press End first if you want to use the money without them following. That moves the notes to yourself in private, for one relayer fee.</p>
      {c.proofs.list.length > 0 && (
        <div className="stack block">
          <h3>Proofs you made</h3>
          <ul className="list swaps">{c.proofs.list.map((m) => {
            const p = decodeFunds(m.link)!;
            const over = c.proofs.over(m, c.scan);
            return (
              <li key={m.link}><span>At least {show(p.min, fundsAsset(p))}<br /><span className="hint">{p.note}. {when(m.at)}. {over ? 'Over, its notes have moved' : 'Holds'}</span></span>
                <span className="row">{over ? <button type="button" className="btn quiet small" disabled={end.busy} onClick={() => end.run(async () => { await c.proofs.remove(m.link); return null; })}>Clear</button> : <>
                  <Copy text={proofLink(m)}>Copy link</Copy>
                  <button type="button" className="btn quiet small" disabled={end.busy} onClick={() => end.run(async (step) => {
                    const notes = c.proofs.notes(m, c.scan);
                    if (!notes.length) throw new Error('These notes are reserved for a payment that leaves later.');
                    await s.spend(fundsAsset(p), {}, step, notes);
                    return { kind: 'good', text: 'Ended. The proof no longer holds, and its reader cannot follow the money from here.' };
                  })}>End</button>
                </>}</span></li>
            );
          })}</ul>
          <Message say={end.say} />
        </div>
      )}
    </>
  );
}

function SealFor({ c }: { c: Ctx }) {
  return (
    <>
      <p>For a password, an address or a contract. It is sealed with the same post-quantum encryption as your notes and never touches the chain. Send the result over any chat or mail.</p>
      <SealForm sign={c.keys} />
    </>
  );
}

function OpenSealed({ c }: { c: Ctx }) {
  const [text, setText] = useState('');
  const [out, setOut] = useState<{ from: string | null; text: string | null; name: string | null } | null>(null);
  const { say, busy, run } = useAction();
  const open = (box: () => Promise<Uint8Array>) => {
    setOut(null);
    run(async () => {
      const r = unseal(await box(), c.keys);
      if (r.name !== null) saveFile(r.name, r.data);
      setOut({ from: r.from, name: r.name, text: r.name === null ? new TextDecoder().decode(r.data) : null });
      return null;
    });
  };
  return (
    <>
      <p>Paste a message that starts with oakseal1, or pick a file that ends in .oakseal. It opens on this device.</p>
      <form onSubmit={(e) => { e.preventDefault(); open(async () => readSealedText(text)); }}>
        <label>Sealed message<textarea spellCheck={false} placeholder="oakseal1…" value={text} onChange={(e) => setText(e.target.value)} /></label>
        <div className="row"><button className="btn" disabled={busy || !text.trim()}>Open it</button></div>
        <label>Or a sealed file<input type="file" accept=".oakseal" onChange={(e) => { const f = e.target.files?.[0]; if (f) open(async () => new Uint8Array(await f.arrayBuffer())); e.target.value = ''; }} /></label>
      </form>
      <Message say={say} />
      {out && (
        <div className="stack block" aria-live="polite">
          <h3>{out.name !== null ? 'Saved to your downloads' : 'It says'}</h3>
          {out.text !== null ? <p className="letter">{out.text}</p> : <p className="mono">{out.name}</p>}
          <div className={`say ${out.from ? 'good' : 'warn'}`}>{out.from ? <>Signed by <strong>{out.from}</strong>. Compare these words with the ones the sender told you.</> : 'Nobody signed this. Anyone with your payment code can have written it.'}</div>
          {out.name !== null && <p className="hint">Only open files from people you know. Sealing hides a file, it does not make it safe.</p>}
        </div>
      )}
    </>
  );
}

function Receive({ c }: { c: Ctx }) {
  const code = encodeCode(c.keys);
  const [text, setText] = useState('');
  const [sym, setSym] = useState<Symbol_>('USDG');
  const [memo, setMemo] = useState('');
  let amount: string | undefined;
  let bad = '';
  try { if (text) { parse(text, sym); amount = text; } } catch (e) { bad = (e as Error).message; }
  const link = `${location.origin}${location.pathname}${encodeRequest({ code, amount, asset: sym, memo: memo.trim() || undefined })}`;
  return (
    <section className="pane">
      <h2>Get paid</h2>
      <p>Send your code or a link to the person who pays you. It is long because post-quantum keys are long. People who hold the same code can tell it is the same receiver.</p>
      <div className="stack">
        <label>Your payment code<textarea readOnly value={code} onFocus={(e) => e.target.select()} /></label>
        <div className="row"><Copy text={code}>Copy code</Copy></div>
        <div><p className="hint">Six words to read out loud, so they know nobody swapped the code</p><p className="finger">{codeWords(c.keys)}</p></div>
        <h3 style={{ marginTop: 22 }}>Ask for an amount</h3>
        <Amount {...{ text, setText, sym, setSym }} hint={bad || 'Leave it empty to let them choose.'} />
        <label>What it is for<input maxLength={120} value={memo} onChange={(e) => setMemo(e.target.value)} /><small>Travels inside the link only. It never goes on the chain or to a server.</small></label>
        <div className="row"><Copy text={link}>Copy payment link</Copy></div>
      </div>
    </section>
  );
}

const symOf = (n: Pick<Note, 'asset'>): Symbol_ => (BigInt(n.asset) === 0n ? 'ETH' : 'USDG');

function save(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function statement(c: Pick<Ctx, 'client' | 'scan'>) {
  const rows = c.scan.history;
  const blocks = [...new Set(rows.map((n) => n.block!))];
  const times = new Map<number, string>();
  for (let i = 0; i < blocks.length; i += 10) {
    await Promise.all(blocks.slice(i, i + 10).map(async (b) => {
      times.set(b, new Date(Number((await c.client.getBlock({ blockNumber: BigInt(b) })).timestamp) * 1000).toISOString());
    }));
  }
  return ['time_utc,note,asset,amount,transaction', ...rows.map((n) => [
    times.get(n.block!), n.index, symOf(n), formatUnits(n.amount, DECIMALS[symOf(n)]), n.tx].join(','))].join('\n') + '\n';
}

function CheckReceipt({ c }: { c: Pick<Ctx, 'd' | 'scan'> & { keys: Entry } }) {
  const [check, setCheck] = useState('');
  const [result, setResult] = useState<Say>(null);
  const verify = () => {
    try {
      const r = JSON.parse(check);
      const known = BigInt(r.asset) === 0n ? 'ETH' : r.asset.toLowerCase() === c.d.token.toLowerCase() ? 'USDG' : null;
      if (!known || !receiptMatches(r, c.d.chainId, c.d.pool, c.scan.tree.leaves)) return setResult({ kind: 'bad', text: 'This receipt does not match any note in this pool.' });
      const by = receiptSigner(r);
      setResult({ kind: 'good', text: <>Real. Note {r.index} in this pool holds {show(BigInt(r.amount), known)}{BigInt(r.owner) === c.keys.owner ? ', paid to you' : ''}. {by ? <>Signed by <strong>{by}</strong>. Ask the signer if these are their signer words.</> : 'It is not signed.'}</> });
    } catch (e) {
      setResult({ kind: 'bad', text: /signature/.test((e as Error).message) ? (e as Error).message : 'That is not a receipt.' });
    }
  };
  return (
    <div className="stack" style={{ marginTop: 44 }}>
      <h3>Check a receipt</h3>
      <label>Receipt<textarea spellCheck={false} value={check} onChange={(e) => setCheck(e.target.value)} /></label>
      <div className="row"><button className="btn small" disabled={!check} onClick={verify}>Check it</button></div>
      <Message say={result} />
    </div>
  );
}

function Activity({ c }: { c: Ctx }) {
  const s = useSpend(c);
  const { say, busy, run } = useAction();
  const all = [...c.scan.history].reverse();
  const merge = (sym: Symbol_) => run(async (step) => {
    const two = c.scan.ready.filter((n) => symOf(n) === sym).sort((a, b) => (a.amount > b.amount ? -1 : 1)).slice(0, 2);
    await s.spend(sym, {}, step, two);
    return { kind: 'good', text: 'Merged into one note.' };
  });
  const mergeable = (['USDG', 'ETH'] as const).filter((x) => c.scan.ready.filter((n) => symOf(n) === x).length > 1);
  return (
    <section className="pane">
      <h2>Your notes</h2>
      <p>Your balance is made of notes: deposits, payments to you, and change from your own payments. One payment can use two. A receipt proves a single note to someone, such as an accountant, without giving them the power to spend it.</p>
      <div className="stack">
        {all.length === 0 ? <div className="say">No notes yet. Deposit something, or share your payment code.</div> : (
          <ul className="list">{all.map((n) => (
            <li key={n.index}><span>{show(n.amount, symOf(n))}{n.spent && <span className="hint"> spent</span>}</span>
              <Copy text={JSON.stringify(signReceipt(makeReceipt(c.d.chainId, c.d.pool, n.index, n), c.keys))}>Copy receipt</Copy></li>
          ))}</ul>
        )}
        <div className="row">
          {all.length > 0 && <button className="btn quiet small" disabled={busy} onClick={() => run(async (step) => { step('Reading dates'); save('hollowoak-statement.csv', await statement(c)); return { kind: 'good', text: 'Statement saved. The file is not encrypted, so store it with care.' }; })}>Save statement</button>}
          {mergeable.map((x) => <button key={x} className="btn quiet small" disabled={busy} onClick={() => merge(x)}>Merge two {x} notes, fee {show(s.feeOf(x), x)}</button>)}
        </div>
        <Message say={say} />
      </div>
      <CheckReceipt c={c} />
    </section>
  );
}

function Safety({ c }: { c: Ctx }) {
  const [root, setRoot] = useState<boolean | null>(null);
  const [relayer, setRelayer] = useState<RelayerInfo | null | undefined>(undefined);
  const [url, setUrl] = useState(ownRelayer());
  const [password, setPassword] = useState('');
  const [words, setWords] = useState('');
  const [shown, setShown] = useState(false);
  const a = useAction();
  const b = useAction();
  const e2 = useAction();
  const [rpc, setRpc] = useState(ownRpc());
  const look = useCallback(() => {
    c.scan.verified().then(setRoot, () => setRoot(false));
    relayerInfo(c.d).then(setRelayer, () => setRelayer(null));
  }, [c.scan, c.d]);
  useEffect(look, [look]);
  const deposits = c.scan.movements.filter((m) => m.amount > 0n);
  const own = new Set(c.scan.history.map((n) => n.tx));
  const loners = deposits.filter((m) => own.has(m.tx) && deposits.filter((x) => x.asset === m.asset && x.amount === m.amount).length === 1).length;
  const days = Math.floor((c.d.until * 1000 - Date.now()) / 86_400_000);
  const many = c.scan.notes.length;
  const checks: [boolean | null, string][] = [
    [root, root === false ? 'The chain does not confirm what this app read. Do not pay or withdraw until it does.' : 'The chain confirms the notes this app read.'],
    [deposits.length >= 10, `${deposits.length} deposit${deposits.length === 1 ? '' : 's'} in this pool. ${deposits.length >= 10 ? 'More is always better.' : 'Below ten, withdrawals are easy to trace.'}`],
    [loners === 0, loners === 0 ? 'None of your deposits has an amount that nobody else used.' : `${loners} of your deposits ${loners === 1 ? 'has an amount' : 'have amounts'} nobody else used. Do not withdraw the same amount.`],
    [relayer === undefined ? null : !!relayer, relayer ? `The relayer ${relayer.url} answers.` : 'No relayer answers. Sending from your own wallet would show it.'],
    [many < 6, many < 6 ? 'Your balance is in few notes, so payments stay simple.' : `Your balance is split into ${many} notes. Merge some under Notes.`],
    [days > 30, days > 0 ? `Deposits stay open for ${days} more days.` : 'Deposits are closed. Plan to take your funds out.'],
  ];
  return (
    <section className="pane">
      <h2>Check-up</h2>
      <p>What could give you away right now, read from the chain and this device.</p>
      <ul className="list">{checks.map(([good, t], i) => <li key={i}><span>{t}</span><strong className={good === null ? '' : good ? 'fine' : 'care'}>{good === null ? 'Checking' : good ? 'Fine' : 'Careful'}</strong></li>)}</ul>

      <div className="stack" style={{ marginTop: 44 }}>
        <h3>Your signer words</h3>
        <p className="finger">{signerWords(c.keys)}</p>
        <p className="hint">Receipts you make carry an ML-DSA-65 signature. Whoever checks one sees these words. Tell them once, in person or on a call.</p>

        <h3 style={{ marginTop: 22 }}>Viewing key</h3>
        <p className="hint">For an accountant or a second screen. It shows every payment that ever came to you, forever, and cannot be taken back. It cannot spend.</p>
        {shown ? <><textarea readOnly aria-label="Viewing key" value={encodeViewKey(c.keys)} /><div className="row"><Copy text={encodeViewKey(c.keys)}>Copy viewing key</Copy></div></>
          : <div className="row"><button className="btn quiet small" onClick={() => setShown(true)}>Show viewing key</button></div>}

        <h3 style={{ marginTop: 22 }}>Your 24 words</h3>
        {words ? <><ol className="words">{words.split(' ').map((w, i) => <li key={i}>{w}</li>)}</ol><div className="row"><button className="btn quiet small" onClick={() => setWords('')}>Hide</button></div></> : (
          <form onSubmit={(e) => { e.preventDefault(); a.run(async (step) => { step('Unlocking'); setWords(await openVault(password)); setPassword(''); return null; }); }}>
            <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <div className="row"><button className="btn quiet small" disabled={a.busy || !password}>Show my words</button></div>
          </form>
        )}
        <Message say={a.say} />

        <h3 style={{ marginTop: 22 }}>Your own relayer</h3>
        <form onSubmit={(e) => { e.preventDefault(); b.run(async () => { setOwnRelayer(url.trim()); look(); return { kind: 'good', text: url.trim() ? 'Saved. It is tried first.' : 'Removed.' }; }); }}>
          <label>Address<input className="mono" spellCheck={false} placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /><small>A relayer sees your IP address and the time. Running your own keeps that to yourself.</small></label>
          <div className="row"><button className="btn quiet small">Save</button></div>
        </form>
        <Message say={b.say} />

        <h3 style={{ marginTop: 22 }}>Your own RPC</h3>
        <form onSubmit={(e) => { e.preventDefault(); e2.run(async () => { await setOwnRpc(rpc.trim(), c.d.chainId); return { kind: 'good', text: 'Saved. Reload this page to use it.' }; }); }}>
          <label>Address<input className="mono" spellCheck={false} placeholder="https://" value={rpc} onChange={(e) => setRpc(e.target.value)} /><small>The app reads the pool through it. The provider sees your IP address. Leave it empty for the public one.</small></label>
          <div className="row"><button className="btn quiet small" disabled={e2.busy}>Save</button></div>
        </form>
        <Message say={e2.say} />
      </div>
    </section>
  );
}

function Waiting({ c }: { c: Ctx }) {
  const [states, setStates] = useState<Record<string, JobState | null>>({});
  const { say, busy, run } = useAction();
  const list = c.book.list;
  useEffect(() => {
    const ask = () => list.forEach((j) => c.book.status(j, c.d).then((x) => setStates((o) => ({ ...o, [j.ticket]: x }))));
    ask();
    const t = setInterval(ask, 20_000);
    return () => clearInterval(t);
  }, [list]);
  if (!list.length && !say) return null;
  const word = (j: Job) => {
    const x = states[j.ticket];
    if (x === undefined) return 'Checking';
    if (x === null) return 'The relayer does not answer';
    return x.state === 'waiting' ? `leaves around ${when(j.at)}` : x.state === 'failed' ? `Did not leave. ${x.error ?? ''}` : 'Sent, waiting for the chain';
  };
  return (
    <div className="stack block">
      <h3>Leaving later</h3>
      <ul className="list">{list.map((j) => (
        <li key={j.ticket}><span>{show(BigInt(j.amount), symOf(j as never))} to <span className="mono">{j.to.slice(0, 10)}…{j.to.slice(-4)}</span><br /><span className="hint">{word(j)}</span></span>
          <button className="btn quiet small" disabled={busy} onClick={() => run(async (step) => {
            if (states[j.ticket] === null) {
              await c.book.remove(j.ticket, c.scan);
              await c.refresh();
              return { kind: 'good', text: 'The notes are free. Use them soon: until you do, that relayer could still send the old payment.' };
            }
            step('Asking the relayer');
            const state = await c.book.cancel(j, c.d, c.scan);
            await c.refresh();
            if (state === 'sent') throw new Error('Too late, it has already left.');
            return { kind: 'good', text: 'Cancelled. The notes are free again.' };
          })}>{states[j.ticket] === null ? 'Free the notes' : states[j.ticket]?.state === 'failed' ? 'Clear' : 'Cancel'}</button></li>
      ))}</ul>
      <Message say={say} />
    </div>
  );
}

function Overview({ c }: { c: Ctx }) {
  const last = [...c.scan.history].reverse().slice(0, 5);
  const moves = c.scan.movements;
  const inside = (s: Symbol_) => moves.filter((m) => BigInt(m.asset) === BigInt(c.assetOf(s))).reduce((t, m) => t + m.amount - m.fee, 0n);
  const count = (f: (m: (typeof moves)[number]) => boolean) => moves.filter(f).length;
  return (
    <section className="pane">
      <h2>{last.length ? 'Your balance at a glance' : 'Three steps to a private balance'}</h2>
      {!last.length && (
        <ol className="steps">
          <li><div><strong>Put funds in, or get paid</strong><p>A deposit is public. A payment to your code is not.</p></div><span className="row"><button className="btn small" onClick={() => c.go('Deposit')}>Deposit</button><button className="btn quiet small" onClick={() => c.go('Receive')}>Get paid</button></span></li>
          <li><div><strong>Let others join</strong><p>You hide among the other deposits. Hours are better than minutes.</p></div></li>
          <li><div><strong>Pay or withdraw</strong><p>The relayer sends it, so your wallet does not appear.</p></div></li>
        </ol>
      )}
      {c.swaps.open.some((s) => !c.swaps.moving(s.i)) && <div className="say warn">A swap is not finished, and its money may be outside the pool. <button className="link" onClick={() => c.go('Swap')}>Look at it</button></div>}
      <Waiting c={c} />
      {last.length > 0 && (
        <div className="stack block">
          <h3>Latest notes</h3>
          <ul className="list">{last.map((n) => <li key={n.index}><span>{show(n.amount, symOf(n))}{n.spent && <span className="hint"> spent</span>}</span>
            {c.d.explorer && n.tx ? <a href={`${c.d.explorer}/tx/${n.tx}`} target="_blank" rel="noreferrer noopener">note {n.index}</a> : <span className="hint">note {n.index}</span>}</li>)}</ul>
          <div className="row"><button className="btn small" onClick={() => c.go('Pay')}>Pay</button><button className="btn quiet small" onClick={() => c.go('Withdraw')}>Withdraw</button><button className="link" onClick={() => c.go('Notes')}>All notes</button></div>
        </div>
      )}
      <div className="stack block">
        <h3>The pool</h3>
        <Summary rows={[
          ['Held for everyone', `${show(inside('USDG'), 'USDG')}, ${show(inside('ETH'), 'ETH')}`],
          ['Deposits', String(count((m) => m.amount > 0n))],
          ['Withdrawals', String(count((m) => m.amount < 0n))],
          ['Private payments and merges', String(count((m) => m.amount === 0n))],
        ]} />
        <p className="hint">Counted on this device from the chain. Nobody can pause this pool or change it.{c.d.explorer && <> <a href={`${c.d.explorer}/address/${c.d.pool}`} target="_blank" rel="noreferrer noopener">See the contract</a></>}</p>
      </div>
    </section>
  );
}

const TABS = { Overview, Deposit, Pay, Swap: SwapPane, Withdraw, Receive, Notes: Activity, Tools, Safety };
type Tab = 'Overview' | 'Deposit' | 'Pay' | 'Swap' | 'Withdraw' | 'Receive' | 'Notes' | 'Tools' | 'Safety';

function useScan(d: Deployment, keys: Entry, book?: JobBook, loadMore?: () => Promise<unknown>) {
  const client = useRef(clientOf(d)).current;
  const scan = useRef<Scanner>(null as never);
  scan.current ??= new Scanner(client, d.pool, BigInt(d.block), keys, browserStore);
  const [, tick] = useState(0);
  const [state, setState] = useState<'reading' | 'ready' | 'offline'>('reading');
  const [news, setNews] = useState('');
  const refresh = useCallback(async () => {
    const s = scan.current;
    const had = s.history.length;
    try {
      await s.sync();
      if (book) {
        if (first.current) { await book.load(s); await loadMore?.(); }
        for (const j of book.list) if (book.isOver(j, s)) await book.remove(j.ticket, s);
      }
      const fresh = s.history.slice(had).filter((n) => !madeHere.has(s.tree.leaves[n.index]));
      if (first.current) first.current = false;
      else if (fresh.length) setNews(`You received ${fresh.map((n) => show(n.amount, symOf(n))).join(' and ')}.`);
      setState('ready');
    } catch {
      setState('offline');
    }
    tick((n) => n + 1);
  }, []);
  const first = useRef(true);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 6000);
    return () => clearInterval(t);
  }, [refresh]);
  return { client, scan: scan.current, state, news, setNews, refresh };
}

/** Notes this page made, so change and deposits are not announced as income. */
const madeHere = new Set<bigint>();

function Desk({ d, keys, lock, request }: { d: Deployment; keys: Keys; lock: () => void; request: PayRequest | null }) {
  const book = useRef<JobBook>(null as never);
  book.current ??= new JobBook(browserStore, d.pool, keys);
  const gifts = useRef<GiftBook>(null as never);
  gifts.current ??= new GiftBook(browserStore, d.pool, keys);
  const swaps = useRef<Swapper>(null as never);
  const proofs = useRef<ProofBook>(null as never);
  proofs.current ??= new ProofBook(browserStore, d.pool, keys);
  const { client, scan, state, news, setNews, refresh } = useScan(d, keys, book.current, () => Promise.all([gifts.current.load(), swaps.current.load(), proofs.current.load()]));
  swaps.current ??= new Swapper({
    client, chain: chainOf(d), transport: http(d.rpc), pool: d.pool, token: d.token, keys, scan, store: browserStore, artifacts,
    leave: async (a, amount, to, before) => {
      await scan.sync();
      if (!(await scan.verified())) throw new Error('The chain does not confirm what this app read. Wait a moment and try again.');
      const asset = a === 'ETH' ? ETH : (d.token.toLowerCase() as Hex);
      const relayer = await relayerInfo(d);
      const fee = a === 'ETH' ? relayer.ethFee : relayer.tokenFee;
      if (fee > (a === 'ETH' ? 500_000_000_000_000n : 1_000_000n)) throw new Error(`The relayer asks for ${show(fee, a)}. That is too much. Try again later.`);
      if (amount + fee > scan.readyBalance(asset)) throw new Error(`You need ${show(amount + fee, a)} with the fee. ${show(scan.readyBalance(asset), a)} is ready to use.`);
      const inputs = chooseNotes(scan.ready.filter((n) => BigInt(n.asset) === BigInt(asset)), amount + fee);
      if (!inputs) throw new Error(`This needs more than two of your ${a} notes. Merge notes under Notes, then press Continue.`);
      const tx = await buildTransaction({ chainId: d.chainId, pool: d.pool, keys, tree: scan.tree, asset, inputs, withdraw: amount, recipient: to, fee, relayer: relayer.address }, artifacts);
      tx.proof.commitments.forEach((x) => madeHere.add(x));
      await before(tx.proof.nullifiers.map(String));
      await sendRelayed(relayer, tx);
      await scan.sync();
    },
  });
  useEffect(() => {
    const stay = (e: BeforeUnloadEvent) => { if (swaps.current.open.some((s) => swaps.current.moving(s.i))) e.preventDefault(); };
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, []);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [tab, setTab] = useState<Tab>(request ? 'Pay' : 'Overview');
  const c = useRef({ d, client, keys, scan, refresh, request, assetOf: (s: Symbol_) => (s === 'ETH' ? ETH : (d.token.toLowerCase() as Hex)), setWallet, book: book.current, gifts: gifts.current, swaps: swaps.current, proofs: proofs.current, go: setTab }).current;
  const Pane = TABS[tab];
  const count = scan.movements.filter((m) => m.amount > 0n).length;
  return (
    <main className="wrap desk">
      <aside className="side">
        {(['USDG', 'ETH'] as const).map((s) => (
          <div className="bal" key={s}><span>Private {s}</span><strong>{state === 'reading' ? 'Reading' : show(scan.balance(c.assetOf(s)), s).replace(` ${s}`, '')}</strong>{scan.readyBalance(c.assetOf(s)) !== scan.balance(c.assetOf(s)) && <small>{show(scan.readyBalance(c.assetOf(s)), s)} ready</small>}</div>
        ))}
        {news && <div className="say good full" role="status" style={{ marginTop: 18 }}>{news} <button className="link" onClick={() => setNews('')}>OK</button></div>}
        <p>{state === 'offline' ? 'No connection to the chain. The balance may be old.' : `${count} deposit${count === 1 ? '' : 's'} so far. More deposits give everyone more cover.`}</p>
        <p>Deposits close {closing(d)}. Withdrawals never close.</p>
        <p className="full"><button className="link" onClick={lock}>Lock</button></p>
      </aside>
      <div>
        <div className="tabs" role="tablist">{(Object.keys(TABS) as Tab[]).map((t) => <button key={t} role="tab" aria-selected={t === tab} onClick={() => setTab(t)}>{t}</button>)}</div>
        <Pane key={tab} c={{ ...c, wallet }} />
      </div>
    </main>
  );
}

const closing = (d: Deployment) => new Date(d.until * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

function Watch({ d, keys, lock }: { d: Deployment; keys: ViewKeys; lock: () => void }) {
  const { client, scan, state } = useScan(d, keys);
  const { say, busy, run } = useAction();
  const all = [...scan.history].reverse();
  const total = (s: Symbol_) => show(all.filter((n) => symOf(n) === s).reduce((t, n) => t + n.amount, 0n), s);
  return (
    <main className="gate">
      <h2>What came in</h2>
      <p>{codeWords(keys)}. This list includes change that came back from their own payments, so the total is not a balance.</p>
      <div className="stack">
        <Summary rows={state === 'reading' ? [['Reading the pool', '']] : [['USDG notes', total('USDG')], ['ETH notes', total('ETH')]]} />
        {state === 'offline' && <div className="say bad">No connection to the chain.</div>}
        <ul className="list">{all.map((n) => <li key={n.index}><span>{show(n.amount, symOf(n))}</span><span className="hint">note {n.index}</span></li>)}</ul>
        <div className="row"><button className="btn" disabled={busy || !all.length} onClick={() => run(async (step) => { step('Reading dates'); save('hollowoak-statement.csv', await statement({ client, scan })); return { kind: 'good', text: 'Statement saved.' }; })}>Save statement</button><button className="link" onClick={lock}>Close</button></div>
        <Message say={say} />
        <CheckReceipt c={{ d, scan, keys }} />
      </div>
    </main>
  );
}

/** Read once, then taken out of the address bar and the history entry. */
const asked = ((): { request: PayRequest | null; gift?: Gift | null; error: string } => {
  if (!location.hash) return { request: null, error: '' };
  try {
    return { request: decodeRequest(location.hash), gift: decodeGift(location.hash), error: '' };
  } catch {
    return { request: null, error: 'This link is damaged. Ask for it again.' };
  } finally {
    history.replaceState(null, '', location.pathname + location.search);
  }
})();

// A link opened in a tab that already shows the app only changes the hash.
window.addEventListener('hashchange', () => { if (location.hash.length > 1) location.reload(); });

const NAMES: Record<string, string> = { local: 'Local test chain', testnet: 'Testnet', mainnet: 'Robinhood Chain' };

function App() {
  const [d, setD] = useState<Deployment | null>(null);
  const [error, setError] = useState('');
  const [keys, setKeys] = useState<Entry | null>(null);
  useEffect(() => { loadDeployment().then(setD, (e) => setError(e.message)); }, []);
  const [gift, setGift] = useState(asked.gift ?? null);
  const [open, setOpen] = useState(false);
  const lock = () => setKeys(null);
  const spender = keys && canSpend(keys) ? keys : null;
  return (
    <div className="app">
      <header className="wrap bar"><Logo /><nav><a className="hide-m" href="/docs.html">Docs</a><span className="chip">{d ? NAMES[d.network] : error ? 'Offline' : 'Connecting'}</span></nav></header>
      <div style={{ flex: 1 }}>
        {d?.network === 'mainnet' && <div className="wrap"><div className="say warn" style={{ marginTop: 18 }}>Real funds, unaudited code. Only put in what you can afford to lose.</div></div>}
        {!keys && (asked.request || asked.error) && <div className="gate" style={{ marginBottom: -40 }}><div className={`say ${asked.error ? 'bad' : ''}`}>{asked.error || `Someone asks you to pay${asked.request!.amount ? ` ${asked.request!.amount} ${asked.request!.asset ?? ''}` : ''}. Open your balance to continue.`}</div></div>}
        {error ? <main className="gate"><h2>Nothing to open yet</h2><p>{error}</p></main>
          : d && gift && (spender || !open) ? <Take key={spender ? 'in' : 'out'} d={d} gift={gift} keys={spender} wantKeys={() => setOpen(true)} close={() => { setGift(null); setOpen(true); }} />
          : !keys || !d ? <Gate enter={setKeys} />
          : canSpend(keys) ? <Desk d={d} keys={keys} lock={lock} request={asked.request} /> : <Watch d={d} keys={keys} lock={lock} />}
      </div>
      <Footer />
    </div>
  );
}

mount(<App />);
