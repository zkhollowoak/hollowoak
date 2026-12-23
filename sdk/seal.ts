import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { fromBytes, randomBytes, signerId, toBytes, type Keys, type PaymentCode } from './crypto.ts';

/**
 * Messages and files for the owner of a payment code. The same X-Wing key that opens notes opens these, under a
 * separate label, so one can never be passed off as the other. Nothing touches the chain.
 *
 * box  = magic | X-Wing ciphertext | nonce | XChaCha20-Poly1305(plain)
 * plain = header length (4) | header JSON | content length (4) | content | zeros
 */
const enc = new TextEncoder();
const MAGIC = enc.encode('OAKSEAL1');
const KEM_CT = 1120;
const HEAD = MAGIC.length + KEM_CT + 24;
export const SEAL_MAX = 25_000_000;
const PUB = 1952, SIG = 3309;

export interface Opened { name: string | null; data: Uint8Array; /** Six words of whoever signed it, null when nobody did. */ from: string | null }

const join = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of p) { out.set(x, at); at += x.length; }
  return out;
};
const keyOf = (shared: Uint8Array) => hkdf(sha256, shared, undefined, enc.encode('hollowoak/seal/v1'), 32);
/** The receiver is part of what is signed, so they cannot pass a letter on as if it had been written to somebody else. */
const signed = (viewPub: Uint8Array, name: string | null, data: Uint8Array) =>
  join(enc.encode('hollowoak/seal-signature/v1'), sha256(viewPub), sha256(enc.encode(JSON.stringify(name))), sha256(data));

/** Sizes are rounded up, so the length says little: to 1 KB at first, later to an eighth of the size. */
const roomFor = (n: number) => {
  const step = Math.max(1024, 2 ** Math.floor(Math.log2(Math.max(n, 1)) - 3));
  return Math.ceil(n / step) * step;
};

export function seal(to: Pick<PaymentCode, 'viewPub'>, data: Uint8Array, o: { name?: string; sign?: Pick<Keys, 'sign'> } = {}): Uint8Array {
  if (!data.length) throw new Error('There is nothing to seal.');
  if (data.length > SEAL_MAX) throw new Error('25 MB is the most that fits.');
  const name = o.name?.slice(0, 200) ?? null;
  const k = o.sign && ml_dsa65.keygen(o.sign.sign);
  const by = k ? join(k.publicKey, ml_dsa65.sign(signed(to.viewPub, name, data), k.secretKey)) : new Uint8Array();
  const header = enc.encode(JSON.stringify({ name, signed: !!k }));
  const body = join(toBytes(BigInt(header.length), 4), header, by, toBytes(BigInt(data.length), 4), data);
  const plain = new Uint8Array(roomFor(body.length));
  plain.set(body);
  const { cipherText, sharedSecret } = xwing.encapsulate(to.viewPub);
  const nonce = randomBytes(24);
  return join(MAGIC, cipherText, nonce, xchacha20poly1305(keyOf(sharedSecret), nonce, MAGIC).encrypt(plain));
}

export function unseal(box: Uint8Array, keys: Pick<Keys, 'view' | 'viewPub'>): Opened {
  if (box.length < HEAD + 1024 || MAGIC.some((x, i) => box[i] !== x)) throw new Error('This is not something sealed with Hollowoak.');
  let p: Uint8Array;
  try {
    const shared = xwing.decapsulate(box.slice(MAGIC.length, MAGIC.length + KEM_CT), keys.view);
    p = xchacha20poly1305(keyOf(shared), box.slice(MAGIC.length + KEM_CT, HEAD), MAGIC).decrypt(box.slice(HEAD));
  } catch { throw new Error('It does not open. It was sealed for somebody else, or it was changed on the way.'); }
  const bad = new Error('It opened, but the contents make no sense.');
  let at = 0;
  const cut = (n: number) => { if (at + n > p.length) throw bad; return p.slice(at, (at += n)); };
  const size = () => Number(fromBytes(cut(4)));
  let header: { name: unknown; signed: unknown };
  try { header = JSON.parse(new TextDecoder().decode(cut(size()))); } catch { throw bad; }
  if (!header || (header.name !== null && typeof header.name !== 'string')) throw bad;
  const name = header.name as string | null;
  const by = header.signed === true ? [cut(PUB), cut(SIG)] : null;
  const data = cut(size());
  let from: string | null = null;
  if (by) {
    let ok = false;
    try { ok = ml_dsa65.verify(by[1], signed(keys.viewPub, name, data), by[0]); } catch { /* counts as wrong */ }
    if (!ok) throw new Error('It opened, but its signature is wrong. Do not trust it.');
    from = signerId(by[0]);
  }
  return { name, data, from };
}

const PREFIX = 'oakseal1';
/** For chats and mail. */
export function sealedText(box: Uint8Array): string {
  let s = '';
  for (let i = 0; i < box.length; i += 8192) s += String.fromCharCode(...box.subarray(i, i + 8192));
  return PREFIX + btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function readSealedText(text: string): Uint8Array {
  const t = text.replace(/\s+/g, '');
  try {
    if (!t.startsWith(PREFIX)) throw 0;
    return Uint8Array.from(atob(t.slice(PREFIX.length).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  } catch { throw new Error('This is not a complete sealed message. It starts with oakseal1.'); }
}
