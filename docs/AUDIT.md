# Audit package

For a reviewer who has never seen this project. The pool is live on mainnet without an audit, at `0x0c4f6cd047593c3ceda44c7d3853cdd5f3dc68f0`, with caps of 1 ETH and 2,500 USDG. Please review the Git tag `audit-rc2`. Its contract and circuit are identical to `audit-rc1`. Only the relayer, SDK, app and tools changed.

This page and the checks below come from the project itself, with AI help. They are preparation, not an audit.

## What it does

Hollowoak is a shielded pool for ETH and USDG on Robinhood Chain (Arbitrum Orbit, chain ID 4663). A transaction spends up to two notes and creates two. A Groth16 proof shows the notes exist, belong to the sender and add up. A relayer can send it, so the user's wallet does not appear. The contract has no owner, pause or upgrade.

Read [PROTOCOL.md](PROTOCOL.md) for formats and [SECURITY.md](SECURITY.md) for trust assumptions.

## Scope

| Priority | File | Lines of code | Why |
|---|---|---|---|
| 1 | `circuits/transact.circom` | 93 | A missing constraint can mint money |
| 1 | `contracts/Hollowoak.sol` | 175 | Holds the funds |
| 1 | `scripts/ceremony.mjs`, `scripts/circuit-lib.mjs` | 96 | Makes the proving key and `Verifier.sol` |
| 2 | `sdk/crypto.ts`, `sdk/transact.ts`, `sdk/tree.ts`, `sdk/scan.ts` | 553 | Keys, note encryption, proof inputs |
| 2 | `scripts/deploy.ts`, `scripts/deploy-lib.ts` | 96 | Settings that can never change |
| 2 | `sdk/relay.ts`, `sdk/jobs.ts`, `sdk/client.ts` | 265 | Delayed payments, and not paying twice |
| 3 | `relayer/server.ts` | 226 | Holds a gas wallet and waiting payments, sees IP addresses |

Dependencies that matter: circomlib (Poseidon, Num2Bits, ForceEqualIfEnabled, Switcher), snarkjs (setup, prover, verifier template), poseidon-solidity, OpenZeppelin SafeERC20 and ReentrancyGuard, noble and scure libraries.

Out of scope: page design, `art/`, `contracts/test/`.

## Properties that must hold

1. For each asset, `held` equals the value of all unspent notes and never exceeds the pool's real balance.
2. A note can be spent once. One note has exactly one nullifier.
3. Only the holder of the spend secret can spend a note.
4. Recipient, relayer, fee, asset, amount and both ciphertexts are fixed by the proof. So are the chain ID and pool address.
5. A private transfer (`publicAmount == 0`) does not reveal its asset.
6. Nobody can block withdrawals: not the deployer, not a full cap, not the end date.
7. A sender cannot make the receiver's app show an amount the commitment does not hold.

## Questions we would like answered

1. Padding inputs have amount 0 and skip the membership check. Can that be abused?
2. Input amounts have no range check of their own. We rely on each real input having been a range-checked output. Is that complete?
3. `Num2Bits(32)` and `Num2Bits(120)` are the non-strict kind. We think aliasing is impossible because both are far below the field size. Is that right?
4. `extDataHash` is held only by `extSquare` and the verifier key. Is that enough?
5. Merkle roots never expire. Does that open anything?
6. Is the ceremony flow sound, including the transcript check? It has no final random beacon. Does that matter here?
7. Does the client leak more than SECURITY.md says?

## Checks already done

| Check | Result |
|---|---|
| Slither 0.11.6, 102 detectors | 5 results, all accepted. See below |
| Circomspect 0.9.0 | 2 warnings and 15 notes, all accepted. See below |
| Loose-wire search on the compiled circuit (`test/circuit.test.ts`) | Every wire is fixed, except one harmless helper per real input |
| Direct attacks on the circuit (`test/circuit.test.ts`) | Inflation, wrapped amounts, second nullifier, wrong asset, fake membership: all refused |
| Random accounting run with real proofs (`test/accounting.test.ts`) | 24 steps, property 1 held after each. Set `SEED` and `STEPS` for more |
| Contract attacks (`test/attack.test.ts`) | All refused with the expected error |
| Relayer (`test/relayer.test.ts`) | Passes after one fix, below |
| Delayed payments, sealed requests, client, agent limits (`test/client.test.ts`) | Passes, also across a relayer restart |
| Full flow with real USDG on a private copy of mainnet (`npm run test:fork`) | Passes |
| Public phase 1 file | Passed the full snarkjs check on 2026-12-23, final beacon included. Its SHA-256 is fixed in `scripts/ceremony.mjs`. Repeat with `npm run check:phase1`, about half an hour |
| `npm audit` | 0 known problems in shipped packages. Development tools still have some |

The loose-wire search works on the derivative of the constraints at one valid witness. It finds freedom near that witness. It is not a proof for all inputs. Picus or formal verification has not been run.

**Slither.** `arbitrary-send-eth` and `low-level-calls`: paying a recipient chosen by the user is the purpose, and the proof fixes the recipient. `timestamp`, two results: only the deposit end date uses it, where seconds do not matter. `cyclomatic-complexity`: style.

**Circomspect.** Non-strict `Num2Bits`: 32 bits, below the field size. `extSquare` appears in one constraint: intended, it ties `extDataHash` to the proof. The notes warn about field arithmetic and comparisons. The comparisons are loop counters, and the sums stay below 2^122.

## Found and fixed

**Relayer gas drain (relayer only, pool funds not at risk).** An ETH withdrawal can go to a contract that burns all the gas it gets. The relayer set no limit, so in our test one request cost it 58 million gas for a fee that covers 1.8 million. It now sets a hard limit of 1.8 million gas.

**Known dependency problem.** `underscore`, pulled in by snarkjs, had a denial-of-service advisory. The lockfile no longer includes it.

## Accepted for now

- A recipient contract can behave well in simulation and then fail. The relayer loses the gas of one transaction, at most 1.8 million.
- If the chain's L1 data price rises a lot, 1.8 million gas may not be enough and the relayer refuses. Users can still send from their own wallet.
- Someone can fill the deposit cap and keep others out. They lock their own money to do it, and withdrawals are unaffected.
- Someone can copy a pending deposit and send it first with their own money. The victim's transaction fails, and the victim's app receives the copier's deposit.
- A sender can attach an unreadable ciphertext to a payment. The value is then lost to both sides unless the sender reveals the note.
- See "Known gaps" in SECURITY.md for setup trust, quantum limits and compliance.

## Build and test

Node 26. No keys or funds needed.

```
npm ci
npm run circuit      # throwaway development key, a few minutes the first time
npm run contracts
npm test
npm run test:fork    # reads Robinhood Chain mainnet, sends nothing
npm run audit:check  # circuit and accounting tests only
```

`contracts/Verifier.sol` is generated, so it is not in Git until the ceremony key exists. Please review the snarkjs template and how `scripts/circuit-lib.mjs` uses it.

## After the audit

Fixes get their own commits and a second look from the auditor. Then a ceremony with several independent people, then deployment from the reviewed commit. The report will be published in this repository.
