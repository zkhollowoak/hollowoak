// One command for a full local setup: chain, contracts, relayer, web app.
import { spawn, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';

const kids: ChildProcess[] = [];
const run = (args: string[], quiet = false) => {
  const p = spawn(process.execPath, args, { stdio: ['ignore', quiet ? 'ignore' : 'inherit', 'inherit'] });
  kids.push(p);
  return p;
};
const stop = () => {
  for (const k of kids) k.kill();
  process.exit();
};
process.on('SIGINT', stop).on('SIGTERM', stop);

const alive = async () => fetch('http://127.0.0.1:8545', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}',
}).then((r) => r.ok, () => false);

if (await alive()) throw new Error('Something already runs on port 8545. Stop it first.');
run(['node_modules/hardhat/internal/cli/bootstrap.js', 'node'], true);
for (let i = 0; !(await alive()); i++) {
  if (i > 100) throw new Error('The local chain did not start.');
  await new Promise((r) => setTimeout(r, 200));
}
const code = await new Promise((r) => run(['--import', 'tsx', 'scripts/deploy.ts', 'local']).on('exit', r));
if (code) stop();
// Every run is a new chain, so payments left over from the last one mean nothing.
process.env.RELAYER_JOBS = 'build/dev-jobs.bin';
rmSync(process.env.RELAYER_JOBS, { force: true });
run(['--import', 'tsx', 'relayer/server.ts']);
run(['node_modules/vite/bin/vite.js', 'web', '--port', process.env.WEB_PORT ?? '5180', '--strictPort']);
