import {
  createWalletClient, encodeAbiParameters, encodeFunctionData, encodePacked, erc20Abi, isAddress, parseAbi, parseAbiParameters, parseEventLogs,
  type Address, type Chain, type PublicClient, type Transport,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { poolAbi } from './abi.ts';
import { ETH, openCache, sealCache, toBytes, toHex, type Hex, type Keys } from './crypto.ts';
import { RelayerRefused } from './relay.ts';
import type { Scanner, Store } from './scan.ts';
import { buildTransaction, type Artifacts } from './transact.ts';

/**
 * The pool holds ETH and USDG but cannot trade. A swap therefore leaves the pool to an address that is used once,
 * trades on Uniswap v3 from there, and goes back in. The chain shows the trade. It does not show whose it is.
 */
export type Side = 'ETH' | 'USDG';
export const other = (a: Side): Side => (a === 'ETH' ? 'USDG' : 'ETH');

interface Dex { router: Address; quoter: Address; weth: Address }
/** From https://developers.uniswap.org/docs/protocols/v3/deployments/v3-robinhood-chain-deployments, compared with the chain. */
const DEX: Record<number, Dex> = {
  4663: { router: '0xCaf681a66D020601342297493863E78C959E5cb2', quoter: '0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7', weth: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73' },
};
export const canSwap = (chainId: number) => chainId in DEX;
const FEES = [100, 500, 3000];
/** SwapRouter02's word for "keep it in the router until the next call". */
const ROUTER_ITSELF = '0x0000000000000000000000000000000000000002';

const quoterAbi = parseAbi(['function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) p) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 ticks, uint256 gas)']);
const routerAbi = parseAbi([
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) p) payable returns (uint256)',
  'function unwrapWETH9(uint256 amountMinimum, address recipient) payable',
  'function multicall(uint256 deadline, bytes[] data) payable returns (bytes[])',
]);

/** $HOLLOW trades on Uniswap v4 only. The quote covers whatever the hook of its pool takes. */
export const HOLLOW: Address = '0xEE3a7A579A06AF195322eCC769d6AcDb27e684c8';
const V4: Record<number, { router: Address; quoter: Address }> = {
  4663: { router: '0x8876789976dEcBfCbBbe364623C63652db8C0904', quoter: '0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94' },
};
const HOLLOW_POOL = { currency0: ETH, currency1: HOLLOW, fee: 0, tickSpacing: 200, hooks: '0xB496109611aAFb4F4B3792fff19F7bc80e5D65Cc' } as const;
const v4Quoter = parseAbi(['struct Key { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }', 'function quoteExactInputSingle((Key poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) p) returns (uint256 amountOut, uint256 gasEstimate)']);
const universalAbi = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']);
const V4_SWAP = '0x10';
const V4_ACTIONS = [0x06, 0x0c, 0x0e] as const; // swap one pool, exact input; pay in; take everything out

/** Kept on this device, encrypted. The money itself can be found again from the 24 words alone. */
export interface Swap {
  i: number;
  from: Side;
  /** Set when this buys $HOLLOW. It goes to this address, because the pool cannot hold it. */
  buy?: Address;
  /** What leaves the pool, in base units. For ETH this includes network fees. */
  amount: string;
  minOut: string;
  at: number;
  /** Nullifiers of the two withdrawals: the money, and ETH for network fees when the money is USDG. */
  main?: string[];
  gas?: string[];
  /** When the last withdrawal was handed to the relayer. */
  asked?: number;
  /** The note that brings the money back in, written down before it is sent. */
  note?: string;
  goal?: 'swapped' | 'returned';
  got?: string;
  /** Rebuilt by `search`, so how the money got there is unknown. */
  found?: boolean;
  end?: 'swapped' | 'returned' | 'sent' | 'bought';
}
export type Step = 'gas' | 'leave' | 'arriving' | 'trade' | 'enter' | 'over';
export interface Quote { out: bigint; fee: number; reserve: bigint; trade: bigint }

export interface SwapEnv {
  client: PublicClient; chain: Chain; transport: Transport; pool: Hex; token: Hex; keys: Keys; scan: Scanner; store: Store; artifacts: Artifacts;
  /** Takes money out of the pool through a relayer. Calls `before` with the nullifiers right before it is handed over. */
  leave: (from: Side, amount: bigint, to: Address, before: (nullifiers: string[]) => Promise<void>) => Promise<unknown>;
}

const GAS = 2_500_000n; // approve, trade and deposit measure about 2 million together
const GONE = 200; // how many one-time addresses a search looks at, at most

export class Swapper {
  list: Swap[] = [];
  /** Never goes down, so an address is not used twice after the list is cleared. */
  private next = 0;
  private readonly slot: string;
  private readonly dex: Dex | undefined;

  constructor(private env: SwapEnv) {
    this.slot = `swaps:${env.pool.toLowerCase()}:${env.keys.owner.toString(36)}`;
    this.dex = DEX[env.chain.id];
  }

  async load(): Promise<void> {
    const box = await this.env.store.get(this.slot).catch(() => undefined);
    try { if (box) ({ list: this.list, next: this.next } = JSON.parse(openCache(box, this.env.keys.view))); } catch { this.list = []; }
  }

  private async save(s: Swap): Promise<void> {
    this.list = this.list.some((x) => x.i === s.i) ? this.list.map((x) => (x.i === s.i ? s : x)) : [s, ...this.list];
    this.next = Math.max(this.next, s.i + 1);
    await this.write();
  }
  private write = () => this.env.store.set(this.slot, sealCache(JSON.stringify({ list: this.list, next: this.next }), this.env.keys.view));

  private find(i: number): Swap {
    const s = this.list.find((x) => x.i === i);
    if (!s) throw new Error('There is no such swap.');
    return s;
  }

  /** Takes a swap off the list. Refused while its money is outside the pool. */
  forget(i: number): Promise<void> {
    return this.alone(i, async () => {
      if (!['over', 'gas', 'leave'].includes(await this.step(this.find(i)))) throw new Error('This swap still holds money.');
      this.list = this.list.filter((x) => x.i !== i);
      await this.write();
    });
  }

  private account = (i: number) =>
    privateKeyToAccount(toHex(hkdf(sha256, toBytes(this.env.keys.spend, 32), undefined, new TextEncoder().encode(`hollowoak/swap/v1/${this.env.pool.toLowerCase()}/${i}`), 32)));
  address = (i: number): Address => this.account(i).address;

  private assetOf = (a: Side): Hex => (a === 'ETH' ? ETH : this.env.token);
  private onDex = (a: Side): Hex => (a === 'ETH' ? this.dex!.weth : this.env.token);

  private async holds(who: Address) {
    const c = this.env.client;
    const [eth, usdg, nonce, pending] = await Promise.all([
      c.getBalance({ address: who }), c.readContract({ address: this.env.token, abi: erc20Abi, functionName: 'balanceOf', args: [who] }),
      c.getTransactionCount({ address: who }), c.getTransactionCount({ address: who, blockTag: 'pending' }),
    ]);
    return { eth, usdg, nonce, moving: pending > nonce };
  }

  /** ETH kept back for the network fees of the one-time address. Twice what it should need. */
  private reserve = async () => (await this.env.client.getGasPrice()) * GAS * 2n;

  private async price(from: Side, trade: bigint): Promise<{ out: bigint; fee: number }> {
    if (!this.dex) throw new Error('There is no exchange on this network.');
    const all = await Promise.all(FEES.map((fee) => this.env.client.simulateContract({
      address: this.dex!.quoter, abi: quoterAbi, functionName: 'quoteExactInputSingle',
      args: [{ tokenIn: this.onDex(from), tokenOut: this.onDex(other(from)), amountIn: trade, fee, sqrtPriceLimitX96: 0n }],
    }).then((r) => ({ out: r.result[0], fee }), () => null)));
    const best = all.filter((x) => x !== null).sort((a, b) => (a.out > b.out ? -1 : 1))[0];
    if (!best || best.out === 0n) throw new Error('The exchange gives no price right now. Try again in a minute.');
    return best;
  }

  /** What `amount` would bring, network fees taken off. */
  async quote(from: Side, amount: bigint): Promise<Quote> {
    const reserve = await this.reserve();
    const trade = from === 'ETH' ? amount - reserve : amount;
    if (trade <= 0n) throw new Error('This amount is smaller than the network fees.');
    return { ...(await this.price(from, trade)), reserve, trade };
  }

  private async priceHollow(trade: bigint): Promise<bigint> {
    const dex = V4[this.env.chain.id];
    if (!dex) throw new Error('$HOLLOW does not trade on this network.');
    const r = await this.env.client.simulateContract({
      address: dex.quoter, abi: v4Quoter, functionName: 'quoteExactInputSingle', args: [{ poolKey: HOLLOW_POOL, zeroForOne: true, exactAmount: trade, hookData: '0x' }],
    }).catch(() => null);
    if (!r?.result[0]) throw new Error('The exchange gives no $HOLLOW price right now. Try again in a minute.');
    return r.result[0];
  }

  /** How much $HOLLOW an amount of private ETH buys. `impact` is how much worse than a tiny trade, in percent. */
  async quoteHollow(amount: bigint): Promise<{ out: bigint; reserve: bigint; impact: number }> {
    const reserve = await this.reserve();
    const trade = amount - reserve;
    if (trade <= 0n) throw new Error('This amount is smaller than the network fees.');
    const tiny = trade / 1000n || 1n;
    const [out, small] = await Promise.all([this.priceHollow(trade), this.priceHollow(tiny)]);
    return { out, reserve, impact: Math.max(0, (1 - Number(out) / Number(trade) / (Number(small) / Number(tiny))) * 100) };
  }

  /** The pool must be able to take the result back before anything leaves. */
  private async room(asset: Side, amount: bigint): Promise<void> {
    const at = { address: this.env.pool, abi: poolAbi } as const;
    const c = this.env.client;
    const [held, cap, until] = await Promise.all([
      c.readContract({ ...at, functionName: 'held', args: [this.assetOf(asset)] }),
      c.readContract({ ...at, functionName: asset === 'ETH' ? 'ethCap' : 'tokenCap' }), c.readContract({ ...at, functionName: 'depositsUntil' }),
    ]);
    if (Date.now() / 1000 > Number(until) - 3600) throw new Error('This pool no longer takes deposits, so a swap could not come back in.');
    if (held + amount > cap) throw new Error(`The pool has no room for that much ${asset}. Try a smaller amount.`);
  }

  /** Writes a new swap down. Nothing moves until `run`. */
  async start(from: Side, amount: bigint, minOut: bigint, buy?: Address): Promise<Swap> {
    if (minOut <= 0n) throw new Error('A swap needs a lowest price.');
    if (buy) {
      if (from !== 'ETH') throw new Error('$HOLLOW is bought with ETH.');
      if (!isAddress(buy) || [0n, BigInt(HOLLOW), BigInt(this.env.pool)].includes(BigInt(buy))) throw new Error('$HOLLOW needs a normal address of yours. Sent there, it would be lost.');
    } else await this.room(other(from), minOut * 102n / 100n);
    let i = this.next;
    // Words that were used on another device may have used this address already.
    for (;; i++) {
      const h = await this.holds(this.address(i));
      if (!h.nonce && !h.eth && !h.usdg && !h.moving) break;
      if (i > GONE) throw new Error('No unused address found.');
    }
    const s: Swap = { i, from, ...(buy && { buy }), amount: amount.toString(), minOut: minOut.toString(), at: Math.floor(Date.now() / 1000) };
    await this.save(s);
    return s;
  }

  private gone = (nullifiers?: string[]) => !!nullifiers?.some((n) => this.env.scan.isSpent(BigInt(n)));

  /** Reads from the chain where a swap is, so it does not matter where it was cut off. */
  async step(s: Swap): Promise<Step> {
    if (s.end) return 'over';
    await this.env.scan.sync();
    if (s.note && this.env.scan.tree.leaves.includes(BigInt(s.note))) return 'over';
    if (!s.found) {
      // No answer for two minutes means the relayer never sent it. The same notes are picked again, so only one can land.
      const late = !s.asked || Date.now() / 1000 > s.asked + 120;
      if (s.from === 'USDG' && !this.gone(s.gas)) return s.gas && !late ? 'arriving' : 'gas';
      if (!this.gone(s.main)) return s.main && !late ? 'arriving' : 'leave';
    }
    const h = await this.holds(this.address(s.i));
    if (h.moving) return 'arriving';
    if (s.buy) return h.eth >= BigInt(s.amount) / 2n ? 'trade' : h.nonce > 0 ? 'over' : 'arriving';
    const [mine, theirs] = s.from === 'ETH' ? [h.eth, h.usdg] : [h.usdg, h.eth];
    // Half is far from both a small gift by a stranger and a full trade, so neither can confuse this.
    if (h.nonce > 0 && theirs >= BigInt(s.minOut) / 2n) return 'enter';
    return mine >= BigInt(s.amount) / 2n ? 'trade' : 'arriving';
  }

  private wallet = (i: number) => createWalletClient({ account: this.account(i), chain: this.env.chain, transport: this.env.transport });

  private async done(hash: Hex) {
    const r = await this.env.client.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error('A transaction failed on the chain. The money is still at the one-time address.');
    return r;
  }

  private async approve(i: number, spender: Address, amount: bigint) {
    const w = this.wallet(i);
    const allowed = await this.env.client.readContract({ address: this.env.token, abi: erc20Abi, functionName: 'allowance', args: [w.account.address, spender] });
    if (allowed < amount) await this.done(await w.writeContract({ address: this.env.token, abi: erc20Abi, functionName: 'approve', args: [spender, amount] }));
  }

  private async buyHollow(s: Swap): Promise<Swap> {
    const w = this.wallet(s.i);
    const me = w.account.address;
    const value = (await this.holds(me)).eth - await this.reserve();
    if (value <= 0n) throw new Error('Network fees went up too much for this amount. Put it back, or wait.');
    const minOut = BigInt(s.minOut);
    const out = await this.priceHollow(value);
    if (out < minOut) throw new PriceMoved(out);
    const input = encodeAbiParameters(parseAbiParameters('bytes, bytes[]'), [encodePacked(['uint8', 'uint8', 'uint8'], [...V4_ACTIONS]), [
      encodeAbiParameters(parseAbiParameters(['Swap p', 'struct Swap { Key poolKey; bool zeroForOne; uint128 amountIn; uint128 amountOutMinimum; uint256 minHopPriceX36; bytes hookData; }', 'struct Key { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }']),
        [{ poolKey: HOLLOW_POOL, zeroForOne: true, amountIn: value, amountOutMinimum: minOut, minHopPriceX36: 0n, hookData: '0x' }]),
      encodeAbiParameters(parseAbiParameters('address, uint256'), [ETH, value]),
      encodeAbiParameters(parseAbiParameters('address, address, uint256'), [HOLLOW, s.buy!, 0n]),
    ]]);
    const { request } = await this.env.client.simulateContract({
      account: w.account, address: V4[this.env.chain.id].router, abi: universalAbi, functionName: 'execute', args: [V4_SWAP, [input], BigInt(Math.floor(Date.now() / 1000) + 600)], value,
    });
    const r = await this.done(await w.writeContract(request as never));
    const got = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: r.logs }).filter((l) => BigInt(l.address) === BigInt(HOLLOW) && BigInt(l.args.to) === BigInt(s.buy!)).reduce((t, l) => t + l.args.value, 0n);
    await this.save({ ...this.find(s.i), end: 'bought', got: got.toString() });
    // What was kept for fees follows, so the new address can pay for its first transaction. Losing this step loses cents.
    await this.empty(s.i, s.buy!).catch(() => {});
    return this.find(s.i);
  }

  private async empty(i: number, to: Address) {
    const w = this.wallet(i);
    const eth = await this.env.client.getBalance({ address: w.account.address });
    const spare = (await this.env.client.getGasPrice()) * 200_000n;
    if (eth > spare * 2n) await this.done(await w.sendTransaction({ to, value: eth - spare }));
  }

  private async trade(s: Swap) {
    const w = this.wallet(s.i);
    const me = w.account.address;
    const h = await this.holds(me);
    const amountIn = s.from === 'ETH' ? h.eth - await this.reserve() : h.usdg;
    if (amountIn <= 0n) throw new Error('Network fees went up too much for this amount. Put it back, or wait.');
    const minOut = BigInt(s.minOut);
    const { out, fee } = await this.price(s.from, amountIn);
    if (out < minOut) throw new PriceMoved(out);
    if (s.from === 'USDG') await this.approve(s.i, this.dex!.router, amountIn);
    const swap = encodeFunctionData({ abi: routerAbi, functionName: 'exactInputSingle', args: [{
      tokenIn: this.onDex(s.from), tokenOut: this.onDex(other(s.from)), fee, recipient: s.from === 'ETH' ? me : ROUTER_ITSELF, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n,
    }] });
    const calls = s.from === 'ETH' ? [swap] : [swap, encodeFunctionData({ abi: routerAbi, functionName: 'unwrapWETH9', args: [minOut, me] })];
    const { request } = await this.env.client.simulateContract({
      account: w.account, address: this.dex!.router, abi: routerAbi, functionName: 'multicall',
      args: [BigInt(Math.floor(Date.now() / 1000) + 600), calls], value: s.from === 'ETH' ? amountIn : 0n,
    });
    await this.done(await w.writeContract(request as never));
  }

  /** Puts everything of one kind that the one-time address holds into the private balance. */
  private async enter(i: number, a: Side, goal: 'swapped' | 'returned'): Promise<Swap> {
    const { pool, scan, client } = this.env;
    const w = this.wallet(i);
    const h = await this.holds(w.account.address);
    const amount = a === 'ETH' ? h.eth - await this.reserve() * 3n / 4n : h.usdg;
    if (amount <= 0n) throw new Error('There is nothing left to put in.');
    if (a === 'USDG') await this.approve(i, pool, amount);
    await scan.sync();
    const tx = await buildTransaction({ chainId: this.env.chain.id, pool, keys: this.env.keys, tree: scan.tree, asset: this.assetOf(a), inputs: [], deposit: amount }, this.env.artifacts);
    const { request } = await client.simulateContract({
      account: w.account, address: pool, abi: poolAbi, functionName: 'transact', args: [tx.proof, tx.ext], value: a === 'ETH' ? amount : 0n,
    });
    await this.save({ ...this.find(i), note: tx.proof.commitments[tx.notes.findIndex((n) => n.amount === amount)].toString(), goal, got: amount.toString() });
    await this.done(await w.writeContract(request as never));
    await scan.sync();
    await this.save({ ...this.find(i), end: goal });
    return this.find(i);
  }

  private busy = new Set<number>();
  /** True while this app is working on it. */
  moving = (i: number) => this.busy.has(i);
  /** Swaps whose money may be outside the pool. */
  get open(): Swap[] { return this.list.filter((s) => !s.end); }
  private async alone<T>(i: number, job: () => Promise<T>): Promise<T> {
    if (this.busy.has(i)) throw new Error('This swap is already moving.');
    this.busy.add(i);
    try { return await job(); } finally { this.busy.delete(i); }
  }

  private async take(s: Swap, what: 'gas' | 'main', a: Side, amount: bigint) {
    try {
      await this.env.leave(a, amount, this.address(s.i), (n) => this.save({ ...s, [what]: n, asked: Math.floor(Date.now() / 1000) }));
    } catch (e) {
      if (e instanceof RelayerRefused) await this.save({ ...s, [what]: undefined });
      throw e;
    }
  }

  /** Carries a swap to its end from wherever it is. Safe to call again after any error. */
  run(i: number, say: (step: Step) => void = () => {}): Promise<Swap> {
    return this.alone(i, async () => {
      for (let waits = 0; ;) {
        const s = this.find(i);
        const step = await this.step(s);
        say(step);
        if (step === 'over') {
          if (!s.end) await this.save({ ...s, end: s.goal ?? (s.buy ? 'bought' : 'swapped') });
          return this.find(i);
        }
        if (step === 'gas') await this.take(s, 'gas', 'ETH', await this.reserve());
        else if (step === 'leave') await this.take(s, 'main', s.from, BigInt(s.amount));
        else if (step === 'trade' && s.buy) return this.buyHollow(s);
        else if (step === 'trade') await this.trade(s);
        else if (step === 'enter') return this.enter(i, other(s.from), 'swapped');
        else {
          if (++waits > 30) throw new Error('The chain does not show the last step yet. Nothing is lost. Press Continue in a minute.');
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    });
  }

  /** Accepts a new lowest price after the market moved. */
  async reprice(i: number, slippage: bigint): Promise<bigint> {
    const s = this.find(i);
    const h = await this.holds(this.address(i));
    const trade = s.from === 'ETH' ? h.eth - await this.reserve() : h.usdg;
    const out = s.buy ? await this.priceHollow(trade) : (await this.price(s.from, trade)).out;
    const minOut = out * (10_000n - slippage) / 10_000n;
    await this.save({ ...s, minOut: minOut.toString() });
    return minOut;
  }

  /** Gives up the trade: what left the pool goes back in, unswapped. */
  back(i: number): Promise<Swap> {
    return this.alone(i, async () => {
      const s = this.find(i);
      const step = await this.step(s);
      if (step !== 'trade') throw new Error(step === 'enter' || step === 'over' ? 'The trade already happened. Press Continue.' : 'The chain does not show the money there yet. Try again in a minute.');
      return this.enter(i, s.from, 'returned');
    });
  }

  /** The way out when the pool takes no deposit: everything goes to a normal address, in public. */
  sendOut(i: number, to: Address): Promise<void> {
    return this.alone(i, async () => {
      const w = this.wallet(i);
      const s = this.find(i);
      const h = await this.holds(w.account.address);
      if (h.usdg > 0n) await this.done(await w.writeContract({ address: this.env.token, abi: erc20Abi, functionName: 'transfer', args: [to, h.usdg] }));
      await this.empty(i, to);
      await this.save({ ...s, end: 'sent' });
    });
  }

  /**
   * For a device that has only the 24 words: looks for one-time addresses that still hold money and lists them.
   * The RPC sees these addresses asked for together, so this runs only when asked.
   */
  async search(): Promise<number> {
    await this.env.scan.sync();
    let found = 0;
    const small = await this.reserve();
    for (let i = 0, empty = 0; empty < 5 && i < GONE; i++) {
      if (this.list.some((x) => x.i === i)) { empty = 0; continue; }
      const h = await this.holds(this.address(i));
      if (!h.nonce && !h.eth && !h.usdg) { empty++; continue; }
      empty = 0;
      if (h.usdg < 10_000n && h.eth <= small * 2n) continue;
      const from: Side = h.usdg >= 10_000n ? 'USDG' : 'ETH';
      const mine = from === 'USDG' ? h.usdg : h.eth;
      // It waits as "trade" with a price nobody can meet: the owner accepts a real one, or puts it back.
      await this.save({ i, from, amount: mine.toString(), minOut: (1n << 100n).toString(), at: Math.floor(Date.now() / 1000), found: true });
      found++;
    }
    return found;
  }
}

export class PriceMoved extends Error {
  constructor(readonly out: bigint) { super('The price moved below your limit. The money waits at the one-time address. Accept the new price, or put it back.'); }
}
