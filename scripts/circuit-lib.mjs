import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as snarkjs from 'snarkjs';

// snarkjs forgets to close files it only reads. Node 26 turns that into a crash after the work is done.
process.on('uncaughtException', (e) => {
  if (e?.code === 'ERR_INVALID_STATE' && /FileHandle object was closed during garbage collection/.test(e.message)) return;
  console.error(e);
  process.exit(1);
});

export const out = 'build/circuit';
export const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

export function compile() {
  rmSync(`${out}/transact_js`, { recursive: true, force: true }); // circom2 hangs when this folder exists
  mkdirSync(out, { recursive: true });
  mkdirSync('web/public/circuit', { recursive: true });
  // circom2 runs in WASI, which cannot follow Windows separators in an output path. Work inside the folder.
  copyFileSync('circuits/transact.circom', `${out}/transact.circom`);
  for (const f of readdirSync('node_modules/circomlib/circuits')) {
    if (f.endsWith('.circom')) copyFileSync(`node_modules/circomlib/circuits/${f}`, `${out}/${f}`);
  }
  execFileSync(process.execPath, [resolve('node_modules/circom2/cli.js'), 'transact.circom', '--r1cs', '--wasm', '--O2', '-o', '.'],
    { stdio: 'inherit', cwd: out });
}

export async function verifierSource(zkey) {
  const template = { groth16: readFileSync('node_modules/snarkjs/templates/verifier_groth16.sol.ejs', 'utf8') };
  return snarkjs.zKey.exportSolidityVerifier(zkey, template);
}

/** Puts one proving key in every place that needs it. */
export async function install(zkey) {
  if (resolve(zkey) !== resolve(`${out}/transact.zkey`)) copyFileSync(zkey, `${out}/transact.zkey`);
  writeFileSync(`${out}/vkey.json`, JSON.stringify(await snarkjs.zKey.exportVerificationKey(zkey), null, 2));
  writeFileSync('contracts/Verifier.sol', await verifierSource(zkey));
  copyFileSync(`${out}/transact_js/transact.wasm`, 'web/public/circuit/transact.wasm');
  copyFileSync(zkey, 'web/public/circuit/transact.zkey');
}
