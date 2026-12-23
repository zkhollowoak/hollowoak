// Compiles the circuit and installs a proving key.
// With keys/transact.zkey from the ceremony, that key is used. Without it, a throwaway key is made
// that only suits local chains and testnet; scripts/deploy.ts refuses it on mainnet.
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as snarkjs from 'snarkjs';
import { compile, install, out, sha256 } from './circuit-lib.mjs';

const t = Date.now();
const log = (m) => console.log(`[${((Date.now() - t) / 1000).toFixed(1)}s] ${m}`);
compile();

if (existsSync('keys/transact.zkey')) {
  const { r1cs } = JSON.parse(readFileSync('keys/transcript.json', 'utf8'));
  if (sha256(`${out}/transact.r1cs`) !== r1cs) throw new Error('The circuit changed after the ceremony. The key no longer fits.');
  await install('keys/transact.zkey');
  log('using the ceremony key');
  process.exit(0);
}

const info = await snarkjs.r1cs.info(`${out}/transact.r1cs`);
log(`constraints ${info.nConstraints}, public inputs ${info.nPubInputs}`);
const power = Math.ceil(Math.log2(info.nConstraints + info.nPubInputs + info.nOutputs + 1));
const ptau = `${out}/pot${power}.ptau`;
if (!existsSync(ptau)) {
  const curve = await snarkjs.curves.getCurveFromName('bn128');
  await snarkjs.powersOfTau.newAccumulator(curve, power, `${out}/a.ptau`);
  await snarkjs.powersOfTau.contribute(`${out}/a.ptau`, `${out}/b.ptau`, 'dev', randomBytes(32).toString('hex'));
  log('phase 1 contributed');
  await snarkjs.powersOfTau.preparePhase2(`${out}/b.ptau`, `${out}/c.ptau`);
  renameSync(`${out}/c.ptau`, ptau); // an interrupted run must not leave a half file behind
  log('phase 2 prepared');
}
await snarkjs.zKey.newZKey(`${out}/transact.r1cs`, ptau, `${out}/0.zkey`);
await snarkjs.zKey.contribute(`${out}/0.zkey`, `${out}/transact.zkey`, 'dev', randomBytes(32).toString('hex'));
await install(`${out}/transact.zkey`);
log('done, with a throwaway key');
process.exit(0);
