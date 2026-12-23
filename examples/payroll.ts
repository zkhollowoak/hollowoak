// Pays a list of people, each at its own random time in the next hours.
// NETWORK=local OAK_PHRASE="…" npx tsx examples/payroll.ts people.csv
// Each line of the file: <oak1 code or 0x address>,<amount>
import { readFileSync } from 'node:fs';
import { openFromEnv } from '../scripts/open.ts';

const oak = openFromEnv();
const people = readFileSync(process.argv[2], 'utf8').split('\n').map((x) => x.trim()).filter(Boolean).map((x) => x.split(','));
for (const [to, amount] of people) {
  // Each waiting payment reserves a whole note, so keep at least one note per person.
  const how = { delay: 6 * 3600 };
  const r = to.startsWith('oak1') ? await oak.pay(to, amount, 'USDG', how) : await oak.withdraw(to, amount, 'USDG', how);
  console.log(to.slice(0, 14), amount, 'leaves', new Date(r.at! * 1000).toLocaleString());
}
process.exit(0);
