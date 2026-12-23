# Protocol

```
spend      = HKDF-SHA256(seed, "hollowoak/spend/v1") mod p
viewSeed   = HKDF-SHA256(seed, "hollowoak/view/v1")
signSeed   = HKDF-SHA256(seed, "hollowoak/sign/v1")
owner      = Poseidon(spend)
commitment = Poseidon(amount, asset, owner, blinding)
nullifier  = Poseidon(spend, commitment, leafIndex)
parent     = Poseidon(left, right)
```

`p` is the BN254 scalar field. Asset is a token address, or 0 for ETH. The empty leaf is `keccak256("hollowoak.empty") mod p`.

**Sealed note, 1,228 bytes:** X-Wing ciphertext (1,120), nonce (24), XChaCha20-Poly1305 of amount (16), asset (20), blinding (32), tag (16). Associated data: the commitment.

**Payment code:** `oak1` + base64url of owner (32), X-Wing public key (1,216), first 4 bytes of SHA-256.

**Public signals, in order:** root, publicAmount, publicAsset, extDataHash, nullifier[2], commitment[2].

`publicAmount` is the deposit, or `p - (withdrawal + fee)`. `extDataHash = keccak256(abi.encode(chainId, pool, ext)) mod p`.

The circuit checks, for one asset per transaction: ownership and membership of each non-zero input, correct nullifiers and commitments, outputs below 2^120, and that inputs plus publicAmount equal outputs. It has 17,872 constraints.

## Gas, measured on a local chain

| Action | Gas |
|---|---|
| First deposit into an empty pool | 2,180,000 |
| Private payment | 1,608,000 |
| USDG withdrawal through a relayer | 1,665,000 |

Robinhood Chain adds a charge for posting data to Ethereum. For 3,400 bytes it was about 12,400 gas on 2026-12-23, inside the relayer's 30% margin.

**Receipt:** the opening of one commitment, signed with ML-DSA-65 from `signSeed`.

**Viewing key:** `oakview1` + base64url of owner (32), viewSeed (32), checksum (4).
