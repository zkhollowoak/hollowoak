import {
  createPublicClient, createWalletClient, defineChain, erc20Abi, formatUnits, http, isAddress, parseUnits,
  type Address, type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { poolAbi } from './abi.ts';
import { ETH, decodeCode, decodeGift, encodeCode, encodeGift, fromHex, keysFromPhrase, newGiftSecret, toHex, type Hex, type Keys } from './crypto.ts';
import { GiftBook, giftKeys, takeAll, type GiftState, type SentGift } from './gifts.ts';
import { JobBook, type Job } from './jobs.ts';
import { RelayerRefused, findRelayer, pickTime, sendRelayed, type JobState, type RelayerInfo } from './relay.ts';
import { Scanner, type Store } from './scan.ts';
import { ProofBook, checkFunds, decodeFunds, fundsAsset, proveFunds, type FundsVerdict, type MadeProof } from './funds.ts';
import { readSealedText, seal, sealedText, unseal, type Opened } from './seal.ts';
import { Swapper, type Swap, type Step } from './swap.ts';
import { buildTransaction, chooseNotes, type OwnedNote, type Artifacts, type Request } from './transact.ts';

export type Asset = 'ETH' | 'USDG';
const DECIMALS = { ETH: 18, USDG: 6 };

export interface PoolInfo { chainId: number; rpc: string; pool: Address; token: Address; block: number; relayers: string[] }

export interface Options {
  deployment: PoolInfo;
  /** The 24 words of a Hollowoak balance. Never the phrase of a normal wallet. */
  phrase: string;
  artifacts: Artifacts;
  rpc?: string;
  relayers?: string[];
  /** A funded wallet, only needed for deposits and for sending without a relayer. */
  walletKey?: Hex;
  store?: Store;
  /** Refuses a relayer that asks for more than this. Defaults: 1 USDG and 0.0005 ETH. */
  maxFee?: Partial<Record<Asset, string>>;
}

export interface SendOptions {
  /** Seconds to wait before it leaves, at most seven days. The real time is random after that. */
  delay?: number;
  /** Send from `walletKey` instead of the relayer. Shows that wallet on the chain. */
  self?: boolean;
}

/** Headless access to a private balance. Keys and proofs stay in this process. */
export class Hollowoak {
  readonly keys: Keys;
  readonly client: PublicClient;
  readonly scan: Scanner;
  private readonly book: JobBook;
  private readonly giftBook: GiftBook;
  private readonly proofBook: ProofBook;
  /** Private swaps, step by step. `swap` does it all in one call. */
  readonly swapper: Swapper;
  private readonly chain;
  private loaded = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly o: Options) {
    this.keys = keysFromPhrase(o.phrase);
    const rpc = o.rpc || o.deployment.rpc;
    this.chain = defineChain({
      id: o.deployment.chainId, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } },
    });
    this.client = createPublicClient({ chain: this.chain, transport: http(rpc) }) as PublicClient;
    const memory = new Map<string, Uint8Array>();
    const store = o.store ?? { get: async (k) => memory.get(k), set: async (k, v) => void memory.set(k, v) };
    this.scan = new Scanner(this.client, o.deployment.pool, BigInt(o.deployment.block), this.keys, store);
    this.book = new JobBook(store, o.deployment.pool, this.keys);
    this.giftBook = new GiftBook(store, o.deployment.pool, this.keys);
    this.proofBook = new ProofBook(store, o.deployment.pool, this.keys);
    this.swapper = new Swapper({
      client: this.client, chain: this.chain, transport: http(rpc), pool: o.deployment.pool, token: o.deployment.token, keys: this.keys, scan: this.scan, store, artifacts: o.artifacts,
      leave: (a, amount, to, before) => this.spend(a, { withdraw: amount, recipient: to }, to, {}, (tx) => before(tx.proof.nullifiers.map(String))),
    });
  }

  /** Give this to people who want to pay you. */
  get code(): string {
    return encodeCode(this.keys);
  }

  private assetOf = (a: Asset): Hex => (a === 'ETH' ? ETH : this.o.deployment.token);
  parse(amount: string, a: Asset): bigint {
    if (!/^\d+(\.\d+)?$/.test(amount) || (amount.split('.')[1] ?? '').length > DECIMALS[a]) throw new Error(`"${amount}" is not a valid ${a} amount.`);
    const v = parseUnits(amount, DECIMALS[a]);
    if (v === 0n) throw new Error('The amount must be above zero.');
    return v;
  }
  format = (v: bigint, a: Asset) => formatUnits(v, DECIMALS[a]);

  async sync(): Promise<void> {
    await this.scan.sync();
    if (!this.loaded) { await this.book.load(this.scan); await this.giftBook.load(); await this.swapper.load(); await this.proofBook.load(); this.loaded = true; }
    if (!(await this.scan.verified())) throw new Error('The chain does not confirm what the RPC returned. Try again or use another RPC.');
    for (const j of this.book.list) if (this.book.isOver(j, this.scan)) await this.book.remove(j.ticket, this.scan);
  }

  /** `ready` can be spent now. The rest is reserved for payments that leave later. */
  async balance(): Promise<Record<Asset, { total: string; ready: string; notes: number }>> {
    await this.sync();
    const one = (a: Asset) => ({
      total: this.format(this.scan.balance(this.assetOf(a)), a), ready: this.format(this.scan.readyBalance(this.assetOf(a)), a),
      notes: this.scan.notes.filter((n) => BigInt(n.asset) === BigInt(this.assetOf(a))).length,
    });
    return { ETH: one('ETH'), USDG: one('USDG') };
  }

  relayer(): Promise<RelayerInfo> {
    return findRelayer(this.o.relayers?.length ? this.o.relayers : this.o.deployment.relayers, this.o.deployment);
  }

  private wallet() {
    if (!this.o.walletKey) throw new Error('This needs a wallet key.');
    return createWalletClient({ account: privateKeyToAccount(this.o.walletKey), chain: this.chain, transport: http(this.o.rpc || this.o.deployment.rpc) });
  }

  /** One action at a time, so two calls never pick the same note. */
  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => {});
    return next;
  }

  private async done(hash: Hex): Promise<Hex> {
    const r = await this.client.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error('The transaction failed on chain. Nothing moved.');
    return hash;
  }

  private async sendSelf(tx: Awaited<ReturnType<typeof buildTransaction>>, value = 0n) {
    const w = this.wallet();
    const { request } = await this.client.simulateContract({
      account: w.account, address: this.o.deployment.pool, abi: poolAbi, functionName: 'transact', args: [tx.proof, tx.ext], value,
    });
    return this.done(await w.writeContract(request as never));
  }

  private base = (asset: Hex) => ({ chainId: this.o.deployment.chainId, pool: this.o.deployment.pool, keys: this.keys, tree: this.scan.tree, asset });

  /** Public: shows the wallet, the asset and the amount. */
  deposit(amount: string, a: Asset): Promise<Hex> {
    return this.inTurn(async () => {
      const v = this.parse(amount, a);
      const w = this.wallet();
      if (a === 'USDG') {
        const { token, pool } = this.o.deployment;
        const allowed = await this.client.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [w.account.address, pool] });
        if (allowed < v) await this.done(await w.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [pool, v] }));
      }
      await this.sync();
      const hash = await this.sendSelf(await buildTransaction({ ...this.base(this.assetOf(a)), inputs: [], deposit: v }, this.o.artifacts), a === 'ETH' ? v : 0n);
      await this.sync();
      return hash;
    });
  }

  /** Pays an `oak1` code. Sender, receiver and amount stay hidden. */
  pay(code: string, amount: string, a: Asset, how: SendOptions = {}) {
    const to = decodeCode(code);
    return this.spend(a, { pay: { to, amount: this.parse(amount, a) } }, code, how);
  }

  /** Pays a normal 0x address. The address and the amount become public, where it came from does not. */
  withdraw(to: string, amount: string, a: Asset, how: SendOptions = {}) {
    if (!isAddress(to) || BigInt(to) === 0n) throw new Error('That is not a full 0x address.');
    return this.spend(a, { withdraw: this.parse(amount, a), recipient: to }, to, how);
  }

  /** Joins the two largest notes, because one transaction can spend two at most. */
  merge(a: Asset, how: Pick<SendOptions, 'self'> = {}) {
    return this.spend(a, {}, 'merge', how);
  }

  private async fairRelayer(a: Asset) {
    const relayer = await this.relayer();
    const fee = a === 'ETH' ? relayer.ethFee : relayer.tokenFee;
    const max = this.parse(this.o.maxFee?.[a] ?? (a === 'ETH' ? '0.0005' : '1'), a);
    if (fee > max) throw new Error(`The relayer asks for ${this.format(fee, a)} ${a}. The limit is ${this.format(max, a)}.`);
    return { relayer, fee };
  }

  /**
   * Puts money in a link for someone without a balance. Whoever opens it first takes it. The fee for taking it is
   * added on top. Returns the part after the address: put it behind the app's address.
   */
  async gift(amount: string, a: Asset, memo?: string, how: Pick<SendOptions, 'self'> = {}): Promise<{ link: string; hash?: Hex; fee: string }> {
    const { fee } = await this.fairRelayer(a);
    const secret = newGiftSecret();
    const v = this.parse(amount, a) + fee;
    const r = await this.spend(a, { pay: { to: giftKeys(secret), amount: v } }, 'gift', { self: how.self }, (tx) => this.giftBook.add(secret, tx, { amount, memo }))
      .catch(async (e) => { if (e instanceof RelayerRefused) await this.giftBook.remove(toHex(secret)); throw e; });
    return { link: encodeGift({ secret, memo }), hash: r.hash, fee: r.fee };
  }

  /** Links made with this balance, and whether the money is still in them. */
  async gifts(): Promise<(SentGift & { link: string; state: GiftState })[]> {
    await this.sync();
    return this.giftBook.list.map((g) => ({ ...g, link: encodeGift({ secret: fromHex(g.secret), memo: g.memo }), state: this.giftBook.state(g, this.scan) }));
  }

  /** Takes the money in a link, into this balance or out to a 0x address. Also how you take back your own. */
  async collect(link: string, to?: string, how: Pick<SendOptions, 'self'> = {}): Promise<{ asset: Asset; amount: string; hash: Hex }[]> {
    const g = decodeGift(link);
    if (!g) throw new Error('That is not a link with money in it.');
    if (to !== undefined && (!isAddress(to) || BigInt(to) === 0n)) throw new Error('That is not a full 0x address.');
    return this.inTurn(async () => {
      const relayer = how.self ? null : (await this.fairRelayer('ETH'), await this.fairRelayer('USDG')).relayer;
      const keys = giftKeys(g.secret);
      const got = await takeAll({
        chainId: this.o.deployment.chainId, pool: this.o.deployment.pool, keys, scan: new Scanner(this.client, this.o.deployment.pool, BigInt(this.o.deployment.block), keys),
        artifacts: this.o.artifacts, relayer, to: to ?? this.keys, send: (tx) => (relayer ? sendRelayed(relayer, tx) : this.sendSelf(tx)),
      });
      await this.sync();
      return got.map((x) => { const a: Asset = BigInt(x.asset) === 0n ? 'ETH' : 'USDG'; return { asset: a, amount: this.format(x.amount, a), hash: x.hash }; });
    });
  }

  /** What a swap would bring now, after network and exchange fees. The relayer's fee comes on top of `amount`. */
  async quote(amount: string, from: Asset): Promise<{ gives: string; asset: Asset }> {
    const to: Asset = from === 'ETH' ? 'USDG' : 'ETH';
    return { gives: this.format((await this.swapper.quote(from, this.parse(amount, from))).out, to), asset: to };
  }

  /** ETH to USDG or back, on Uniswap from an address used once. `slippage` in percent, 0.5 by default. */
  async swap(amount: string, from: Asset, slippage = 0.5, say?: (step: Step) => void): Promise<Swap> {
    const v = this.parse(amount, from);
    if (!(slippage > 0 && slippage <= 5)) throw new Error('Slippage must be above 0 and at most 5 percent.');
    await this.sync();
    if (v > this.scan.readyBalance(this.assetOf(from))) throw new Error('That is more than your ready balance.');
    const { out } = await this.swapper.quote(from, v);
    const s = await this.swapper.start(from, v, out * BigInt(10_000 - Math.round(slippage * 100)) / 10_000n);
    return this.swapper.run(s.i, say);
  }

  /** How much $HOLLOW an amount of private ETH buys now. */
  async quoteHollow(amount: string): Promise<{ gives: string; impactPercent: number }> {
    const q = await this.swapper.quoteHollow(this.parse(amount, 'ETH'));
    return { gives: formatUnits(q.out, 18), impactPercent: Math.round(q.impact * 100) / 100 };
  }

  /** Buys $HOLLOW with private ETH, for a 0x address. The pool cannot hold $HOLLOW, so it does not come back in. */
  async buyHollow(amount: string, to: string, slippage = 3, say?: (step: Step) => void): Promise<Swap> {
    const v = this.parse(amount, 'ETH');
    if (!(slippage > 0 && slippage <= 15)) throw new Error('Slippage must be above 0 and at most 15 percent.');
    await this.sync();
    if (v > this.scan.readyBalance(ETH)) throw new Error('That is more than your ready balance.');
    const { out } = await this.swapper.quoteHollow(v);
    const s = await this.swapper.start('ETH', v, out * BigInt(10_000 - Math.round(slippage * 100)) / 10_000n, to as Hex);
    return this.swapper.run(s.i, say);
  }

  /** Shows that this balance holds at least `amount`, and nothing else. `note` says who it is for. Sends nothing. */
  proveFunds(amount: string, a: Asset, note: string): Promise<string> {
    return this.inTurn(async () => {
      await this.sync();
      const { chainId, pool } = this.o.deployment;
      return (await this.proofBook.add(await proveFunds({ chainId, pool, keys: this.keys, scan: this.scan, asset: this.assetOf(a), min: this.parse(amount, a), note }, this.o.artifacts))).link;
    });
  }

  /** Judges somebody's proof with the deployed contracts. `holds` is about this moment. */
  async checkFunds(link: string): Promise<{ verdict: FundsVerdict; atLeast: string; asset: Asset; note: string }> {
    const p = decodeFunds(link);
    if (!p) throw new Error('This is not a proof of funds.');
    const a = fundsAsset(p);
    return { verdict: await checkFunds(this.client, this.o.deployment, p), atLeast: this.format(p.min, a), asset: a, note: p.note };
  }

  /** Proofs made here. `over` means its notes have moved, so it no longer holds. */
  async proofs(): Promise<(MadeProof & { over: boolean })[]> {
    await this.sync();
    return this.proofBook.list.map((m) => ({ ...m, over: this.proofBook.over(m, this.scan) }));
  }

  /** Moves the notes of a proof to yourself in private, so its reader cannot follow what you do next. */
  async endProof(link: string, how: Pick<SendOptions, 'self'> = {}) {
    await this.sync();
    const m = this.proofBook.list.find((x) => x.link === link);
    if (!m) throw new Error('There is no such proof.');
    const notes = this.proofBook.notes(m, this.scan);
    if (!notes.length || this.proofBook.over(m, this.scan)) throw new Error('The notes of this proof have moved already.');
    return this.spend(BigInt(notes[0].asset) === 0n ? 'ETH' : 'USDG', {}, 'end proof', how, undefined, notes);
  }

  /** Seals a text to a payment code and signs it. Off chain, post-quantum. */
  seal = (code: string, text: string, sign = true) => sealedText(seal(decodeCode(code), new TextEncoder().encode(text), sign ? { sign: this.keys } : {}));
  unseal = (sealed: string | Uint8Array): Opened => unseal(typeof sealed === 'string' ? readSealedText(sealed) : sealed, this.keys);

  private spend(a: Asset, what: Pick<Request, 'pay' | 'withdraw' | 'recipient'>, to: string, how: SendOptions, before?: (tx: Awaited<ReturnType<typeof buildTransaction>>) => Promise<void>, fixed?: OwnedNote[]): Promise<{ hash?: Hex; at?: number; fee: string }> {
    return this.inTurn(async () => {
      const { relayer, fee } = how.self ? { relayer: null, fee: 0n } : await this.fairRelayer(a);
      await this.sync();
      const asset = this.assetOf(a);
      const mine = this.scan.ready.filter((n) => BigInt(n.asset) === BigInt(asset));
      const amount = what.pay?.amount ?? what.withdraw ?? 0n;
      let inputs;
      if (fixed) {
        inputs = fixed;
        if (inputs.reduce((s, n) => s + n.amount, 0n) < fee) throw new Error('These notes are smaller than the fee.');
      } else if (amount) {
        if (amount + fee > this.scan.readyBalance(asset)) throw new Error(`This needs ${this.format(amount + fee, a)} ${a} with the fee. ${this.format(this.scan.readyBalance(asset), a)} is ready.`);
        inputs = chooseNotes(mine, amount + fee);
        if (!inputs) throw new Error('This amount needs more than two notes. Merge first.');
      } else {
        inputs = mine.sort((x, y) => (x.amount > y.amount ? -1 : 1)).slice(0, 2);
        if (inputs.length < 2) throw new Error('There is nothing to merge.');
      }
      const tx = await buildTransaction({ ...this.base(asset), inputs, fee, relayer: relayer?.address, ...what }, this.o.artifacts);
      const paid = this.format(fee, a);
      await before?.(tx);
      if (!relayer) { const hash = await this.sendSelf(tx); await this.sync(); return { hash, fee: paid }; }
      if (how.delay) {
        const at = pickTime(how.delay);
        await this.book.schedule(relayer, tx, { at, kind: what.pay ? 'pay' : 'withdraw', asset, amount: amount.toString(), to }, inputs, this.scan);
        return { at, fee: paid };
      }
      const hash = await sendRelayed(relayer, tx);
      await this.sync();
      return { hash, fee: paid };
    });
  }

  /** Payments that have not left yet, with what the relayer says about them. */
  async waiting(): Promise<(Job & { status: JobState | null })[]> {
    await this.sync();
    return Promise.all(this.book.list.map(async (j) => ({ ...j, status: await this.book.status(j, this.o.deployment) })));
  }

  /**
   * Stops a waiting payment and frees its notes. `force` frees them without asking the relayer, for when it is gone.
   * It could then still send the payment, until you spend the same notes.
   */
  async cancel(ticket: Hex, force = false): Promise<JobState['state']> {
    await this.sync();
    const job = this.book.list.find((j) => j.ticket === ticket);
    if (!job) throw new Error('There is no such waiting payment.');
    if (force) { await this.book.remove(ticket, this.scan); return 'cancelled'; }
    return this.book.cancel(job, this.o.deployment, this.scan);
  }
}
