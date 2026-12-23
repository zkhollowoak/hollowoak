// The full check of the public phase 1 file takes about seven hours in plain snarkjs, for two reasons:
// it hashes about 100 GB with BLAKE2b in JavaScript, and it repeats SHA-256 2^31 times for the final beacon, with an
// await each time. Both are standard functions, so this swaps in the ones built into Node. Then it takes about half an hour.
// Used only by "npm run check:phase1". Nothing else runs with these replacements.
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';

const blake = `
import { createHash } from 'node:crypto';
const wrap = (h) => ({ update(d) { h.update(d); return this; }, digest: () => new Uint8Array(h.digest()) });
export const blake2b = { create: ({ dkLen }) => { if (dkLen !== 64) throw new Error('Only 64-byte hashes'); return wrap(createHash('blake2b512')); } };
`;
const LOOP = 'curHash = await sha256digest(curHash);';

registerHooks({
  // Only for the first challenge hash. Other parts of snarkjs save the inner state of its own hash, which Node does not expose.
  resolve: (name, context, next) => (name === '@noble/hashes/blake2b' && context.parentURL?.endsWith('/snarkjs/src/powersoftau_utils.js')
    ? { url: 'hollowoak:blake2b', shortCircuit: true } : next(name, context)),
  load(url, context, next) {
    if (url === 'hollowoak:blake2b') return { format: 'module', source: blake, shortCircuit: true };
    const file = next(url, context);
    if (!url.endsWith('/snarkjs/src/misc.js')) return file;
    const text = Buffer.from(file.source).toString();
    if (!text.includes(LOOP)) throw new Error('snarkjs changed. Look at this file again.');
    return { ...file, source: `import { hash as syncHash } from 'node:crypto';\n${text.replace(LOOP, "curHash = syncHash('sha256', curHash, 'buffer');")}` };
  },
});

// Published test vector for "abc", so a wrong build stops here.
if (!createHash('blake2b512').update('abc').digest('hex').startsWith('ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d1')) throw new Error('BLAKE2b does not work here.');
