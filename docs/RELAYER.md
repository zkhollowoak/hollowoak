# Relayer API

The relayer sends finished proofs and pays the gas. It cannot change a payment. All bodies are JSON. Amounts are decimal strings in the smallest unit.

| Request | Body | Answer |
|---|---|---|
| `GET /info` | | `address`, `chainId`, `pool`, `ethFee`, `tokenFee`, `seal`, `maxDelay` |
| `POST /relay` | `proof`, `ext` | `hash` |
| `POST /later` | `proof`, `ext`, `at`, `ticket` | `state`, `at` |
| `POST /job` | `ticket` | `state`, `at`, and `hash` or `error` |
| `POST /cancel` | `ticket` | the same |

`state` is `waiting`, `sent`, `failed` or `cancelled`. `at` is a Unix time, at most seven days ahead. `ticket` is 32 random bytes in hex, made by the client. Whoever holds it can cancel the payment, so the relayer stores only its hash.

**Sealed bodies.** Send `{"box": "…"}` instead of the plain body. The box is encrypted to the key in `seal` with X-Wing (ML-KEM-768 with X25519) and padded to 8,192 bytes. A proxy in front of the relayer then sees neither the content nor which request it was from its size. It still sees the path, the IP address and the time.

**What the relayer learns.** For a withdrawal, the address and the amount, a moment before the whole chain does. For a delayed withdrawal, that moment can be days. For a private payment it learns neither the receiver nor the amount.

**Waiting payments** are encrypted on disk with a key made from `RELAYER_KEY` and survive a restart. Their content is deleted once they leave, fail or are cancelled. Someone who takes over the server can read those still waiting.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `RELAYER_KEY` | | Wallet that pays gas. Keep only a little ETH in it |
| `NETWORK` | `local` | `testnet` or `mainnet` |
| `RPC_URL` | from the deployment file | Your own RPC |
| `RELAYER_ETH_USD` | 4000 | Price used for USDG fees. Set it a little above the market |
| `RELAYER_TOKEN_FEE` | 50000 | Lowest USDG fee, in millionths |
| `RELAYER_JOBS` | `data/jobs-….bin` | File for waiting payments |
| `RELAYER_PORT` | 8787 | |
| `WEB_ORIGIN` | `*` | Site that may call it from a browser |
| `TRUST_PROXY` | off | Count the 60 requests per minute by the last `X-Forwarded-For` address. Only behind your own proxy |

## Onion address

The app accepts `http://….onion` relayers and RPCs. A deployment file can also hold paths such as `/relayer` and `/rpc`, which point to the server that hosts the site. That lets one onion service carry everything. This has not been tested on Tor yet.
