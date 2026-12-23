import { useEffect, useState } from 'react';
import { formatUnits, isAddress } from 'viem';
import { checkFunds, decodeFunds, fundsAsset, type FundsVerdict } from '../../sdk/funds.ts';
import { quantumCheck, type QuantumReport } from '../../sdk/quantum.ts';
import { clientOf, explain, loadDeployment } from './net.ts';
import { SealForm } from './seal.tsx';
import { Footer, Logo, mount } from './shared.tsx';

function useJob() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (job: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await job(); } catch (e) { setError(explain(e)); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

const VERDICT: Record<FundsVerdict, [string, string]> = {
  holds: ['good', 'True right now. The contracts on Robinhood Chain just confirmed it.'],
  moved: ['warn', 'This was true, but the money has moved since. Ask for a new proof.'],
  false: ['bad', 'False. The verifier refuses this proof.'],
};

function CheckFunds({ asked }: { asked: string }) {
  const [text, setText] = useState(asked);
  const [r, setR] = useState<{ verdict: FundsVerdict; amount: string; note: string } | null>(null);
  const { busy, error, run } = useJob();
  const go = (link: string) => run(async () => {
    setR(null);
    const p = decodeFunds(link);
    if (!p) throw new Error('This is not a proof of funds. The link has #funds= in it.');
    const d = await loadDeployment();
    const verdict = await checkFunds(clientOf(d), d, p);
    const a = fundsAsset(p);
    setR({ verdict, amount: `${formatUnits(p.min, a === 'ETH' ? 18 : 6)} ${a}`, note: p.note });
  });
  useEffect(() => { if (asked) go(asked); }, []);
  return (
    <section id="funds">
      <h2>Do they really hold it?</h2>
      <p>Someone sent you a proof of funds. Your browser asks the pool's own verifier contract, so you do not have to trust us or them.</p>
      <form onSubmit={(e) => { e.preventDefault(); go(text); }}>
        <label>Link to the proof<textarea spellCheck={false} placeholder="https://hollowoak.xyz/tools.html#funds=…" value={text} onChange={(e) => setText(e.target.value)} /></label>
        <div className="row"><button className="btn" disabled={busy || !text.trim()}>{busy ? 'Asking the contracts' : 'Check it'}</button></div>
      </form>
      <div aria-live="polite" className="stack">
        {error && <div className="say bad">{error}</div>}
        {r && <>
          <div className={`say ${VERDICT[r.verdict][0]}`}>{VERDICT[r.verdict][1]}</div>
          {r.verdict !== 'false' && <dl className="sum wide"><dt>Held at least</dt><dd>{r.amount}</dd><dt>Made for</dt><dd>{r.note}</dd></dl>}
          {r.verdict === 'holds' && <p className="hint">Check that the text is meant for you. If it is not, someone may be showing you another person's proof. It says nothing about debts or borrowed money, and it can stop being true a minute from now.</p>}
        </>}
      </div>
      <p className="hint">To make one, open the app and go to Tools.</p>
    </section>
  );
}

const SAYS: Record<QuantumReport['state'], [string, string, string]> = {
  shown: ['warn', 'Its public key is out.', 'This address has signed a transaction, so its key is on a public chain for good. A strong quantum computer could work out the private key from it. None exists today. When that changes, money has to move to a fresh address or to something that does not rest on elliptic curves.'],
  unseen: ['good', 'These chains have not seen its public key.', 'An address is only a hash of the key, and a hash holds up well against quantum computers. The first transaction it sends shows the key. A signed message or a token permit can have shown it already, and this check cannot see those.'],
  contract: ['', 'This is a contract.', 'It has no key of its own. What counts is who controls it.'],
  unknown: ['', 'Not every chain answered.', 'Nothing found so far, but that is no all-clear. Try again in a minute.'],
};

function Quantum() {
  const [who, setWho] = useState('');
  const [r, setR] = useState<QuantumReport | null>(null);
  const { busy, error, run } = useJob();
  return (
    <section id="quantum">
      <h2>Has your wallet shown its key?</h2>
      <p>Wallets hide behind a hash until they send something. After that, the public key is there for anyone who one day has the machine to break it.</p>
      <form onSubmit={(e) => { e.preventDefault(); run(async () => {
        setR(null);
        if (!isAddress(who)) throw new Error('Enter a full address that starts with 0x.');
        setR(await quantumCheck(who));
      }); }}>
        <label>Address<input className="mono" spellCheck={false} placeholder="0x…" value={who} onChange={(e) => setWho(e.target.value.trim())} /><small>Your browser asks a public node on each of six chains. They see the address and your IP address.</small></label>
        <div className="row"><button className="btn" disabled={busy || !who}>{busy ? 'Asking six chains' : 'Look'}</button></div>
      </form>
      <div aria-live="polite" className="stack">
        {error && <div className="say bad">{error}</div>}
        {r && <>
          <div className={`say ${SAYS[r.state][0]}`}><strong>{SAYS[r.state][1]}</strong> {SAYS[r.state][2]}</div>
          <ul className="list">{r.chains.map((c) => (
            <li key={c.chain}><span>{c.chain}<br /><span className="hint">{c.state === 'unknown' ? 'No answer' : `Holds ${Number(c.holds).toLocaleString('en-US', { maximumFractionDigits: 4 })} ${c.coin}`}</span></span>
              <strong className={c.state === 'shown' ? 'care' : c.state === 'unseen' ? 'fine' : ''}>{{ shown: c.sent ? `Key shown, ${c.sent.toLocaleString('en-US')} sent` : 'Key shown', unseen: 'Not seen', contract: 'Contract', unknown: 'Unknown' }[c.state]}</strong></li>
          ))}</ul>
        </>}
      </div>
    </section>
  );
}

const asked = location.hash.startsWith('#funds=') ? location.href : '';
// The browser would otherwise keep the proof in the address bar while you use the rest of the page.
if (asked) history.replaceState(null, '', location.pathname);
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#funds=')) location.reload(); });

mount(
  <div className="app">
    <header className="wrap bar"><Logo /><nav><a className="hide-m" href="/live.html">Live</a><a className="hide-m" href="/docs.html">Docs</a><a className="btn small" href="/app.html">Open app</a></nav></header>
    <main className="wrap live" style={{ flex: 1 }}>
      <h1>Tools from the oak. <em>No account needed.</em></h1>
      <CheckFunds asked={asked} />
      <Quantum />
      <section id="seal">
        <h2>Leave a sealed letter</h2>
        <p>Write to anyone who has a payment code. ML-KEM-768 and X25519 seal it on your device, so a copy saved today should stay closed even if quantum computers arrive. We never see it, and it touches no chain.</p>
        <SealForm />
        <p className="hint">They open it in the app under Tools. To sign it, seal it from your own balance in the app.</p>
      </section>
      <section id="agents">
        <h2>Teach your AI agent</h2>
        <p>One file tells an agent what Hollowoak can do, what each step makes public, and when it must ask you first. The agent server has 18 tools and cannot spend until you set a daily limit.</p>
        <div className="row"><a className="btn quiet" href="/skill.md">Read the skill file</a><a href="https://github.com/zkhollowoak/hollowoak/blob/main/docs/SDK.md#ai-agents">How to connect it</a></div>
      </section>
    </main>
    <Footer />
  </div>,
);
