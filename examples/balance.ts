// NETWORK=local OAK_PHRASE="…" npx tsx examples/balance.ts
import { openFromEnv } from '../scripts/open.ts';

const oak = openFromEnv();
console.log('Pay me at', oak.code.slice(0, 24) + '…');
console.table(await oak.balance());
