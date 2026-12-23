declare module 'snarkjs' {
  export const groth16: {
    fullProve(input: never, wasm: string, zkey: string): Promise<{
      proof: { pi_a: string[]; pi_b: string[][]; pi_c: string[] };
      publicSignals: string[];
    }>;
  };
}
