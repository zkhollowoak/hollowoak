// Puts the site and the relayer on one Ubuntu server, over SSH.
//   npm run server -- root@203.0.113.7                  uses 203-0-113-7.sslip.io as the address
//   npm run server -- root@203.0.113.7 pay.example.com  uses your domain, which must already point to the server
// It sends RELAYER_KEY to that server and nothing else from .env. Run it again to update.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';

const [target, domain, only] = process.argv.slice(2);
const ip = target?.split('@')[1];
if (!target || !/^[a-z_][\w-]*@[\w.-]+$/i.test(target)) throw new Error('Use: npm run server -- root@<ip> [domain]');
if (!domain && !isIPv4(ip!)) throw new Error('Name the domain as the second argument.');
const host = domain || `${ip!.replaceAll('.', '-')}.sslip.io`;
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) throw new Error(`"${host}" is not a domain.`);
const network = process.env.NETWORK || 'mainnet';
const file = `web/public/deployments/${network}.json`;
if (!existsSync(file)) throw new Error(`${file} does not exist yet. Deploy the contract first.`);
if (!/^0x[0-9a-fA-F]{64}$/.test(process.env.RELAYER_KEY ?? '')) throw new Error('RELAYER_KEY is missing in .env.');

const deployment = { ...JSON.parse(readFileSync(file, 'utf8')), relayers: [`https://${host}/relayer`] };
writeFileSync(file, `${JSON.stringify(deployment, null, 2)}\n`);

console.log('Building the site');
const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', 'web', '--outDir', '../build/server/site', '--emptyOutDir', '--logLevel', 'warn'], {
  stdio: 'inherit', env: { ...process.env, VITE_NETWORK: network },
});
if (build.status !== 0) throw new Error('The site did not build.');

const dir = 'build/server';
rmSync(`${dir}/app`, { recursive: true, force: true });
mkdirSync(`${dir}/app`, { recursive: true });
for (const f of ['package.json', 'package-lock.json', 'sdk', 'relayer']) cpSync(f, `${dir}/app/${f}`, { recursive: true });
cpSync('server/Dockerfile', `${dir}/app/Dockerfile`);
cpSync(file, `${dir}/app/deployment.json`);
for (const f of ['compose.yaml', 'Caddyfile']) cpSync(`server/${f}`, `${dir}/${f}`);
writeFileSync(`${dir}/host.env`, `HOST=${host}\n`);
if (only === '--build-only') process.exit(0);

// The key goes through the encrypted SSH stream and is never written to a second file on this computer.
const settings = ['RELAYER_KEY', 'RELAYER_ETH_USD', 'RELAYER_TOKEN_FEE', 'RPC_URL'].filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`);
settings.push(`NETWORK=${network}`, `WEB_ORIGIN=https://${host}`);
const ssh = (command: string, input: 'files' | string) => new Promise<void>((ok, no) => {
  const child = spawn('ssh', ['-o', 'StrictHostKeyChecking=accept-new', target, command], { stdio: ['pipe', 'inherit', 'inherit'] });
  child.on('error', no);
  child.on('exit', (code) => (code === 0 ? ok() : no(new Error(`The server stopped with code ${code}.`))));
  if (input !== 'files') return child.stdin.end(input);
  const tar = spawn('tar', ['-czf', '-', '-C', dir, 'app', 'site', 'compose.yaml', 'Caddyfile', 'host.env'], { stdio: ['ignore', 'pipe', 'inherit'] });
  tar.on('error', no);
  tar.stdout.pipe(child.stdin);
});
const sudo = target.startsWith('root@') ? '' : 'sudo ';
console.log(`Sending files to ${target}`);
await ssh(`${sudo}mkdir -p /opt/hollowoak && ${sudo}rm -rf /opt/hollowoak/app /opt/hollowoak/site && ${sudo}tar -xzf - --no-same-owner -C /opt/hollowoak`, 'files');
await ssh(`${sudo}sh -c 'umask 077 && cat > /opt/hollowoak/relayer.env'`, `${settings.join('\n')}\n`);
console.log('Starting. The first time takes a few minutes.');
await ssh(`${sudo}sh -c 'set -e
command -v docker >/dev/null || { apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq docker.io; }
docker compose version >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -yq docker-compose-v2
cd /opt/hollowoak && docker compose up -d --build --remove-orphans && docker compose restart web && docker compose ps'`, '');

process.stdout.write(`Waiting for https://${host} `);
for (let i = 0; i < 40; i++) {
  const info = await fetch(`https://${host}/relayer/info`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null);
  if (info?.pool?.toLowerCase() === deployment.pool.toLowerCase()) {
    console.log(`\nLive: https://${host}\nRelayer ${info.address} answers. Commit ${file}, so the command line finds it too.`);
    process.exit(0);
  }
  process.stdout.write('.');
  await new Promise((r) => setTimeout(r, 5000));
}
throw new Error('It does not answer over HTTPS yet. Check that ports 80 and 443 are open and that the domain points to the server.');
