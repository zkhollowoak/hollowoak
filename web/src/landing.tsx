import { useMemo, useState } from 'react';
import { commitment, keysFromPhrase, newPhrase, openNote, randomField, sealNote, toHex } from '../../sdk/crypto.ts';
import { Footer, Logo, Token, mount } from './shared.tsx';

const you = keysFromPhrase(newPhrase());
const stranger = keysFromPhrase(newPhrase());

function SealDemo() {
  const [text, setText] = useState('250');
  const valid = /^\d{1,9}(\.\d{1,6})?$/.test(text);
  const r = useMemo(() => {
    if (!valid) return null;
    const [whole, part = ''] = text.split('.');
    const note = { asset: '0x5fc5360d0400a0fd4f2af552add042d716f1d168' as const, amount: BigInt(whole + part.padEnd(6, '0')), owner: you.owner, blinding: randomField() };
    const t = performance.now();
    const sealed = sealNote(note, you.viewPub);
    const ms = performance.now() - t;
    const c = commitment(note);
    return { hex: toHex(sealed), size: sealed.length, ms, mine: openNote(sealed, c, you), theirs: openNote(sealed, c, stranger) };
  }, [text, valid]);
  return (
    <div className="seal">
      <div className="stack">
        <h3>Wrap one yourself</h3>
        <label>
          Amount in USDG
          <input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value.trim())} aria-invalid={!valid} />
          <small>{valid ? 'Change it. The size on the right stays the same.' : 'Use a number with up to six decimals.'}</small>
        </label>
        <p className="hint">This runs the same code as the app, on your device. Nothing is sent anywhere. The receiver and the stranger are two throwaway keys made when this page opened.</p>
      </div>
      <div className="out">
        <h3>What the chain stores</h3>
        <div className="cipher" aria-label="Encrypted note">
          {r && <><b>{r.hex.slice(0, 2178)}</b>{r.hex.slice(2178)}</>}
        </div>
        <div className="tries" aria-live="polite">
          <div><span>Size</span><strong>{r ? `${r.size} bytes, sealed in ${r.ms.toFixed(1)} ms` : 'waiting'}</strong></div>
          <div><span>Receiver opens it</span><strong className="yes">{r?.mine ? `${Number(r.mine.amount) / 1e6} USDG` : 'waiting'}</strong></div>
          <div><span>Stranger opens it</span><strong className="no">{r ? (r.theirs ? 'opened' : 'cannot') : 'waiting'}</strong></div>
        </div>
      </div>
    </div>
  );
}

const quantum: [string, boolean, string][] = [
  ['What a payment says', true, 'Amounts and receivers are sealed with X-Wing: ML-KEM-768 and X25519 together. An attacker has to break both, so a copy of the chain saved today should stay closed.'],
  ['The key that spends', true, 'A private balance has no elliptic curve key. Spending needs the secret behind a hash, and the phrase is random. It never comes from a wallet signature, which a quantum computer could one day recreate.'],
  ['Old proofs', true, 'Groth16 proofs are zero-knowledge in the strict sense. Even unlimited computing power learns nothing from them about who paid.'],
  ['The proof system against forgery', false, 'Groth16 stands on elliptic curves. A strong quantum computer could forge a proof and empty the pool. So deposits are capped and stop on a date fixed in the contract, while withdrawals stay open.'],
  ['Your wallet and the chain', false, 'Robinhood Chain accounts sign with ECDSA. Only the chain itself can change that.'],
];

mount(
  <>
    <div className="hero">
      <picture>
        <source media="(max-width: 860px)" srcSet="/hero-1200.webp" />
        <img src="/hero.webp" alt="An old oak in a misty forest. Identical wrapped parcels sit in its lit hollow." fetchPriority="high" />
      </picture>
      <div className="wrap bar">
        <Logo />
        <nav><a className="hide-m" href="#hidden">What is hidden</a><a className="hide-m" href="/live.html">Live</a><a className="hide-m" href="/tools.html">Tools</a><a href="/docs.html">Docs</a><a className="btn small" href="/app.html">Open app</a></nav>
      </div>
      <div className="wrap text">
        <h1>Leave it in the oak. <em>Nobody sees who collects it.</em></h1>
        <p>Hollowoak is a shared hiding place for ETH and USDG on Robinhood Chain. Put funds in, pay people inside, take them out elsewhere. Notes are sealed to stay closed even if quantum computers arrive.</p>
        <div className="row"><a className="btn" href="/app.html">Open the app</a><a className="btn quiet" href="#quantum">See what quantum breaks</a></div>
        <Token />
      </div>
    </div>

    <section className="pad">
      <div className="wrap">
        <div className="head">
          <h2>Every parcel looks alike. <em>Only yours opens for you.</em></h2>
          <p>Inside the pool, a payment is two sealed notes of equal size. One goes to the receiver, one brings back your change. Nobody else can tell which is which.</p>
        </div>
        <SealDemo />
      </div>
    </section>

    <section className="pad dark" id="quantum">
      <div className="wrap">
        <div className="head">
          <h2>Quantum-safe where it lasts. <em>Plain about where it is not.</em></h2>
          <p>Secrets on a public chain are copied forever, so secrecy had to come first. Theft can only happen once the machine exists, and by then this pool should be empty.</p>
        </div>
        <div className="rules">
          {quantum.map(([t, ok, d]) => (
            <div key={t}><h3>{t}</h3><span className={ok ? 'yes' : 'no'}>{ok ? 'Built to hold' : 'Would break'}</span><p>{d}</p></div>
          ))}
        </div>
      </div>
    </section>

    <section className="pad" id="hidden">
      <div className="wrap">
        <div className="head">
          <h2>What people can see, <em>step by step.</em></h2>
          <p>Going in and coming out is public. The link between the two is what disappears, and it hides better when more people use the pool.</p>
        </div>
        <div className="table">
          <table>
            <thead><tr><th>Step</th><th>Your wallet</th><th>Amount</th><th>Asset</th><th>Other side</th></tr></thead>
            <tbody>
              <tr><th>Deposit</th><td>Public</td><td>Public</td><td>Public</td><td>None</td></tr>
              <tr><th>Private payment</th><td className="hid">Hidden</td><td className="hid">Hidden</td><td>Shown by the relayer fee</td><td className="hid">Hidden</td></tr>
              <tr><th>Withdrawal</th><td className="hid">Hidden</td><td>Public</td><td>Public</td><td>Receiving address is public</td></tr>
            </tbody>
          </table>
        </div>
        <p className="note">Deposit 1,337 USDG and withdraw 1,337 USDG an hour later, and anyone can guess. The app warns you when an amount gives you away.</p>
      </div>
    </section>

    <section className="pad tour">
      <div className="wrap">
        <div className="head">
          <h2>Pay today. <em>Let it leave on Thursday.</em></h2>
          <p>Timing gives people away. The relayer can hold a finished payment and send it at a random hour while your computer is off.</p>
        </div>
        <img src="/app.webp" alt="The app overview: a balance of 150 USDG, one payment of 50 USDG that leaves later with a cancel button, and a list of notes" loading="lazy" />
        <dl>
          <div><dt>Pay ten people at once</dt><dd>Mix private codes with plain 0x addresses, with random pauses between them.</dd></div>
          <div><dt>Show one payment, not all</dt><dd>A signed receipt opens a single note to a single reader.</dd></div>
          <div><dt>Swap without showing who</dt><dd>ETH to USDG or back on Uniswap, from an address that is used once. The result lands in your private balance.</dd></div>
          <div><dt>Prove what you hold</dt><dd>A link that says “at least 0.5 ETH” and nothing more. Anyone can <a href="/tools.html">check it</a> against the contract.</dd></div>
          <div><dt>Buy $HOLLOW in private</dt><dd>Your private ETH pays. The tokens land at an address you pick, with no line back to you.</dd></div>
          <div><dt>Leave a sealed letter</dt><dd>Messages and files, sealed with ML-KEM-768 to the same code people use to pay you.</dd></div>
          <div><dt>Pay someone without a balance</dt><dd>Put money in a link. They pick the address, and you can take it back until they do.</dd></div>
          <div><dt>Check it yourself</dt><dd>The <a href="/live.html">live page</a> reads the pool in your browser and lets you make a real proof.</dd></div>
          <div><dt>Leave without us</dt><dd>If the site and the relayer vanish, the command line still gets your funds out.</dd></div>
          <div><dt>Give an agent an allowance</dt><dd>An AI agent can pay up to your daily limit and never gets the 24 words from our server. Its <a href="/skill.md">skill file</a> tells it when to ask you.</dd></div>
        </dl>
        <p className="note">The picture shows a local test chain.</p>
      </div>
    </section>

    <div className="close">
      <picture>
        <source media="(max-width: 860px)" srcSet="/close-1200.webp" />
        <img src="/close.webp" alt="Close view of the parcels inside the hollow" loading="lazy" />
      </picture>
      <div className="wrap">
        <h2>Start small. <em>It is new code.</em></h2>
        <p>Nobody outside the project has audited it. The contract caps how much the pool can hold, and nobody can raise that cap. Only put in what you can afford to lose.</p>
        <a className="btn" href="/app.html">Open the app</a>
      </div>
    </div>
    <Footer />
  </>,
);
