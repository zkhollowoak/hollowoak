# SDK, command line and agents

All three make proofs on your computer. They need the files from `npm run circuit` and a deployment file in `web/public/deployments/`. The package is not on npm: clone this repository.

## Command line

```
npm run oak -- new
npm run oak -- code
npm run oak -- balance
npm run oak -- deposit 100 USDG
npm run oak -- pay oak1… 25 USDG --in 6h
npm run oak -- withdraw 0x… 50 USDG
npm run oak -- swap 0.05 ETH
npm run oak -- swaps
npm run oak -- hollow 0.01 0x…
npm run oak -- prove 0.5 ETH "for Ben, about the flat"
npm run oak -- check "https://hollowoak.xyz/tools.html#funds=…"
npm run oak -- proofs 0 end
npm run oak -- seal oak1… contract.pdf
npm run oak -- open contract.pdf.oakseal
npm run oak -- quantum 0x…
npm run oak -- gift 20 USDG "for lunch"
npm run oak -- gifts
npm run oak -- collect "https://hollowoak.xyz/app.html#gift=…" 0x…
npm run oak -- waiting
npm run oak -- cancel 0x…
npm run oak -- merge USDG
```

`--in` sends later, at a random time between the delay and one and a half times that. `--self` sends from your own wallet. That is the way out when the site and every relayer are gone. It ties that wallet to the transaction.

| Variable | Meaning |
|---|---|
| `OAK_PHRASE` | The 24 words. Anyone who reads them can spend the balance |
| `OAK_WALLET_KEY` | A wallet for deposits and `--self` |
| `OAK_RELAYER` | Your choice of relayer |
| `OAK_DIR` | Encrypted cache, `.hollowoak` by default. Also holds the list of links you made, so do not delete it while money waits in one |
| `OAK_APP` | Address put in front of links, `https://hollowoak.xyz/app.html` by default |
| `NETWORK`, `RPC_URL`, `DEPLOYMENT` | Which pool, and how to read it |

Put them in `.env`, not in the command, where your shell would remember them.

## In code

```ts
import { Hollowoak } from './sdk/client.ts';

const oak = new Hollowoak({ deployment, phrase, artifacts: { wasm, zkey }, store });

await oak.balance();                                     // { ETH: { total, ready, notes }, USDG: … }
await oak.pay(code, '25', 'USDG');                       // private
await oak.withdraw('0x…', '50', 'USDG', { delay: 3600 }); // leaves later
await oak.waiting();
```

| Method | Does |
|---|---|
| `code` | Payment code to give to others |
| `sync()`, `balance()` | Reads the pool and checks its root against the contract |
| `deposit(amount, asset)` | From `walletKey` |
| `pay(code, amount, asset, { delay, self })` | To another Hollowoak user |
| `withdraw(address, amount, asset, { delay, self })` | To any 0x address |
| `quote(amount, from)`, `swap(amount, from, slippage)` | ETH to USDG or back, on Uniswap. `slippage` in percent, 0.5 by default |
| `swapper` | The same step by step: `list`, `run(i)`, `back(i)`, `reprice(i, 50n)`, `sendOut(i, address)`, `search()` |
| `quoteHollow(amount)`, `buyHollow(amount, address, slippage)` | $HOLLOW for private ETH, paid out to `address`. `slippage` is 3 by default |
| `proveFunds(amount, asset, note)`, `checkFunds(link)` | A proof of funds, and a check that answers `holds`, `moved` or `false` |
| `proofs()`, `endProof(link)` | Proofs made here. Ending one moves its notes to yourself |
| `seal(code, text)`, `unseal(sealed)` | Letters. For files use `seal` and `unseal` in `sdk/seal.ts` |
| `gift(amount, asset, memo, { self })` | Puts money in a link. Returns the part from `#` on |
| `gifts()` | Links you made: `waiting`, `taken` or `missing` |
| `collect(link, address, { self })` | Takes the money in a link, into this balance or to a 0x address |
| `merge(asset, { self })` | Joins the two largest notes |
| `waiting()`, `cancel(ticket, force)` | Payments that have not left. `force` frees the notes when the relayer is gone |

`quantumCheck(address)` in `sdk/quantum.ts` needs no balance.

Pass a `store` if you use `delay`, `gift`, `swap` or `proveFunds`. Without one, the list of waiting payments and links is lost when the program ends. `maxFee` sets the highest relayer fee you accept, 1 USDG and 0.0005 ETH by default.

More in [`examples/`](../examples).

## AI agents

`npm run mcp` is a Model Context Protocol server over stdio.

```json
{
  "mcpServers": {
    "hollowoak": {
      "command": "npm",
      "args": ["--prefix", "/path/to/hollowoak", "run", "-s", "mcp"],
      "env": { "NETWORK": "mainnet", "OAK_DAILY_USDG": "20" }
    }
  }
}
```

| Tool | Does |
|---|---|
| `get_status`, `get_balance`, `get_payment_code`, `list_waiting` | Read |
| `quote_swap`, `quote_hollow`, `list_swaps` | Read |
| `prove_funds`, `check_funds`, `seal_message`, `open_message`, `check_quantum` | Move nothing |
| `pay`, `withdraw`, `swap`, `buy_hollow` | Spend, within the daily limit |
| `finish_swap` | Completes a swap that stopped halfway, or puts its money back |
| `cancel` | Stops a waiting payment |

Give the agent [`skills/hollowoak/SKILL.md`](../skills/hollowoak/SKILL.md), also at https://hollowoak.xyz/skill.md. It says what each tool makes public and when to ask you.

Spending is off until you set `OAK_DAILY_USDG` or `OAK_DAILY_ETH`. The limit counts per UTC day, without fees, and a failed payment still counts. The agent never gets the 24 words from this server. An agent that can also read your files could find them in `.env`, so give it a separate small balance.
