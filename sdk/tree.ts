import { keccak_256 } from '@noble/hashes/sha3.js';
import { poseidon2 } from 'poseidon-lite/poseidon2';
import { FIELD, fromBytes } from './crypto.ts';

export const LEVELS = 32;

const zeros: bigint[] = [fromBytes(keccak_256(new TextEncoder().encode('hollowoak.empty'))) % FIELD];
for (let i = 0; i < LEVELS; i++) zeros.push(poseidon2([zeros[i], zeros[i]]));

/** Offchain copy of the contract's tree. */
export class Tree {
  private layers: bigint[][] = Array.from({ length: LEVELS + 1 }, () => []);

  get leaves(): readonly bigint[] {
    return this.layers[0];
  }

  get root(): bigint {
    return this.layers[LEVELS][0] ?? zeros[LEVELS];
  }

  append(leaves: bigint[]): void {
    if (!leaves.length) return;
    let from = this.layers[0].length;
    this.layers[0].push(...leaves);
    for (let l = 0; l < LEVELS; l++) {
      from >>= 1;
      const src = this.layers[l];
      for (let i = from; i < Math.ceil(src.length / 2); i++) {
        this.layers[l + 1][i] = poseidon2([src[i * 2], src[i * 2 + 1] ?? zeros[l]]);
      }
    }
  }

  path(index: number): bigint[] {
    if (index >= this.leaves.length) throw new Error('leaf not in tree');
    return Array.from({ length: LEVELS }, (_, l) => this.layers[l][(index >> l) ^ 1] ?? zeros[l]);
  }
}
