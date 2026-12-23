import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { poseidon1 } from 'poseidon-lite/poseidon1';
import { poseidon3 } from 'poseidon-lite/poseidon3';
import { poseidon4 } from 'poseidon-lite/poseidon4';

export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const NOTE_BYTES = 1228;
export const ETH = '0x0000000000000000000000000000000000000000' as const;
const KEM_PUB = 1216;
const KEM_CT = 1120;
const enc = new TextEncoder();

export type Hex = `0x${string}`;

export interface Keys {
  /** Spend secret. Its Poseidon hash is the owner key, so there is no public key to run Shor's algorithm on. */
  spend: bigint;
  owner: bigint;
  /** X-Wing seed: ML-KEM-768 and X25519 combined. */
  view: Uint8Array;
  viewPub: Uint8Array;
  /** Seed for ML-DSA-65, used only to sign receipts. */
  sign: Uint8Array;
}

/** Reads incoming notes. Cannot spend, and cannot tell which notes were spent. */
export type ViewKeys = Pick<Keys, 'owner' | 'view' | 'viewPub'>;

export interface Note {
  asset: Hex;
  amount: bigint;
  owner: bigint;
  blinding: bigint;
}

export interface PaymentCode {
  owner: bigint;
  viewPub: Uint8Array;
}

export const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export function toBytes(v: bigint, n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = n - 1; i >= 0; i--) {
    out[i] = Number(v & 255n);
    v >>= 8n;
  }
  if (v !== 0n) throw new Error('value does not fit');
  return out;
}

export function fromBytes(b: Uint8Array): bigint {
  let v = 0n;
  for (const x of b) v = (v << 8n) | BigInt(x);
  return v;
}

export const toHex = (b: Uint8Array): Hex => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;

export function fromHex(h: string): Uint8Array {
  const s = h.replace(/^0x/, '');
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('bad hex');
  return Uint8Array.from({ length: s.length / 2 }, (_, i) => parseInt(s.slice(i * 2, i * 2 + 2), 16));
}

/** 48 random bytes reduced mod the field: bias below 2^-128. */
export const randomField = () => fromBytes(randomBytes(48)) % FIELD;

// ---- keys -------------------------------------------------------------------------------------

export const newPhrase = () => entropyToMnemonic(randomBytes(32), wordlist);

export const validPhrase = (p: string) => {
  const clean = p.trim().toLowerCase().split(/\s+/);
  return clean.length === 24 && validateMnemonic(clean.join(' '), wordlist);
};

/** Keys come from their own random phrase, never from a wallet signature. */
export function keysFromPhrase(phrase: string): Keys {
  if (!validPhrase(phrase)) throw new Error('That is not a valid 24-word phrase.');
  const seed = mnemonicToEntropy(phrase.trim().toLowerCase().split(/\s+/).join(' '), wordlist);
  const spend = fromBytes(hkdf(sha256, seed, undefined, enc.encode('hollowoak/spend/v1'), 48)) % FIELD;
  const view = hkdf(sha256, seed, undefined, enc.encode('hollowoak/view/v1'), 32);
  const sign = hkdf(sha256, seed, undefined, enc.encode('hollowoak/sign/v1'), 32);
  return { spend, owner: poseidon1([spend]), view, viewPub: xwing.keygen(view).publicKey, sign };
}

// ---- payment codes ----------------------------------------------------------------------------

const PREFIX = 'oak1';

const b64 = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function encodeCode(c: PaymentCode): string {
  const body = concat(toBytes(c.owner, 32), c.viewPub);
  return PREFIX + b64(concat(body, sha256(body).slice(0, 4)));
}

export function decodeCode(text: string): PaymentCode {
  const t = text.replace(/\s+/g, '');
  const bad = new Error('That is not a complete payment code.');
  if (!t.startsWith(PREFIX)) throw bad;
  let raw: Uint8Array;
  try {
    raw = unb64(t.slice(PREFIX.length));
  } catch {
    throw bad;
  }
  if (raw.length !== 32 + KEM_PUB + 4) throw bad;
  const body = raw.slice(0, -4);
  const sum = sha256(body);
  if (raw.slice(-4).some((x, i) => x !== sum[i])) throw bad;
  const owner = fromBytes(body.slice(0, 32));
  if (owner >= FIELD) throw bad;
  return { owner, viewPub: body.slice(32) };
}

const VIEW_PREFIX = 'oakview1';

export function encodeViewKey(k: ViewKeys): string {
  const body = concat(toBytes(k.owner, 32), k.view);
  return VIEW_PREFIX + b64(concat(body, sha256(body).slice(0, 4)));
}

export function decodeViewKey(text: string): ViewKeys {
  const t = text.replace(/\s+/g, '');
  const bad = new Error('That is not a complete viewing key.');
  if (!t.startsWith(VIEW_PREFIX)) throw bad;
  let raw: Uint8Array;
  try {
    raw = unb64(t.slice(VIEW_PREFIX.length));
  } catch {
    throw bad;
  }
  const sum = sha256(raw.slice(0, 64));
  if (raw.length !== 68 || raw.slice(64).some((x, i) => x !== sum[i])) throw bad;
  const owner = fromBytes(raw.slice(0, 32));
  if (owner >= FIELD) throw bad;
  const view = raw.slice(32, 64);
  return { owner, view, viewPub: xwing.keygen(view).publicKey };
}

export interface PayRequest {
  code: string;
  amount?: string;
  asset?: 'USDG' | 'ETH';
  memo?: string;
}

/** Lives after the # of a link, a part browsers never send to a server. */
export function encodeRequest(r: PayRequest): string {
  const q = new URLSearchParams({ pay: r.code });
  if (r.amount) q.set('amount', r.amount);
  if (r.asset) q.set('asset', r.asset);
  if (r.memo) q.set('memo', r.memo.slice(0, 120));
  return `#${q}`;
}

export function decodeRequest(hash: string): PayRequest | null {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const code = q.get('pay');
  if (!code) return null;
  decodeCode(code); // throws when damaged
  const amount = q.get('amount') ?? undefined;
  const asset = q.get('asset');
  return {
    code, amount: amount && /^\d{1,15}(\.\d{1,18})?$/.test(amount) ? amount : undefined,
    asset: asset === 'ETH' || asset === 'USDG' ? asset : undefined, memo: q.get('memo')?.slice(0, 120) || undefined,
  };
}

/** Money in a link. Whoever holds the secret can take it, so the link is cash. */
export interface Gift { secret: Uint8Array; memo?: string }

export const newGiftSecret = () => randomBytes(32);
/** A gift is a small balance of its own. These are its 24 words. */
export const giftPhrase = (secret: Uint8Array) => entropyToMnemonic(hkdf(sha256, secret, undefined, enc.encode('hollowoak/gift/v1'), 32), wordlist);

export function encodeGift(g: Gift): string {
  const q = new URLSearchParams({ gift: b64(concat(g.secret, sha256(g.secret).slice(0, 4))) });
  if (g.memo) q.set('memo', g.memo.slice(0, 120));
  return `#${q}`;
}

/** Takes a whole link or the part after the #. Null when it is not a gift, an error when it is damaged. */
export function decodeGift(text: string): Gift | null {
  const q = new URLSearchParams(text.trim().replace(/^[^#]*#/, ''));
  const code = q.get('gift');
  if (code === null) return null;
  let raw = new Uint8Array();
  try { raw = unb64(code); } catch { /* fails below */ }
  const sum = sha256(raw.slice(0, 32));
  if (raw.length !== 36 || raw.slice(32).some((x, i) => x !== sum[i])) throw new Error('This link is damaged. Ask for it again.');
  return { secret: raw.slice(0, 32), memo: q.get('memo')?.slice(0, 120) || undefined };
}

const wordsFrom = (h: Uint8Array) => {
  const bits = fromBytes(h.slice(0, 9)) >> 6n;
  return Array.from({ length: 6 }, (_, i) => wordlist[Number((bits >> BigInt(55 - i * 11)) & 2047n)]).join(' ');
};

/** Six words (66 bits) two people can read to each other to compare a long code. */
export function codeWords(c: PaymentCode): string {
  return wordsFrom(sha256(concat(enc.encode('hollowoak/words/v1'), toBytes(c.owner, 32), c.viewPub)));
}

// ---- notes ------------------------------------------------------------------------------------

export const commitment = (n: Note) => poseidon4([n.amount, BigInt(n.asset), n.owner, n.blinding]);
export const nullifier = (spend: bigint, commit: bigint, index: number) => poseidon3([spend, commit, BigInt(index)]);

/** Seals a note to the receiver. The commitment is authenticated, so a ciphertext cannot be moved to another leaf. */
export function sealNote(n: Note, viewPub: Uint8Array): Uint8Array {
  const { cipherText, sharedSecret } = xwing.encapsulate(viewPub);
  const nonce = randomBytes(24);
  const plain = concat(toBytes(n.amount, 16), toBytes(BigInt(n.asset), 20), toBytes(n.blinding, 32));
  return concat(cipherText, nonce, xchacha20poly1305(sharedSecret, nonce, toBytes(commitment(n), 32)).encrypt(plain));
}

/** Returns null when the note is for somebody else. */
export function openNote(sealed: Uint8Array, commit: bigint, keys: Pick<Keys, 'view' | 'owner'>): Note | null {
  if (sealed.length !== NOTE_BYTES) return null;
  try {
    const key = xwing.decapsulate(sealed.slice(0, KEM_CT), keys.view);
    const nonce = sealed.slice(KEM_CT, KEM_CT + 24);
    const p = xchacha20poly1305(key, nonce, toBytes(commit, 32)).decrypt(sealed.slice(KEM_CT + 24));
    const note: Note = {
      amount: fromBytes(p.slice(0, 16)),
      asset: toHex(p.slice(16, 36)),
      owner: keys.owner,
      blinding: fromBytes(p.slice(36)),
    };
    // A dishonest sender can encrypt a lie. Only the commitment counts.
    return note.blinding < FIELD && commitment(note) === commit ? note : null;
  } catch {
    return null;
  }
}

// ---- receipts ---------------------------------------------------------------------------------

export interface Receipt {
  v: 1;
  chainId: number;
  pool: Hex;
  index: number;
  asset: Hex;
  amount: string;
  owner: string;
  blinding: string;
  /** ML-DSA-65 public key and signature of whoever issued the receipt. */
  by?: string;
  sig?: string;
}

/** Opens one note for one reader. It shows that note and gives no power to spend it. */
export const makeReceipt = (chainId: number, pool: Hex, index: number, n: Note): Receipt => ({
  v: 1, chainId, pool, index, asset: n.asset,
  amount: n.amount.toString(), owner: n.owner.toString(), blinding: n.blinding.toString(),
});

export function receiptMatches(r: Receipt, chainId: number, pool: Hex, leaves: readonly bigint[]): boolean {
  if (r.v !== 1 || r.chainId !== chainId || r.pool.toLowerCase() !== pool.toLowerCase()) return false;
  const [amount, owner, blinding] = [r.amount, r.owner, r.blinding].map((x) => BigInt(x));
  // Poseidon reduces inputs mod FIELD, so out-of-range values could dress one note up as another amount.
  if ([amount, owner, blinding].some((x) => x < 0n || x >= FIELD) || amount >= 1n << 120n || BigInt(r.asset) >= 1n << 160n) return false;
  return leaves[r.index] === commitment({ asset: r.asset, amount, owner, blinding });
}

const receiptMessage = (r: Receipt) => enc.encode(JSON.stringify(
  ['hollowoak/receipt/v1', r.v, r.chainId, r.pool.toLowerCase(), r.index, r.asset.toLowerCase(), r.amount, r.owner, r.blinding]));

export function signReceipt(r: Receipt, keys: Pick<Keys, 'sign'>): Receipt {
  const { publicKey, secretKey } = ml_dsa65.keygen(keys.sign);
  return { ...r, by: b64(publicKey), sig: b64(ml_dsa65.sign(receiptMessage(r), secretKey)) };
}

export const signerId = (pub: Uint8Array) => wordsFrom(sha256(concat(enc.encode('hollowoak/signer/v1'), pub)));
export const signerWords = (keys: Pick<Keys, 'sign'>) => signerId(ml_dsa65.keygen(keys.sign).publicKey);

/** The signer's six words, null without a signature. Throws when the signature is wrong. */
export function receiptSigner(r: Receipt): string | null {
  if (!r.by && !r.sig) return null;
  let ok = false;
  let pub = new Uint8Array();
  try {
    pub = unb64(r.by!);
    ok = ml_dsa65.verify(unb64(r.sig!), receiptMessage(r), pub);
  } catch { /* malformed counts as wrong */ }
  if (!ok) throw new Error('The signature on this receipt is not valid.');
  return signerId(pub);
}

// ---- cache --------------------------------------------------------------------------------------

const cacheKey = (view: Uint8Array) => hkdf(sha256, view, undefined, enc.encode('hollowoak/cache/v1'), 32);

export function sealCache(text: string, view: Uint8Array): Uint8Array {
  const nonce = randomBytes(24);
  return concat(nonce, xchacha20poly1305(cacheKey(view), nonce).encrypt(enc.encode(text)));
}

export const openCache = (box: Uint8Array, view: Uint8Array) =>
  new TextDecoder().decode(xchacha20poly1305(cacheKey(view), box.slice(0, 24)).decrypt(box.slice(24)));

// ---- sealed requests -----------------------------------------------------------------------------

const BOX_BYTES = 8192;
const BOX_AAD = enc.encode('hollowoak/request/v1');

/**
 * Seals a request to a relayer's X-Wing key, so whoever carries or records the connection cannot read it.
 * Every box has the same size, so a delayed request looks like any other.
 */
export function sealRequest(text: string, pub: Uint8Array): string {
  const body = enc.encode(text);
  if (body.length > BOX_BYTES - 4) throw new Error('The request is too large.');
  const plain = concat(toBytes(BigInt(body.length), 4), body, new Uint8Array(BOX_BYTES - 4 - body.length));
  const { cipherText, sharedSecret } = xwing.encapsulate(pub);
  const nonce = randomBytes(24);
  return b64(concat(cipherText, nonce, xchacha20poly1305(sharedSecret, nonce, BOX_AAD).encrypt(plain)));
}

export function openRequest(box: string, seed: Uint8Array): string {
  const raw = unb64(box);
  if (raw.length !== KEM_CT + 24 + BOX_BYTES + 16) throw new Error('Bad box.');
  const key = xwing.decapsulate(raw.slice(0, KEM_CT), seed);
  const plain = xchacha20poly1305(key, raw.slice(KEM_CT, KEM_CT + 24), BOX_AAD).decrypt(raw.slice(KEM_CT + 24));
  const n = Number(fromBytes(plain.slice(0, 4)));
  if (n > BOX_BYTES - 4) throw new Error('Bad box.');
  return new TextDecoder().decode(plain.slice(4, 4 + n));
}

/** The relayer's X-Wing key, made from its own secret so there is one thing to back up. */
export function relayerSeal(secret: Uint8Array) {
  const seed = hkdf(sha256, secret, undefined, enc.encode('hollowoak/relayer-seal/v1'), 32);
  return { seed, pub: xwing.keygen(seed).publicKey };
}

export const digest = (hex: string) => toHex(sha256(fromHex(hex)));
