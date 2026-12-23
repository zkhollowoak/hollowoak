import { Footer, Logo, mount } from './shared.tsx';

const nav = [['start', 'Start here'], ['use', 'Using the app'], ['how', 'How it works'], ['quantum', 'Quantum safety'], ['tools', 'Requests, receipts, records'], ['relayer', 'The relayer'], ['limits', 'Limits and risks'], ['build', 'SDK and agents'], ['run', 'Run it yourself']];

mount(
  <>
    <header className="wrap bar"><Logo /><nav><a className="hide-m" href="/live.html">Live</a><a className="btn small" href="/app.html">Open app</a></nav></header>
    <main className="wrap docs">
      <aside aria-label="On this page">{nav.map(([id, t]) => <a key={id} href={`#${id}`}>{t}</a>)}</aside>
      <article>
        <h1 id="start">How Hollowoak keeps a payment private</h1>
        <p>Hollowoak is a shielded pool: one contract that holds ETH and USDG for many people. The contract knows the total it holds. It does not know who owns which part.</p>
        <p>The code has not been audited. The app shows which chain it is on at the top right. On Robinhood Chain it moves real funds.</p>

        <h2 id="use">Using the app</h2>
        <ol>
          <li>Create a private balance and write down its 24 words.</li>
          <li>Deposit from any wallet. This step is public.</li>
          <li>Pay someone by pasting their payment code. Compare the six check words with them first.</li>
          <li>Withdraw to a new address, through the relayer.</li>
        </ol>
        <p>What helps you stay private: leave time between deposit and withdrawal, use common round amounts, never withdraw to the wallet you deposited from, and prefer a pool with many deposits.</p>

        <h2 id="how">How it works</h2>
        <p>Your balance is a set of notes. A note is an amount, an asset, an owner key and a random number. The contract stores only a Poseidon hash of each note, in a Merkle tree of 32 levels.</p>
        <p>To spend, your browser makes a Groth16 proof that says: I own up to two notes in this tree, they have not been spent, and what goes in equals what comes out. The proof names neither note. It publishes two nullifiers, which are one-time marks that stop the same note from being spent again.</p>
        <p>Every transaction spends two notes and makes two, padded with empty ones, so all of them have the same shape. Recipient, relayer, fee, encrypted notes, chain and contract address are all bound to the proof. Changing any of them makes it invalid.</p>

        <h2 id="quantum">Quantum safety</h2>
        <div className="table"><table>
          <thead><tr><th>Part</th><th>Built with</th><th>Strong quantum computer</th></tr></thead>
          <tbody>
            <tr><th>Note encryption</th><td>X-Wing (ML-KEM-768 with X25519), XChaCha20-Poly1305</td><td>Expected to hold</td></tr>
            <tr><th>Spend key, commitments, tree</th><td>Poseidon hash over BN254</td><td>Expected to hold</td></tr>
            <tr><th>Secrecy of proofs</th><td>Groth16 zero-knowledge</td><td>Holds, it is not based on computing limits</td></tr>
            <tr><th>Forging proofs</th><td>Groth16 soundness, BN254 pairing</td><td>Breaks</td></tr>
            <tr><th>Wallet signatures</th><td>ECDSA, set by the chain</td><td>Breaks</td></tr>
          </tbody>
        </table></div>
        <p>Encrypted notes stay on the chain forever, so an attacker can copy them today and wait. That is why their encryption had to be post-quantum from the first day. Forging a proof is different: it needs the machine to exist while money is still in the pool.</p>
        <p>The contract answers that with an end date for deposits and a cap per asset, both fixed at deployment. The next version should use a hash-based proof system (a STARK), which would close this gap. It is not built.</p>
        <p>Payment codes carry public keys. Someone who has your code and a quantum computer still faces ML-KEM-768. Poseidon is younger than SHA-256 and has had less study.</p>

        <h2 id="tools">Requests, receipts, records</h2>
        <ul>
          <li><strong>Payment link.</strong> Holds your code, an amount and a short reason. All of it sits after the # sign, a part of the address that browsers do not send to servers.</li>
          <li><strong>Swap.</strong> ETH to USDG or back. The relayer takes the money out to an address that is used once. That address trades on Uniswap and puts the result back into your balance. The trade, its size and the address are public. Whose they are is not. You set the worst price you accept. If the page closes halfway, continue or put the money back under Swap, also on another device with your 24 words. Swapping USDG needs a little private ETH for network fees. $HOLLOW cannot come back into your balance, because the pool cannot hold it.</li>
          <li><strong>Buy $HOLLOW.</strong> The same path with private ETH, but the tokens go to an address you choose. That address and the purchase are public. Who paid is not, as long as nobody can tie the address or the moment to you.</li>
          <li><strong>Proof of funds.</strong> A link that says its maker holds at least an amount. It is the pool's own withdrawal proof, bound to your text instead of a payment, so the contract can never pay out on it. Anyone can check it on the <a href="/tools.html">Tools page</a> against the live contracts. It holds until those notes move, and its reader can see which transaction moved them. End it first if that matters. The app then moves the notes to yourself in private.</li>
          <li><strong>Sealed letters.</strong> Messages and files for the owner of a payment code, sealed with X-Wing and signed with ML-DSA-65 if you like. They go over any channel and touch no chain. If someone gets your 24 words later, they can open every letter they kept.</li>
          <li><strong>Key check.</strong> Tells whether an address has shown its public key on six chains, which is what a quantum computer would need.</li>
          <li><strong>Money in a link.</strong> For someone without a balance. The money sits in the pool under keys made from the link, and whoever opens the link first can take it, to a 0x address or into a private balance. You pay the fee for both steps and can take the money back until then. Anyone who can read the chat you send it in can take it too. You, as the maker, can see when it was taken and match that to the transaction that took it. The list of your links is on your device only, and your 24 words do not restore it.</li>
          <li><strong>Pay many.</strong> Up to ten payments, one after another, to payment codes or 0x addresses. A payment to an 0x address is a withdrawal, so that address and amount are public. Each has its own fee, and you can add random pauses. If one stops, the unpaid lines stay in the form.</li>
          <li><strong>Leave later.</strong> The relayer holds a finished payment and sends it at a random time, up to four and a half days later in the app. You can close the page, and cancel until it leaves. The notes it uses are reserved until then, including your change.</li>
          <li><strong>Receipt.</strong> Opens one note to one reader. It is signed with ML-DSA-65, a post-quantum signature, and the reader sees the signer's six words.</li>
          <li><strong>Statement.</strong> A CSV file of your notes with dates and transactions, made on your device.</li>
          <li><strong>Viewing key.</strong> Shows every incoming note, past and future. It cannot spend and does not show what was spent. You cannot take it back.</li>
          <li><strong>Check-up.</strong> Looks for things that give you away, such as deposit amounts nobody else used.</li>
        </ul>

        <h2 id="relayer">The relayer</h2>
        <p>If your own wallet sent a withdrawal, it would tie itself to the money. The relayer sends it instead and takes its fee from the pool. It cannot redirect or change anything. It can refuse to send, and it sees your IP address and the time. For a withdrawal it knows the address and amount before the chain does, which matters most when you let it leave later.</p>
        <p>Requests to it are sealed with the same post-quantum encryption as notes and padded to one size.</p>
        <p>If it is down, tick “Send from my own wallet”. Your funds never depend on the relayer. You can also set your own under Safety.</p>

        <h2 id="limits">Limits and risks</h2>
        <ul>
          <li>The proving key comes from a setup. It is safe if one contributor was honest. The file <code>keys/transcript.json</code> in the repository lists who took part. If only the project itself is listed, you trust the project not to have kept the secret.</li>
          <li>$HOLLOW is the project's token. The pool holds ETH and USDG only, and you do not need $HOLLOW to use it. Never send $HOLLOW to the pool contract: nobody could get it back.</li>
          <li>No outside audit has been done.</li>
          <li>The issuer of USDG can freeze addresses, including this contract.</li>
          <li>Robinhood Chain can filter transactions, including ones forced in from Ethereum. The operator could block this contract.</li>
          <li>Your RPC provider sees your IP address and that you read the pool. It does not see which notes are yours, because the app downloads all of them.</li>
          <li>Privacy pools are regulated differently from place to place. Get legal advice before you run one for other people.</li>
          <li>The contract has no owner, so nobody can pause it, upgrade it or return lost funds.</li>
        </ul>

        <h2 id="build">SDK and agents</h2>
        <p>The same functions work without this site: as a TypeScript client, on the command line, and as a server for AI agents. An agent can only read until you set a daily limit. Give it the <a href="/skill.md">skill file</a>, which says what each tool makes public and when to ask you.</p>
        <pre>{`npm run oak -- balance
npm run oak -- pay oak1… 25 USDG --in 6h
npm run oak -- gift 20 USDG "for lunch"        # money in a link
npm run oak -- prove 0.5 ETH "for Ben"        # proof of funds
npm run oak -- hollow 0.01 0x…               # buy $HOLLOW
npm run oak -- withdraw 0x… 50 USDG --self   # without a relayer
npm run mcp                                  # for AI agents`}</pre>
        <p>All commands and settings are in <a href="https://github.com/zkhollowoak/hollowoak/blob/main/docs/SDK.md">docs/SDK.md</a>.</p>

        <h2 id="run">Run it yourself</h2>
        <pre>{`npm install
npm run circuit      # compiles the circuit, makes a test-only key
npm run contracts
npm test
npm run dev          # chain, contracts, relayer and app`}</pre>
        <p>Steps for testnet and mainnet are in the README of the <a href="https://github.com/zkhollowoak/hollowoak">repository</a>.</p>
      </article>
    </main>
    <Footer />
  </>,
);
