import { getAbiItem, type GetLogsReturnType, type PublicClient } from 'viem';
import { poolAbi } from './abi.ts';
import { fromHex, nullifier, openCache, openNote, sealCache, type Hex, type Keys, type ViewKeys } from './crypto.ts';
import type { OwnedNote } from './transact.ts';
import { Tree } from './tree.ts';

const events = [
  getAbiItem({ abi: poolAbi, name: 'NoteAdded' }),
  getAbiItem({ abi: poolAbi, name: 'NoteSpent' }),
  getAbiItem({ abi: poolAbi, name: 'Moved' }),
] as const;

export interface Movement {
  asset: Hex;
  amount: bigint;
  fee: bigint;
  tx: Hex;
}

/** Where the encrypted scan result is kept between visits. */
export interface Store {
  get(key: string): Promise<Uint8Array | undefined>;
  set(key: string, value: Uint8Array): Promise<void>;
}

type PoolLogs = GetLogsReturnType<undefined, typeof events, true>;

/**
 * Reads pool events in the largest ranges the RPC accepts. This chain makes about nine blocks a second, so small
 * fixed ranges would mean hundreds of requests within months.
 */
export class LogReader {
  private step = 200_000n;
  private max = 9_900_000n;

  constructor(private client: PublicClient, private address: Hex) {}

  async *read(from: bigint, head: bigint): AsyncGenerator<{ logs: PoolLogs; to: bigint }> {
    while (from <= head) {
      const to = from + this.step - 1n < head ? from + this.step - 1n : head;
      let logs: PoolLogs;
      try {
        logs = await this.client.getLogs({ address: this.address, events, fromBlock: from, toBlock: to, strict: true });
      } catch (e) {
        // Providers cap the range or the reply size, so ask for less. A dead connection is not a cap.
        const offline = (e as any)?.walk?.((x: any) => x?.name === 'HttpRequestError' && x.status === undefined);
        if (offline || this.step <= 1000n) {
          this.step = 200_000n;
          this.max = 9_900_000n;
          throw e;
        }
        this.step /= 2n;
        this.max = this.step;
        continue;
      }
      yield { logs, to };
      from = to + 1n;
      if (logs.length < 1000 && this.step < this.max) this.step = this.step * 8n < this.max ? this.step * 8n : this.max;
    }
  }
}

const pack = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? `n${x.toString(36)}` : x));
const big = (x: string) => {
  let v = 0n;
  for (const c of x.slice(1)) v = v * 36n + BigInt(parseInt(c, 36));
  return v;
};

/**
 * Reads every pool event and trial-decrypts every note on this device.
 * The RPC learns that somebody reads the pool, not which notes are theirs.
 */
export class Scanner {
  readonly tree = new Tree();
  readonly movements: Movement[] = [];
  private spent = new Set<bigint>();
  private found: (OwnedNote & { nullifier: bigint | null })[] = [];
  private next: bigint;
  private readonly reader: LogReader;
  private running: Promise<void> | null = null;
  private loaded = false;
  private savedAt = 0;

  private readonly slot: string;

  constructor(private client: PublicClient, readonly pool: Hex, fromBlock: bigint, private keys: ViewKeys & Partial<Pick<Keys, 'spend'>>, private store?: Store) {
    this.next = fromBlock;
    this.reader = new LogReader(client, pool);
    this.slot = `${pool.toLowerCase()}:${fromBlock}:${keys.owner.toString(36)}`;
  }

  get notes(): OwnedNote[] {
    return this.found.filter((n) => n.nullifier === null || !this.spent.has(n.nullifier));
  }

  /** Nullifiers promised to a payment that leaves later. */
  held = new Set<bigint>();

  /** Notes that are free to spend now. */
  get ready(): OwnedNote[] {
    return this.found.filter((n) => n.nullifier !== null && !this.spent.has(n.nullifier) && !this.held.has(n.nullifier));
  }

  isSpent(nullifier: bigint): boolean {
    return this.spent.has(nullifier);
  }

  readyBalance(asset: Hex): bigint {
    return this.ready.filter((n) => BigInt(n.asset) === BigInt(asset)).reduce((s, n) => s + n.amount, 0n);
  }

  /** Every note ever received, spent or not. */
  get history(): (OwnedNote & { spent: boolean })[] {
    return this.found.map((n) => ({ ...n, spent: n.nullifier !== null && this.spent.has(n.nullifier) }));
  }

  balance(asset: Hex): bigint {
    return this.notes.filter((n) => BigInt(n.asset) === BigInt(asset)).reduce((s, n) => s + n.amount, 0n);
  }

  sync(): Promise<void> {
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  /** True when the contract knows the root we computed. A lying or lagging RPC fails this. */
  async verified(): Promise<boolean> {
    return this.client.readContract({ address: this.pool, abi: poolAbi, functionName: 'knownRoot', args: [this.tree.root] });
  }

  private async load(): Promise<void> {
    this.loaded = true;
    const box = await this.store?.get(this.slot).catch(() => undefined);
    if (!box) return;
    try {
      const c = JSON.parse(openCache(box, this.keys.view));
      const tree = new Tree();
      tree.append(c.leaves.map(big));
      const known = await this.client.readContract({ address: this.pool, abi: poolAbi, functionName: 'knownRoot', args: [tree.root] });
      if (!known) return; // another chain at the same address, or old data
      this.tree.append([...tree.leaves]);
      this.spent = new Set(c.spent.map(big));
      this.movements.push(...c.movements.map((m: any) => ({ ...m, amount: BigInt(m.amount), fee: BigInt(m.fee) })));
      this.found = c.found.map((n: any) => ({
        ...n, amount: big(n.amount), owner: big(n.owner), blinding: big(n.blinding),
        nullifier: this.keys.spend === undefined ? null : nullifier(this.keys.spend, this.tree.leaves[n.index], n.index),
      }));
      this.next = BigInt(c.next);
    } catch { /* unreadable cache: read the chain again */ }
  }

  private async save(): Promise<void> {
    if (!this.store || this.tree.leaves.length === this.savedAt) return;
    this.savedAt = this.tree.leaves.length;
    const text = pack({
      next: this.next.toString(), leaves: this.tree.leaves, spent: [...this.spent],
      movements: this.movements.map((m) => ({ ...m, amount: m.amount.toString(), fee: m.fee.toString() })),
      found: this.found.map(({ nullifier: _, ...n }) => n),
    });
    await this.store.set(this.slot, sealCache(text, this.keys.view)).catch(() => {});
  }

  private async run(): Promise<void> {
    if (!this.loaded) await this.load();
    const head = await this.client.getBlockNumber({ cacheTime: 0 });
    for await (const { logs, to } of this.reader.read(this.next, head)) {
      const leaves: bigint[] = [];
      let work = 0;
      for (const log of logs) {
        if (log.eventName === 'NoteSpent') this.spent.add(log.args.nullifier);
        else if (log.eventName === 'Moved') this.movements.push({ asset: log.args.asset, amount: log.args.amount, fee: log.args.fee, tx: log.transactionHash });
        else {
          const index = this.tree.leaves.length + leaves.length;
          if (Number(log.args.index) !== index) throw new Error('The RPC skipped a note. Try again or use another RPC.');
          leaves.push(log.args.commitment);
          const note = openNote(fromHex(log.args.note), log.args.commitment, this.keys);
          if (note && note.amount > 0n) {
            this.found.push({
              ...note, index, block: Number(log.blockNumber), tx: log.transactionHash,
              nullifier: this.keys.spend === undefined ? null : nullifier(this.keys.spend, log.args.commitment, index),
            });
          }
          if (++work % 20 === 0) await new Promise((r) => setTimeout(r)); // keep the page responsive
        }
      }
      this.tree.append(leaves);
      this.next = to + 1n;
    }
    await this.save();
  }
}
