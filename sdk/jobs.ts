import { nullifier, openCache, sealCache, type Hex, type Keys } from './crypto.ts';
import { RelayerRefused, cancelJob, findRelayer, jobState, newTicket, sendLater, type JobState, type RelayerInfo } from './relay.ts';
import type { Scanner, Store } from './scan.ts';
import type { ExtData, OwnedNote, PoolProof } from './transact.ts';

/** A payment the relayer sends later. Kept on this device only, encrypted. */
export interface Job {
  ticket: Hex;
  relayer: string;
  at: number;
  kind: 'pay' | 'withdraw';
  asset: Hex;
  amount: string;
  to: string;
  nullifiers: string[];
}

export class JobBook {
  list: Job[] = [];
  private readonly slot: string;

  constructor(private store: Store, pool: Hex, private keys: Keys) {
    this.slot = `jobs:${pool.toLowerCase()}:${keys.owner.toString(36)}`;
  }

  async load(scan: Scanner): Promise<void> {
    const box = await this.store.get(this.slot).catch(() => undefined);
    try { this.list = box ? JSON.parse(openCache(box, this.keys.view)) : []; } catch { this.list = []; }
    this.hold(scan);
  }

  /** Hands a finished proof to the relayer. Written down first, so a lost answer cannot lead to paying twice. */
  async schedule(relayer: RelayerInfo, tx: { proof: PoolProof; ext: ExtData }, job: Pick<Job, 'at' | 'kind' | 'asset' | 'amount' | 'to'>, inputs: OwnedNote[], scan: Scanner): Promise<void> {
    if (job.at - Date.now() / 1000 > relayer.maxDelay) throw new Error('That is too far ahead for this relayer.');
    const ticket = newTicket();
    const nullifiers = inputs.map((n) => nullifier(this.keys.spend, scan.tree.leaves[n.index], n.index).toString());
    this.list = [...this.list, { ...job, ticket, relayer: relayer.url, nullifiers }];
    await this.save(scan);
    try {
      await sendLater(relayer, tx, job.at, ticket);
    } catch (e) {
      if (!(e instanceof RelayerRefused)) throw new Error('The relayer did not confirm. The payment may still leave. Look under waiting payments, and cancel it there before you try again.');
      await this.remove(ticket, scan);
      throw e;
    }
  }

  status = async (job: Job, pool: { chainId: number; pool: string }): Promise<JobState | null> =>
    findRelayer([job.relayer], pool).then((r) => jobState(r, job.ticket)).catch((e) => (e instanceof RelayerRefused && /does not know/.test(e.message) ? { state: 'failed' as const, at: job.at, error: e.message } : null));

  /** Frees the notes only when the relayer says the payment will not leave. */
  async cancel(job: Job, pool: { chainId: number; pool: string }, scan: Scanner): Promise<JobState['state']> {
    const relayer = await findRelayer([job.relayer], pool);
    const s = await cancelJob(relayer, job.ticket).catch((e) => { if (e instanceof RelayerRefused && /does not know/.test(e.message)) return { state: 'cancelled' as const }; throw e; });
    if (s.state === 'cancelled' || s.state === 'failed') await this.remove(job.ticket, scan);
    return s.state;
  }

  async remove(ticket: Hex, scan: Scanner): Promise<void> {
    this.list = this.list.filter((j) => j.ticket !== ticket);
    await this.save(scan);
  }

  /**
   * The chain is the judge: once its notes are spent, a payment is over. A relayer gives up one day after the due
   * time, so after two days the notes are free even if it never answers again.
   */
  isOver = (job: Job, scan: Scanner) => Date.now() / 1000 > job.at + 2 * 86_400 || job.nullifiers.some((n) => scan.isSpent(BigInt(n)));

  private hold(scan: Scanner) {
    scan.held = new Set(this.list.flatMap((j) => j.nullifiers.map(BigInt)));
  }

  private async save(scan: Scanner) {
    this.hold(scan);
    await this.store.set(this.slot, sealCache(JSON.stringify(this.list), this.keys.view));
  }
}
