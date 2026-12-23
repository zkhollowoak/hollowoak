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
| `OAK_DIR` | Encrypted cache, `.hollowoak` by default |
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
| `merge(asset, { self })` | Joins the two largest notes |
| `waiting()`, `cancel(ticket, force)` | Payments that have not left. `force` frees the notes when the relayer is gone |

Pass a `store` if you use `delay`. Without one, the list of waiting payments is lost when the program ends. `maxFee` sets the highest relayer fee you accept, 1 USDG and 0.0005 ETH by default.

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
| `pay`, `withdraw` | Spend, within the daily limit |
| `cancel` | Stops a waiting payment |

Spending is off until you set `OAK_DAILY_USDG` or `OAK_DAILY_ETH`. The limit counts per UTC day, without fees, and a failed payment still counts. The agent never gets the 24 words from this server. An agent that can also read your files could find them in `.env`, so give it a separate small balance.
