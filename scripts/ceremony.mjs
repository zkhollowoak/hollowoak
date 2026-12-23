// Makes the proving key for mainnet.
//   start                      public phase 1 file in, first key out
//   contribute <in> <out> <name>   one person adds randomness; the key is safe if ONE contributor is honest
//   finish <key>               checks the whole chain and installs the key in keys/
//   solo                       start, one contribution, finish
import { copyFileSync, createWriteStream, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as snarkjs from 'snarkjs';
import { compile, install, out, sha256 } from './circuit-lib.mjs';

// Perpetual Powers of Tau, 80 contributions, linked from github.com/privacy-ethereum/perpetualpowersoftau
const URL_ = 'https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/ppot_0080_15.ptau';
const ptau = process.env.PTAU ?? 'build/ppot_0080_15.ptau';
const work = 'build/ceremony';
const [cmd, ...args] = process.argv.slice(2);
const quiet = { debug() {}, info() {}, warn: console.warn, error: console.error };
mkdirSync(work, { recursive: true });

async function start() {
  if (existsSync('keys/transact.zkey')) throw new Error('keys/transact.zkey exists. Move it away before a new ceremony.');
  if (!existsSync(ptau)) {
    console.log(`Downloading the public phase 1 file (36 MB)\n${URL_}`);
    const r = await fetch(URL_);
    if (!r.ok) throw new Error(`Download failed: ${r.status}`);
    await pipeline(Readable.fromWeb(r.body), createWriteStream(`${ptau}.part`));
    renameSync(`${ptau}.part`, ptau);
  }
  console.log('Checking the phase 1 file');
  if (!(await snarkjs.powersOfTau.verify(ptau, quiet))) throw new Error('The phase 1 file is not valid. Delete it and try again.');
  compile();
  await snarkjs.zKey.newZKey(`${out}/transact.r1cs`, ptau, `${work}/0000.zkey`, quiet);
  console.log(`First key: ${work}/0000.zkey`);
}

async function contribute(from, to, name) {
  if (!from || !to || !name) throw new Error('Use: contribute <in.zkey> <out.zkey> "<name>"');
  const hash = await snarkjs.zKey.contribute(from, to, name, randomBytes(64).toString('hex'));
  console.log(`${name} contributed. Publish this hash:\n${Buffer.from(hash).toString('hex')}`);
}

async function finish(key) {
  if (!key) throw new Error('Use: finish <last.zkey>');
  const lines = [];
  const log = { ...quiet, info: (m) => lines.push(m) };
  console.log('Checking the key against the circuit and phase 1');
  if (!(await snarkjs.zKey.verifyFromInit(`${work}/0000.zkey`, ptau, key, log))) throw new Error('The key does not verify.');
  const contributions = lines.filter((l) => /contribution #/.test(l)).map((l) => l.split('\n').map((x) => x.trim()).join(' '));
  if (!contributions.length) throw new Error('This key has no contribution. Anyone could forge proofs with it.');
  mkdirSync('keys', { recursive: true });
  copyFileSync(key, 'keys/transact.zkey');
  writeFileSync('keys/transcript.json', JSON.stringify({
    phase1: process.env.PTAU ? 'local file' : URL_, phase1Sha256: sha256(ptau), r1cs: sha256(`${out}/transact.r1cs`),
    zkey: sha256(key), contributions, finished: new Date().toISOString(),
  }, null, 2) + '\n');
  await install('keys/transact.zkey');
  console.log(`Installed. ${contributions.length} contribution(s) recorded in keys/transcript.json`);
}

if (cmd === 'start') await start();
else if (cmd === 'contribute') await contribute(...args);
else if (cmd === 'finish') await finish(args[0]);
else if (cmd === 'solo') {
  if (existsSync('keys/transact.zkey')) {
    console.log('Using the key already in keys/.'); // lets npm run mainnet be run again after a failed deployment
    process.exit(0);
  }
  await start();
  await contribute(`${work}/0000.zkey`, `${work}/0001.zkey`, args[0] ?? 'deployer');
  await finish(`${work}/0001.zkey`);
} else throw new Error('Use: start | contribute | finish | solo');
process.exit(0);
