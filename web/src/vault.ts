import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { clearStore } from './store.ts';
import { fromHex, randomBytes, toHex } from '../../sdk/crypto.ts';

// The phrase is stored encrypted under a password. Symmetric encryption at 256 bits holds against known quantum attacks.
const SLOT = 'hollowoak.vault';
const N = 2 ** 17;
const derive = (password: string, salt: Uint8Array, n: number) => scryptAsync(password.normalize('NFKC'), salt, { N: n, r: 8, p: 1, dkLen: 32 });

export const hasVault = () => localStorage.getItem(SLOT) !== null;
export const dropVault = () => {
  localStorage.removeItem(SLOT);
  void clearStore();
};

export async function saveVault(phrase: string, password: string) {
  const salt = randomBytes(16);
  const nonce = randomBytes(24);
  const box = xchacha20poly1305(await derive(password, salt, N), nonce).encrypt(new TextEncoder().encode(phrase));
  localStorage.setItem(SLOT, JSON.stringify({ v: 1, n: N, salt: toHex(salt), nonce: toHex(nonce), box: toHex(box) }));
}

export async function openVault(password: string): Promise<string> {
  const v = JSON.parse(localStorage.getItem(SLOT) ?? 'null');
  if (!v) throw new Error('There is no saved balance on this device.');
  const key = await derive(password, fromHex(v.salt), v.n);
  try {
    return new TextDecoder().decode(xchacha20poly1305(key, fromHex(v.nonce)).decrypt(fromHex(v.box)));
  } catch {
    throw new Error('Wrong password.');
  }
}
