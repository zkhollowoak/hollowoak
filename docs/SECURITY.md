# Security and trust

Status: not audited. [AUDIT.md](AUDIT.md) is the package for auditors, with the checks done so far. `scripts/deploy.ts mainnet` works only with a ceremony key and an explicit `ACCEPT_RISK=unaudited`. Default mainnet caps are 1 ETH and 2,500 USDG, with deposits open for 180 days.

## Who can do what

| Party | Can | Cannot |
|---|---|---|
| Contract deployer | Nothing after deployment | Pause, upgrade, withdraw, change caps |
| Relayer | Refuse or delay; see IP address and time; see a withdrawal's address and amount before the chain does | Change recipient, amount, fee or notes |
| RPC provider | See an IP address reading the pool | Tell which notes belong to it |
| Setup contributor | Forge proofs if they kept the setup secret | Read notes or link payments |
| USDG issuer | Freeze the pool's USDG | Touch ETH in the pool |
| Robinhood Chain operator | Filter transactions, including forced ones from L1 | Read notes |
| Quantum attacker | Forge Groth16 proofs and ECDSA signatures | Open notes or link past payments, as far as is known |

## Decisions

- **Random phrase, not a wallet signature.** Many pools derive the private key from an ECDSA signature. Anyone who later breaks the wallet key can sign the same message and derive it again. That would undo post-quantum note encryption.
- **Hybrid KEM.** X-Wing holds if either ML-KEM-768 or X25519 holds.
- **Commitment as associated data.** A sealed note only opens next to its own leaf. After opening, the client recomputes the commitment, so a dishonest sender cannot fake an amount.
- **Deposits end.** Groth16 soundness is the part that quantum computers break. A fixed end date and caps limit what can be at stake. Withdrawals have no end date, so funds left behind remain exposed.
- **Sealed requests.** Requests to the relayer are encrypted with X-Wing and padded to one size, so a proxy that ends HTTPS does not see them.
- **Written down before sending.** The app saves a delayed payment before the relayer gets it. If the answer is lost, the notes stay reserved until the relayer says what happened, so nobody pays twice.
- **Swaps leave the pool.** The contract cannot trade, so a swap is a withdrawal to a one-time address, a Uniswap v3 trade, and a deposit. All three are public and can be tied to each other. They do not show which balance they belong to. With few deposits in the pool, timing can. The key of the one-time address comes from the 24 words, so its money can be found again on another device. The trade and the deposit are sent through your RPC, which sees your IP address. The lowest price is fixed before anything moves, from a quote by the same RPC, so an RPC that lies can cost you a bad price.
- **Buying $HOLLOW** takes the same path, but the tokens go to an address the buyer names. Its Uniswap v4 pool has a hook written by the launch platform. The lowest amount is enforced by the router, so a hook that takes more makes the trade fail.
- **A proof of funds is a withdrawal proof that cannot withdraw.** Its `extDataHash` signal is a hash over the statement, under the label `hollowoak/funds/v1`. The contract computes that signal itself from the payment data, so using the proof would take a keccak collision. The checker refuses a proof with two equal nullifiers, which the contract would refuse as a double spend. The proof shows two nullifiers. Its reader can see when they are spent and in which transaction, but not which notes they are. Whoever made it could have borrowed the money or made the proof for somebody else.
- **Sealed letters** use the note key under another label. There is no forward secrecy: the 24 words open every letter ever sent to that code.
- **Links are cash.** A money link carries a 32-byte secret after the `#`, which browsers do not send to servers. The secret makes the keys of a small balance. Whoever holds the link can take it: the receiver, the maker, or anyone who reads the chat. The maker also knows the note, so the maker can tell which transaction took it. The app writes the link down, encrypted, before the money moves.
- **Depth 32.** A full tree would block withdrawals, because every transaction inserts notes. 2^32 leaves makes filling it impractical.
- **Roots never expire.** The tree only grows, so an old root cannot prove anything false. Slow users do not get stuck.

## Known gaps

1. Phase 1 uses the public Perpetual Powers of Tau file with 80 contributions. Phase 2 is only as good as its contributors, listed in `keys/transcript.json`. With `ceremony solo`, one person could have kept the secret, and with it could empty the pool.
2. No screening of deposits. An operator may need an association set or similar controls. Get legal advice.
3. The first visit reads and trial-decrypts the whole pool, about 2 ms per note. Later visits use an encrypted cache in the browser.
4. Small pools give little privacy. The app warns below ten deposits.
5. The relayer allows 60 requests per minute and address. Many addresses can still flood it.
6. JavaScript cannot reliably erase secrets from memory.
7. A payment through the relayer shows the fee and its asset.
8. A viewing key cannot be revoked.
9. A delayed payment leaves its details with the relayer for up to seven days, encrypted on its disk. A relayer that ignores a cancel can still send it, until you spend the same notes yourself. If a relayer disappears, the app lets you free the notes at once, and does it by itself two days after the due time.
10. The page protections (Content-Security-Policy) allow connections to any https address, because people can set their own RPC. They stop foreign scripts, not a changed site.
11. The command line and agent server read the 24 words from the environment. Other programs of the same user can read them too.
12. The proof system itself is not post-quantum. A STARK verifier would fix that and does not exist here.

## Recommended before mainnet

- Outside audit of the circuit, contract and client.
- Phase 2 ceremony with several independent people (`npm run ceremony`).
- Legal review in every place it is offered.
- Several independent relayers.
- Decide whether to wait for a hash-based proof system.
