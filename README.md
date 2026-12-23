# Hollowoak

A shielded pool for ETH and USDG on Robinhood Chain. Deposit, pay people privately inside, withdraw to a new address through a relayer. Notes are encrypted with ML-KEM-768 and X25519 together, so a copy of the chain saved today should stay unreadable even to a quantum computer.

**Not audited. Not deployed to mainnet yet.** When it is, the addresses will be in `web/public/deployments/mainnet.json`. Independent project, not affiliated with Robinhood.

## What it does

- Private payments, one or up to ten at once
- Payment links and reusable payment codes with six check words
- Withdrawals through a relayer, or from your own wallet if it is down
- Receipts signed with ML-DSA-65, CSV statements, viewing keys
- A check-up that warns about what gives you away

The contract has no owner, no pause and no upgrade. Caps and the end date for deposits are fixed at deployment. Withdrawals never end.

## What is post-quantum

| Part | Strong quantum computer |
|---|---|
| Note contents, spend key, secrecy of old proofs, receipt signatures | Expected to hold |
| Forging a Groth16 proof | Breaks. Caps and an end date for deposits limit the damage |
| Wallet signatures on the chain | Breaks |

Details: [docs/PROTOCOL.md](docs/PROTOCOL.md), [docs/SECURITY.md](docs/SECURITY.md), [docs/AUDIT.md](docs/AUDIT.md).

## Run locally

Needs Node 22 or later.

```
npm install
npm run circuit      # a few minutes the first time, then cached
npm run contracts
npm run dev          # http://localhost:5180
```

| Command | What it checks |
|---|---|
| `npm test` | Keys, notes, contract, and attacks on it |
| `npm run test:fork` | The whole flow with real USDG on a private copy of mainnet |
| `npm run check:testnet` | Bytecode and a real proof on Robinhood Chain Testnet, read-only |

## Deploy to mainnet

Read [docs/SECURITY.md](docs/SECURITY.md) first. Running a privacy pool for others may need legal advice where you live.

1. Run `npm run wallets`. It writes `.env` with two new wallets and prints their addresses. Fill in the other settings there. The deployer needs about 0.0003 ETH on Robinhood Chain, the relayer needs some ETH for gas.
2. Run `npm run mainnet`. It makes the proving key, runs all tests, deploys, and builds the site into `dist/`.
3. Publish the proof of what you deployed: `git add -f contracts/Verifier.sol keys web/public/deployments/mainnet.json`, then commit.
4. Keep `npm run relayer` running on a server behind HTTPS, and host `dist/`.

`npm run mainnet` makes a key with one contributor. For a key that people do not have to trust you for, hold a ceremony instead:

```
npm run ceremony -- start
npm run ceremony -- contribute build/ceremony/0000.zkey build/ceremony/0001.zkey "Name"
npm run ceremony -- finish build/ceremony/0001.zkey
```

Each person contributes on their own computer and passes the new file on.

## Layout

`circuits/` circom circuit, `contracts/` pool, `sdk/` keys, notes, scanning and proving, `relayer/` server, `web/` site, app and docs, `scripts/` builds, ceremony and deployment, `art/` Blender source for the pictures.

## License

`contracts/Hollowoak.sol` is MIT. The circuit builds on circomlib, and the verifier and prover on snarkjs, both GPL-3.0, so the combined app falls under GPL-3.0.
