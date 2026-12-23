# Hollowoak

[![checks](https://github.com/zkhollowoak/hollowoak/actions/workflows/ci.yml/badge.svg)](https://github.com/zkhollowoak/hollowoak/actions/workflows/ci.yml)

Private payments in ETH and USDG on Robinhood Chain. Deposit, pay people inside the pool, withdraw to a new address through a relayer. Notes are encrypted with ML-KEM-768 and X25519 together, so a copy of the chain saved today should stay unreadable even to a quantum computer.

> **Live on Robinhood Chain mainnet since 2026-12-23, and not audited.** A flaw can lose everything in the pool, and nobody can pause it or return funds. The proving key has a single contributor, the project itself. Only use what you can afford to lose. Independent project, not affiliated with Robinhood.

App: [hollowoak.xyz](https://hollowoak.xyz) · X: [@zkHollowOAK](https://x.com/zkHollowOAK)

| Contract | Address |
|---|---|
| Pool | [`0x0c4f6cd047593c3ceda44c7d3853cdd5f3dc68f0`](https://robinhoodchain.blockscout.com/address/0x0c4f6cd047593c3ceda44c7d3853cdd5f3dc68f0) |
| Groth16 verifier | [`0x06c10799f0d5e556bef968c55aef6db7e47fc78b`](https://robinhoodchain.blockscout.com/address/0x06c10799f0d5e556bef968c55aef6db7e47fc78b) |
| Poseidon library | [`0x2956d12dace3dab638bb3c9ec7c72a99b4c844b9`](https://robinhoodchain.blockscout.com/address/0x2956d12dace3dab638bb3c9ec7c72a99b4c844b9) |
| $HOLLOW token | [`0xee3a7a579a06af195322ecc769d6acdb27e684c8`](https://robinhoodchain.blockscout.com/token/0xee3a7a579a06af195322ecc769d6acdb27e684c8) |
| USDG, by its issuer | [`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`](https://robinhoodchain.blockscout.com/address/0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168) |

$HOLLOW is the project's token. The pool holds ETH and USDG only, and you do not need $HOLLOW to use it. Never send it to the pool contract: nobody could get it back.

The source of the pool, the verifier and the library is verified on [Sourcify](https://sourcify.dev). Repeat it with `node scripts/verify-source.mjs`.

The pool holds at most 1 ETH and 2,500 USDG. Deposits close on 21 June 2027.

![The app on a local test chain, with one payment set to leave later](web/public/app.webp)

**Read next:** [Protocol](docs/PROTOCOL.md) · [Security and trust](docs/SECURITY.md) · [SDK, command line, agents](docs/SDK.md) · [Relayer API](docs/RELAYER.md) · [For auditors](docs/AUDIT.md)

## What it does

| | |
|---|---|
| **Pay** | One person, or up to ten at once. Mix private codes and public 0x addresses |
| **Pay later** | The relayer sends it at a random time, up to seven days ahead. You can close the app, and cancel until it leaves |
| **Swap** | ETH to USDG and back, on Uniswap, from an address used once. The trade is public, whose it is stays hidden |
| **Buy $HOLLOW** | With private ETH, for an address you pick. The purchase is public, who paid is not |
| **Prove what you hold** | A link that says "at least this much" and nothing more. [Anyone can check it](https://hollowoak.xyz/tools.html) against the deployed verifier |
| **Seal letters** | Messages and files, sealed with ML-KEM-768 and X25519 to a payment code, signed with ML-DSA-65 |
| **Check a wallet** | Has it shown its public key on six chains, which is what a quantum computer would need |
| **Pay without a code** | Put money in a link. The other side picks the address, and you can take it back until then |
| **Get paid** | Reusable payment codes with six check words, and payment links |
| **Prove it** | Receipts signed with ML-DSA-65, CSV statements, viewing keys |
| **Stay hidden** | A check-up for things that give you away, common amounts, your own RPC and relayer |
| **Get out** | Send from your own wallet if every relayer is down, or from the command line if the site is gone |
| **Check it** | A [live page](https://hollowoak.xyz/live.html) that reads the pool in your browser, and lets you make a proof for the real verifier |
| **Build on it** | TypeScript client, command line, a server for AI agents with daily limits, and a [skill file](skills/hollowoak/SKILL.md) for them |

The contract has no owner, no pause and no upgrade. Caps and the end date for deposits are fixed at deployment. Withdrawals never end.

## How it works

```mermaid
flowchart LR
  W[Your wallet] -- "deposit: public" --> P[(Pool contract)]
  A[App, command line or agent<br/>keys and proofs stay here] -- "sealed request" --> R[Relayer<br/>pays gas]
  R -- "proof" --> P
  P -- "withdrawal: address and amount public" --> N[New address]
  P -. "encrypted notes, all of them" .-> A
```

A balance is a set of notes. The contract stores only a hash of each. To spend, your device proves that it owns up to two notes and that the sums match, without saying which notes. The relayer sends the proof, so your wallet does not appear. It cannot change the recipient, the amount or its own fee.

| Step | Your wallet | Amount | Other side |
|---|---|---|---|
| Deposit | public | public | none |
| Private payment | hidden | hidden | hidden |
| Withdrawal | hidden | public | public |

A small pool hides little. Time and unusual amounts give people away.

## What is post-quantum

| Part | Built with | Strong quantum computer |
|---|---|---|
| Notes, and requests to the relayer | X-Wing (ML-KEM-768 with X25519) | Expected to hold |
| Spend key, commitments | Poseidon hash | Expected to hold |
| Receipts | ML-DSA-65 | Expected to hold |
| Secrecy of old proofs | Groth16 zero-knowledge | Holds |
| Forging a proof | Groth16 soundness, BN254 | **Breaks.** Caps and an end date for deposits limit the damage |
| Wallet signatures | ECDSA, set by the chain | **Breaks** |

## Run it

Needs Node 22.9 or later. No keys or funds.

```
npm install
npm run circuit      # a few minutes the first time, then cached
npm run contracts
npm run dev          # chain, contracts, relayer and app on http://localhost:5180
```

Then, in a second terminal, with 24 words from `npm run oak -- new` in `.env` as `OAK_PHRASE` and `NETWORK=local`:

```
npm run oak -- balance
```

| Command | What it checks |
|---|---|
| `npm test` | Keys, notes, contract, circuit, relayer, client, and attacks on them |
| `npm run test:fork` | The whole flow with real USDG on a private copy of mainnet |
| `npm run check:testnet` | Bytecode and a real proof on Robinhood Chain Testnet, read-only |
| `npm run audit:check` | Circuit attacks and a random accounting run |

## Layout

| Folder | Holds |
|---|---|
| `circuits/`, `contracts/` | The circom circuit and the pool. Frozen for the audit |
| `sdk/` | Keys, notes, scanning, proving, and the `Hollowoak` client |
| `relayer/` | Sends proofs, now or later |
| `web/` | Site, app and docs |
| `scripts/`, `server/` | Builds, ceremony, deployment, server setup, command line, agent server |
| `examples/` | Short programs that use the client |
| `test/` | Tests. `test/fork/` needs an internet connection |
| `art/` | Blender source for the pictures |

## Deploy to mainnet

Read [docs/SECURITY.md](docs/SECURITY.md) first. Running a privacy pool for others may need legal advice where you live.

1. Run `npm run wallets`. It writes `.env` with two new wallets and prints their addresses. Fill in the other settings there. The deployer needs about 0.0003 ETH on Robinhood Chain, the relayer needs some ETH for gas.
2. Run `npm run mainnet`. It makes the proving key, runs all tests, deploys, and builds the site into `dist/`.
3. Put the site and the relayer on one small Ubuntu server: `npm run server -- root@<ip> <domain>`. Point the domain at the server first, and open ports 80 and 443. HTTPS sets itself up. Without a domain, leave it out and the server gets an `sslip.io` address. The command sends `RELAYER_KEY` to that server and no other secret.
4. Publish the proof of what you deployed: `git add -f contracts/Verifier.sol keys web/public/deployments/mainnet.json`, then commit.

Run step 3 again to update the server. Payments that wait there survive it. To host things yourself, serve `dist/` as static files and keep `npm run relayer` running behind HTTPS.

`npm run mainnet` makes a key with one contributor. For a key that people do not have to trust you for, hold a ceremony instead:

```
npm run ceremony -- start
npm run ceremony -- contribute build/ceremony/0000.zkey build/ceremony/0001.zkey "Name"
npm run ceremony -- finish build/ceremony/0001.zkey
```

Each person contributes on their own computer and passes the new file on.

## Not built

- **A hash-based proof system.** It would close the biggest quantum gap. It needs a new contract and its own audit.
- **Screening of deposits.** See the known gaps in [docs/SECURITY.md](docs/SECURITY.md).

## License

GPL-3.0, see [LICENSE](LICENSE). The circuit builds on circomlib, and the verifier and prover on snarkjs, both GPL-3.0. `contracts/Hollowoak.sol` alone is MIT.
