import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Hollowoak } from '../sdk/client.ts';
import type { Hex } from '../sdk/crypto.ts';
import type { Store } from '../sdk/scan.ts';

/** Ciphertext only. The keys come from the 24 words. */
export function fileStore(dir: string): Store {
  const path = (k: string) => `${dir}/${createHash('sha256').update(k).digest('hex').slice(0, 32)}.bin`;
  return {
    get: async (k) => (existsSync(path(k)) ? new Uint8Array(readFileSync(path(k))) : undefined),
    set: async (k, v) => { mkdirSync(dir, { recursive: true }); writeFileSync(path(k), v, { mode: 0o600 }); },
  };
}

/** Opens a balance from environment variables, for the command line and the agent server. */
export function openFromEnv(): Hollowoak {
  const env = process.env;
  const file = env.DEPLOYMENT || `web/public/deployments/${env.NETWORK || 'mainnet'}.json`;
  if (!existsSync(file)) throw new Error(`${file} does not exist. The pool is not deployed there.`);
  if (!env.OAK_PHRASE) throw new Error('Set OAK_PHRASE to the 24 words of a Hollowoak balance. "npm run oak -- new" makes new ones.');
  return new Hollowoak({
    deployment: JSON.parse(readFileSync(file, 'utf8')), phrase: env.OAK_PHRASE, walletKey: (env.OAK_WALLET_KEY || undefined) as Hex | undefined,
    rpc: env.RPC_URL, relayers: env.OAK_RELAYER ? [env.OAK_RELAYER] : undefined, store: fileStore(env.OAK_DIR || '.hollowoak'),
    artifacts: { wasm: 'web/public/circuit/transact.wasm', zkey: 'web/public/circuit/transact.zkey' },
  });
}
