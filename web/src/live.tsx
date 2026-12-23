import { useEffect, useRef, useState } from 'react';
import { formatEther, formatUnits, parseAbi, parseEther, type PublicClient } from 'viem';
import { poolAbi } from '../../sdk/abi.ts';
import { ETH, keysFromPhrase, newPhrase, type Hex } from '../../sdk/crypto.ts';
import { LogReader } from '../../sdk/scan.ts';
import { buildTransaction, extDataHash } from '../../sdk/transact.ts';
import { Tree } from '../../sdk/tree.ts';
import { clientOf, explain, loadDeployment, relayerInfo, type Deployment, type RelayerInfo } from './net.ts';
import { Footer, Logo, mount } from './shared.tsx';

const NAMES: Record<string, string> = { local: 'Local test chain', testnet: 'Testnet', mainnet: 'Robinhood Chain' };
const usdg = (v: bigint) => Number(formatUnits(v, 6)).toLocaleString('en-US', { maximumFractionDigits: 2 });
const eth = (v: bigint) => Number(formatEther(v)).toLocaleString('en-US', { maximumFractionDigits: 6 });
const money = (asset: Hex, v: bigint) => (BigInt(asset) === 0n ? `${eth(v)} ETH` : `${usdg(v)} USDG`);
const day = (s: number) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** Merging your own notes looks the same from outside, and that is the point. */
const PRIVATE = 'Private payment or merge';

interface Event { tx: Hex; block: bigint; what: string; detail: string; time?: number }
interface Pool { block: bigint; eth: bigint; usdg: bigint; notes: bigint; until: number; ethCap: bigint; usdgCap: bigint }

async function readPool(c: PublicClient, d: Deployment): Promise<Pool> {
  const at = { address: d.pool, abi: poolAbi } as const;
  const [block, e, u, notes, until, ethCap, usdgCap] = await Promise.all([
    c.getBlockNumber({ cacheTime: 0 }), c.readContract({ ...at, functionName: 'held', args: [ETH] }), c.readContract({ ...at, functionName: 'held', args: [d.token] }),
    c.readContract({ ...at, functionName: 'nextIndex' }), c.readContract({ ...at, functionName: 'depositsUntil' }),
    c.readContract({ ...at, functionName: 'ethCap' }), c.readContract({ ...at, functionName: 'tokenCap' }),
  ]);
  return { block, eth: e, usdg: u, notes, until: Number(until), ethCap, usdgCap };
}

/** Every transaction of the pool, newest last. Keeps what it has read, so a refresh only asks for new blocks. */
class Feed {
  readonly list: Event[] = [];
  private next: bigint;
  private readonly reader: LogReader;
  constructor(private c: PublicClient, d: Deployment) {
    this.next = BigInt(d.block);
    this.reader = new LogReader(c, d.pool);
  }
  async sync(head: bigint) {
    for await (const { logs, to } of this.reader.read(this.next, head)) {
      const byTx = new Map<Hex, Event>();
      for (const l of logs) {
        const e = byTx.get(l.transactionHash) ?? { tx: l.transactionHash, block: l.blockNumber, what: PRIVATE, detail: 'Who and how much stays hidden' };
        if (l.eventName === 'Moved' && l.args.amount !== 0n) {
          const { asset, amount } = l.args;
          e.what = amount > 0n ? 'Deposit' : 'Withdrawal';
          e.detail = money(asset, amount > 0n ? amount : -amount);
        }
        byTx.set(l.transactionHash, e);
      }
      this.list.push(...byTx.values());
      this.next = to + 1n;
    }
    await Promise.all(this.list.slice(-10).filter((e) => !e.time).map(async (e) => { e.time = Number((await this.c.getBlock({ blockNumber: e.block })).timestamp); }));
  }
}

function Live({ d }: { d: Deployment }) {
  const client = useRef(clientOf(d)).current;
  const feed = useRef<Feed>(null as never);
  feed.current ??= new Feed(client, d);
  const [pool, setPool] = useState<Pool | null>(null);
  const [events, setEvents] = useState<Event[] | null>(null);
  const [relayer, setRelayer] = useState<(RelayerInfo & { gas: bigint }) | null | undefined>(undefined);
  const [error, setError] = useState('');
  useEffect(() => {
    let running = false;
    const look = async () => {
      if (running) return;
      running = true;
      relayerInfo(d).then(async (r) => setRelayer({ ...r, gas: await client.getBalance({ address: r.address }) })).catch(() => setRelayer(null));
      try {
        const p = await readPool(client, d);
        setPool(p);
        await feed.current.sync(p.block);
        setEvents([...feed.current.list]);
        setError('');
      } catch (e) {
        setError(explain(e));
      } finally {
        running = false;
      }
    };
    look();
    const t = setInterval(look, 60_000);
    return () => clearInterval(t);
  }, []);
  const link = (path: string, text: string) => (d.explorer ? <a href={`${d.explorer}/${path}`} target="_blank" rel="noreferrer noopener">{text}</a> : text);
  const count = (what: string) => events?.filter((e) => e.what === what).length ?? 0;
  const closed = pool && pool.until * 1000 < Date.now();
  return (
    <>
      {error && <div className="say bad" role="alert">{error}</div>}
      <section aria-label="The pool">
        <h2>Inside the oak</h2>
        <dl className="sum wide">
          <dt>Holds</dt><dd>{pool ? `${usdg(pool.usdg)} USDG and ${eth(pool.eth)} ETH` : 'Reading'}</dd>
          <dt>Room left</dt><dd>{pool ? closed ? 'Deposits are closed' : `${usdg(pool.usdgCap - pool.usdg)} USDG and ${eth(pool.ethCap - pool.eth)} ETH` : 'Reading'}</dd>
          <dt>Sealed notes</dt><dd>{pool ? pool.notes.toLocaleString('en-US') : 'Reading'}</dd>
          <dt>Transactions</dt><dd>{events ? `${count('Deposit')} in, ${count('Withdrawal')} out, ${count(PRIVATE)} private` : 'Reading'}</dd>
          <dt>Deposits close</dt><dd>{pool ? day(pool.until) : 'Reading'}</dd>
          <dt>Contract</dt><dd className="mono">{link(`address/${d.pool}`, `${d.pool.slice(0, 8)}…${d.pool.slice(-6)}`)}</dd>
        </dl>
        <p className="hint">{pool ? `Read at block ${pool.block.toLocaleString('en-US')} by this page, not by a server of ours. ` : ''}The caps are small on purpose. Withdrawals never close.</p>
      </section>
      <section aria-label="The relayer">
        <h2>The relayer</h2>
        <dl className="sum wide">
          <dt>State</dt><dd className={relayer ? 'fine' : relayer === null ? 'care' : ''}>{relayer === undefined ? 'Asking' : relayer ? 'Answers' : 'Does not answer'}</dd>
          {relayer && <><dt>Fee</dt><dd>{usdg(relayer.tokenFee)} USDG or {eth(relayer.ethFee)} ETH</dd>
            <dt>Gas in its wallet</dt><dd>{eth(relayer.gas)} ETH{relayer.gas < parseEther('0.0003') && <span className="care"> (low)</span>}</dd></>}
        </dl>
        <p className="hint">If it stops, funds still leave from your own wallet or the command line.</p>
      </section>
      <section aria-label="Latest transactions">
        <h2>What the chain saw</h2>
        <p>This is everything an outsider gets to know.</p>
        {!events ? <div className="say">Reading the chain</div> : events.length === 0 ? <div className="say">Nobody has used this pool yet. The first deposit will show up here.</div> : (
          <ul className="list">{events.slice(-10).reverse().map((e) => (
            <li key={e.tx}><span>{e.what}<br /><span className="hint">{e.time ? new Date(e.time * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : `Block ${e.block}`}</span></span>
              <span className="end">{e.detail}<br /><span className="hint">{link(`tx/${e.tx}`, `${e.tx.slice(0, 10)}…`)}</span></span></li>
          ))}</ul>
        )}
      </section>
      <Prove d={d} client={client} />
      <section aria-label="Not done yet">
        <h2>Not done yet</h2>
        <ul>
          <li>No outside audit. The tests, the contract and the circuit are <a href="https://github.com/zkhollowoak/hollowoak">open to read</a>.</li>
          <li>The proving key has one contributor so far, the project itself. You trust that its secret was thrown away.</li>
          <li>Proofs are not safe against a quantum computer. Notes are. The pool closes to deposits before that should matter.</li>
          <li>Few deposits means little cover. Look at the count above before you rely on it.</li>
        </ul>
      </section>
    </>
  );
}

const verifierAbi = parseAbi(['function verifyProof(uint256[2] a, uint256[2][2] b, uint256[2] c, uint256[8] signals) view returns (bool)']);

/** Makes a real proof with throwaway keys and lets the deployed verifier judge it. Sends no transaction. */
function Prove({ d, client }: { d: Deployment; client: PublicClient }) {
  const [step, setStep] = useState('');
  const [out, setOut] = useState<{ ms: number; good: boolean; forged: boolean; verifier: Hex } | null>(null);
  const [error, setError] = useState('');
  const go = async () => {
    setOut(null); setError('');
    try {
      setStep('Fetching the prover, 15 MB');
      const files = { wasm: '/circuit/transact.wasm', zkey: '/circuit/transact.zkey' };
      await Promise.all(Object.values(files).map(async (f) => { const r = await fetch(f); if (!r.ok) throw new Error('The prover did not load. Try again.'); await r.arrayBuffer(); }));
      setStep('Making the proof');
      const start = performance.now();
      const deposit = parseEther('0.01');
      const { proof, ext } = await buildTransaction({ chainId: d.chainId, pool: d.pool, keys: keysFromPhrase(newPhrase()), tree: new Tree(), asset: ETH, inputs: [], deposit }, files);
      const ms = Math.round(performance.now() - start);
      setStep('Asking the contract');
      const verifier = await client.readContract({ address: d.pool, abi: poolAbi, functionName: 'verifier' });
      const ask = (amount: bigint) => client.readContract({
        address: verifier, abi: verifierAbi, functionName: 'verifyProof',
        args: [proof.a, proof.b, proof.c, [proof.root, amount, 0n, extDataHash(d.chainId, d.pool, ext), ...proof.nullifiers, ...proof.commitments]],
      });
      const [good, forged] = await Promise.all([ask(deposit), ask(parseEther('1'))]);
      setOut({ ms, good, forged, verifier });
    } catch (e) {
      setError(explain(e));
    } finally {
      setStep('');
    }
  };
  return (
    <section aria-label="Make a proof">
      <h2>Make a proof yourself</h2>
      <p>Your browser makes a real proof for a pretend deposit of 0.01 ETH, with keys it throws away. Then the verifier contract is asked twice: once with the true amount, once claiming 1 ETH. No wallet, no transaction, no funds.</p>
      <div className="row"><button className="btn" disabled={!!step} onClick={go}>{step || (out ? 'Make another' : 'Make a proof')}</button></div>
      <div aria-live="polite">
        {out && <dl className="sum wide">
          <dt>Made on this device in</dt><dd>{(out.ms / 1000).toFixed(1)} seconds</dd>
          <dt>Claims 0.01 ETH</dt><dd className={out.good ? 'fine' : 'care'}>{out.good ? 'Accepted' : 'Refused'}</dd>
          <dt>Same proof, claims 1 ETH</dt><dd className={out.forged ? 'care' : 'fine'}>{out.forged ? 'Accepted' : 'Refused'}</dd>
          <dt>Judged by</dt><dd className="mono">{out.verifier.slice(0, 8)}…{out.verifier.slice(-6)}</dd>
        </dl>}
        {error && <div className="say bad">{error}</div>}
      </div>
    </section>
  );
}

function Page() {
  const [d, setD] = useState<Deployment | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { loadDeployment().then(setD, (e) => setError(e.message)); }, []);
  return (
    <div className="app">
      <header className="wrap bar"><Logo /><nav><a className="hide-m" href="/tools.html">Tools</a><a className="hide-m" href="/docs.html">Docs</a><span className="chip hide-m">{d ? NAMES[d.network] : 'Connecting'}</span><a className="btn small" href="/app.html">Open app</a></nav></header>
      <main className="wrap live" style={{ flex: 1 }}>
        <h1>The pool right now. <em>Read from the chain, not from us.</em></h1>
        {error && <div className="say bad">{error}</div>}
        {d && <Live d={d} />}
      </main>
      <Footer />
    </div>
  );
}

mount(<Page />);
