// Publishes the source of the deployed contracts on sourcify.dev, so anyone can compare it with the chain.
//   node scripts/verify-source.mjs [mainnet]
import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import solc from 'solc';

const d = JSON.parse(readFileSync(`web/public/deployments/${process.argv[2] ?? 'mainnet'}.json`, 'utf8'));
const read = (p) => readFileSync(existsSync(p) ? p : `node_modules/${p}`, 'utf8');
function sources(file, all = {}) {
  if (all[file]) return all;
  const content = read(file);
  all[file] = { content };
  for (const [, to] of content.matchAll(/^import\s[^;]*?["']([^"']+)["'];/gm)) sources(to.startsWith('.') ? posix.join(posix.dirname(file), to) : to, all);
  return all;
}
const compilerVersion = solc.version().replace(/\.Emscripten.*$/, '');
const ir = { evmVersion: 'cancun', viaIR: true, optimizer: { enabled: true, runs: 10_000 } };
const lib = 'poseidon-solidity/PoseidonT3.sol';
const jobs = [
  [d.poseidon, lib, 'PoseidonT3', { evmVersion: 'cancun', optimizer: { enabled: true, runs: 200 } }],
  [d.verifier, 'contracts/Verifier.sol', 'Groth16Verifier', ir],
  [d.pool, 'contracts/Hollowoak.sol', 'Hollowoak', { ...ir, libraries: { [lib]: { PoseidonT3: d.poseidon } } }],
];
const api = 'https://sourcify.dev/server/v2';
await Promise.all(jobs.map(async ([address, file, name, settings]) => {
  const r = await fetch(`${api}/verify/${d.chainId}/${address}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stdJsonInput: { language: 'Solidity', sources: sources(file), settings }, compilerVersion, contractIdentifier: `${file}:${name}` }),
  });
  const { verificationId, message } = await r.json();
  if (!verificationId) return console.log(name, address, message);
  for (let i = 0; i < 30; i++) {
    const s = await (await fetch(`${api}/verify/${verificationId}`)).json();
    if (s.isJobCompleted) return console.log(name, address, s.contract?.match ?? s.error?.message);
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  console.log(name, address, 'still waiting');
}));
