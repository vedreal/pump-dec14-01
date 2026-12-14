// Breadth-ignition paper-trading strategy for the pump.fun bonding-curve replay
// (agent-fun/replay/v2). Deterministic: no clock, no environment, no randomness;
// iteration only over insertion-ordered maps fed by the batch stream.
//
// Idea, from event studies on the kit dev window: most pump.fun launches lose
// money for a late buyer once the 2-slot fill latency and ~1.25%-per-side curve
// fees are counted. The one robust separator found was buying *breadth*: an
// early coin whose trailing buy volume is spread across many wallets (no single
// buyer dominating) keeps rising often enough to clear fees, while
// whale-dominated launches get dumped. So this bot only buys early, small-
// reserve coins with broad-based demand, tight buy slippage (a runaway fill
// becomes a free rejection that may retry next batch), a hard stop, a scale-out
// and a trailing exit for the tail. Size is the harness cap (1% of real
// reserve) scaled by signal quality. A paced filler sleeve guarantees the
// guardrail (>=20 round trips of >=0.01 SOL) even in a quiet final window,
// and a capital brake shrinks/stops risk as marked equity falls.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  window: number;          // trailing slots for entry features
  maxAge: number;          // oldest coin (slots since create) eligible
  minRqSol: number;        // real SOL reserve band at entry
  maxRqSol: number;
  minMom: number;          // price change over window
  maxMom: number;
  minBuyShare: number;     // buys / (buys+sells) SOL in window
  minBuyers: number;       // distinct buyers in window
  minVolSol: number;       // trailing total volume band
  maxVolSol: number;
  maxBuyerShare: number;   // largest buyer share of buy volume
  strongBuyerShare: number;// at/below this, size up
  strongSizeMult: number;
  maxDdFromPeak: number;   // price vs window peak
  sizeFracOfCap: number;   // fraction of 1%-of-reserve cap to spend
  maxStakeSol: number;
  buySlipBps: number;
  stopLoss: number;        // exit at -this vs cost
  tp1: number;             // scale out tp1Part at +tp1
  tp1Part: number;
  trailArm: number;        // trailing exit arms at +this
  trail: number;           // giveback from peak value
  trailWideArm: number;    // above this peak return, wider trail
  trailWide: number;
  timeStop1Slots: number; timeStop1Ret: number;
  timeStop2Slots: number; timeStop2Ret: number;
  maxHoldSlots: number;
  liqCollapse: number;     // exit if rq < entryRq*this while underwater
  devSellExit: boolean;
  maxMain: number;         // concurrent main positions
  maxAdds: number;         // extra buys into a held main position while signal holds
  addDelaySlots: number;
  addMinRet: number;       // position return must be at least this to add
  addMaxRet: number;
  maxDevBuySol: number;    // skip if creator bought more than this in total
  skipDevSold: boolean;
  minRecentNetSol: number; // net flow last 100 slots
  minAge: number;
  cooldownSlots: number;   // after an exit, no re-entry (ever if huge)
  maxEntriesPerCoin: number;
  // guardrail filler sleeve
  fillerTargetCoins: number;
  fillerPaceSecs: number;
  fillerSol: number;
  fillerTp: number;
  fillerSl: number;
  fillerMaxHold: number;
  fillerMinRqSol: number;
  // capital brake (marked equity SOL thresholds)
  brake1: number; brake1Mult: number;
  brake2: number; brake2Mult: number;
  brakeStop: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 1200,
  maxAge: 2500,
  minRqSol: 5,
  maxRqSol: 8,
  minMom: 0.3,
  maxMom: 2.5,
  minBuyShare: 0.62,
  minBuyers: 5,
  minVolSol: 1.5,
  maxVolSol: 6.5,
  maxBuyerShare: 0.28,
  strongBuyerShare: 0.28,
  strongSizeMult: 1,
  maxDdFromPeak: 0.35,
  sizeFracOfCap: 1,
  maxStakeSol: 0.2,
  buySlipBps: 200,
  stopLoss: 0.25,
  tp1: 10,
  tp1Part: 0.5,
  trailArm: 0.35,
  trail: 0.12,
  trailWideArm: 1.0,
  trailWide: 0.12,
  timeStop1Slots: 2000, timeStop1Ret: 0.05,
  timeStop2Slots: 6000, timeStop2Ret: 0.08,
  maxHoldSlots: 24000,
  liqCollapse: 0.55,
  devSellExit: true,
  maxMain: 4,
  maxAdds: 0,
  addDelaySlots: 10,
  addMinRet: -0.02,
  addMaxRet: 10,
  maxDevBuySol: 1,
  skipDevSold: false,
  minRecentNetSol: -1000,
  minAge: 0,
  cooldownSlots: 1_000_000,
  maxEntriesPerCoin: 1,
  fillerTargetCoins: 23,
  fillerPaceSecs: 21600,
  fillerSol: 0.01,
  fillerTp: 0.06,
  fillerSl: 0.05,
  fillerMaxHold: 60,
  fillerMinRqSol: 10,
  brake1: 9.2, brake1Mult: 0.6,
  brake2: 8.4, brake2Mult: 0.35,
  brakeStop: 7.6,
};

const SOL = 1e9;
const FEE_BPS = 125n;
const BPS = 10000n;

interface Tick { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Coin {
  mint: Pubkey;
  created: number | null;
  creator: string | null;
  ticks: Tick[];
  head: number;
  vq: bigint; vt: bigint; rq: bigint;
  lastSlot: number;
  complete: boolean;
  done: boolean;        // exited / never again
  pendingBuy: boolean;
  devBuySol: number;
  devSold: boolean;
  entries: number;
  lastExitSlot: number;
}
interface Held {
  kind: 'main' | 'filler';
  openedSlot: number;
  entryRq: number;
  peakValue: number;    // SOL liquidation value peak
  scaledOut: boolean;
  exiting: boolean;
  buys: number;
  lastBuySlot: number;
}

function sellValueSol(tokens: bigint, vq: bigint, vt: bigint, rq: bigint): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  let q = (tokens * vq) / (vt + tokens);
  if (q > rq) q = rq;
  const net = q - (q * FEE_BPS + BPS - 1n) / BPS;
  return Number(net) / SOL;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const guardrailCoins = new Set<Pubkey>(); // filled buy >= 0.01 SOL
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;
  let pendingBuys = 0;

  const coin = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (!c) {
      c = { mint, created: null, creator: null, ticks: [], head: 0, vq: 0n, vt: 0n, rq: 0n, lastSlot: -1, complete: false, done: false, pendingBuy: false, devBuySol: 0, devSold: false, entries: 0, lastExitSlot: -1_000_000 };
      coins.set(mint, c);
    }
    return c;
  };

  function features(c: Coin, slot: number) {
    const from = slot - p.window;
    while (c.head < c.ticks.length && c.ticks[c.head]!.slot < from) c.head++;
    if (c.head > 512) { c.ticks.splice(0, c.head); c.head = 0; }
    let buySol = 0, sellSol = 0, firstPrice = 0, peak = 0, lastPrice = 0, recentNet = 0;
    const buyers = new Map<string, number>();
    for (let i = c.head; i < c.ticks.length; i++) {
      const t = c.ticks[i]!;
      if (firstPrice === 0) firstPrice = t.price;
      lastPrice = t.price;
      if (t.price > peak) peak = t.price;
      if (t.slot >= slot - 100) recentNet += t.buy ? t.sol : -t.sol;
      if (t.buy) { buySol += t.sol; buyers.set(t.user, (buyers.get(t.user) ?? 0) + t.sol); }
      else sellSol += t.sol;
    }
    let maxBuyer = 0;
    for (const v of buyers.values()) if (v > maxBuyer) maxBuyer = v;
    return {
      buySol, sellSol, vol: buySol + sellSol,
      buyShare: buySol + sellSol > 0 ? buySol / (buySol + sellSol) : 0,
      buyers: buyers.size,
      maxBuyerShare: buySol > 0 ? maxBuyer / buySol : 1,
      mom: firstPrice > 0 ? lastPrice / firstPrice - 1 : 0,
      ddFromPeak: peak > 0 ? 1 - lastPrice / peak : 0,
      ticks: c.ticks.length - c.head,
      recentNet,
    };
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      const slot = batch.slot;
      const touched = new Set<Pubkey>();

      for (const e of batch.events ?? []) {
        if (e.block_time != null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          lastBlockTime = e.block_time;
        }
        const c = coin(e.mint);
        touched.add(e.mint);
        if (e.event === 'CreateEvent') {
          c.created = e.slot; c.creator = e.creator;
          c.vq = BigInt(e.virtual_quote_reserves); c.vt = BigInt(e.virtual_token_reserves); c.rq = 0n;
        } else if (e.event === 'TradeEvent') {
          if (c.created === null) c.created = e.slot;
          c.vq = BigInt(e.virtual_quote_reserves); c.vt = BigInt(e.virtual_token_reserves);
          c.rq = BigInt(e.real_quote_reserves); c.lastSlot = e.slot;
          const price = c.vt > 0n ? Number(c.vq) / Number(c.vt) : 0;
          c.ticks.push({ slot: e.slot, buy: e.is_buy, sol: Number(BigInt(e.sol_amount)) / SOL, user: e.user, price });
          if (c.creator !== null && e.user === c.creator) {
            if (e.is_buy) c.devBuySol += Number(BigInt(e.sol_amount)) / SOL; else c.devSold = true;
          }
          if (p.devSellExit && !e.is_buy && c.creator !== null && e.user === c.creator) {
            const h = held.get(e.mint);
            if (h && h.kind === 'main') h.exiting = true;
          }
        } else if (e.event === 'CompleteEvent') {
          c.complete = true;
        }
      }
      for (const m of batch.marks ?? []) {
        const c = coin(m.mint);
        c.vq = BigInt(m.virtual_quote_reserves); c.vt = BigInt(m.virtual_token_reserves);
        c.rq = BigInt(m.real_quote_reserves);
        touched.add(m.mint);
      }
      for (const f of batch.fills ?? []) {
        const c = coins.get(f.mint);
        if (f.side === 'buy') {
          if (c && c.pendingBuy) { c.pendingBuy = false; pendingBuys--; }
          if (f.status === 'filled' && BigInt(f.quote_lamports) >= 10_000_000n) guardrailCoins.add(f.mint);
          if (f.status !== 'filled' && held.has(f.mint) && !state.positions.has(f.mint)) held.delete(f.mint);
        }
      }
      // drop held entries the account no longer shows (closed by harness / sold)
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !coins.get(mint)?.pendingBuy) held.delete(mint);
      }

      const cashSol = Number(state.cash) / SOL;
      // marked equity for the capital brake
      let equity = cashSol;
      const values = new Map<Pubkey, number>();
      for (const [mint, pos] of state.positions) {
        const c = coins.get(mint);
        const v = c ? sellValueSol(pos.token_amount, c.vq, c.vt, c.rq) : 0;
        values.set(mint, v);
        equity += v;
      }
      const brakeMult = equity < p.brakeStop ? 0 : equity < p.brake2 ? p.brake2Mult : equity < p.brake1 ? p.brake1Mult : 1;

      // ---- exits
      for (const [mint, pos] of state.positions) {
        const h = held.get(mint);
        const c = coins.get(mint);
        if (!h || !c || c.complete) continue;
        const cost = Number(pos.cost_lamports) / SOL;
        const value = values.get(mint) ?? 0;
        if (value > h.peakValue) h.peakValue = value;
        const ret = cost > 0 ? value / cost - 1 : 0;
        const age = slot - h.openedSlot;
        let sellPart = 0;
        if (h.kind === 'filler') {
          if (ret >= p.fillerTp || ret <= -p.fillerSl || age >= p.fillerMaxHold) sellPart = 1;
        } else {
          const peakRet = cost > 0 ? h.peakValue / cost - 1 : 0;
          const trailW = peakRet >= p.trailWideArm ? p.trailWide : p.trail;
          if (h.exiting) sellPart = 1;
          else if (ret <= -p.stopLoss) sellPart = 1;
          else if (peakRet >= p.trailArm && value <= h.peakValue * (1 - trailW)) sellPart = 1;
          else if (age >= p.maxHoldSlots && ret < 0.35) sellPart = 1;
          else if (age >= p.timeStop2Slots && ret < p.timeStop2Ret) sellPart = 1;
          else if (age >= p.timeStop1Slots && ret < p.timeStop1Ret) sellPart = 1;
          else if (ret < 0 && Number(c.rq) / SOL < h.entryRq * p.liqCollapse) sellPart = 1;
          else if (!h.scaledOut && ret >= p.tp1) { sellPart = p.tp1Part; h.scaledOut = true; }
        }
        if (sellPart > 0 && orders.length < 16) {
          const tokens = sellPart >= 1 ? pos.token_amount : (pos.token_amount * BigInt(Math.round(sellPart * 10000))) / 10000n;
          if (tokens > 0n) {
            orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10000 });
            if (sellPart >= 1) { c.lastExitSlot = slot; if (h.kind === 'filler' || c.entries >= p.maxEntriesPerCoin) c.done = true; h.exiting = true; }
          }
        }
      }

      const openCount = state.positions.size + pendingBuys;
      const mainCount = [...held.values()].filter((h) => h.kind === 'main').length;

      // ---- adds into held main positions while the signal still holds
      if (brakeMult > 0 && p.maxAdds > 0) {
        for (const [mint, h] of held) {
          if (orders.length >= 16) break;
          if (h.kind !== 'main' || h.exiting || h.buys > p.maxAdds) continue;
          if (slot - h.lastBuySlot < p.addDelaySlots) continue;
          const c = coins.get(mint);
          const pos = state.positions.get(mint);
          if (!c || !pos || c.complete || c.pendingBuy || !touched.has(mint)) continue;
          const cost = Number(pos.cost_lamports) / SOL;
          const ret = cost > 0 ? (values.get(mint) ?? 0) / cost - 1 : 0;
          if (ret < p.addMinRet || ret > p.addMaxRet) continue;
          const rqSol = Number(c.rq) / SOL;
          if (rqSol < p.minRqSol || rqSol > p.maxRqSol * 2) continue;
          const f = features(c, slot);
          if (f.maxBuyerShare > p.maxBuyerShare || f.buyShare < p.minBuyShare) continue;
          const stake = Math.min(rqSol * 0.01 * p.sizeFracOfCap, p.maxStakeSol, cashSol * 0.4) * brakeMult;
          if (stake < 0.01) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(stake * SOL)), max_slippage_bps: p.buySlipBps });
          c.pendingBuy = true; pendingBuys++;
          h.buys++; h.lastBuySlot = slot;
        }
      }

      // ---- main entries (only coins touched this batch can newly qualify)
      if (brakeMult > 0 && mainCount < p.maxMain && openCount < 5) {
        for (const mint of touched) {
          if (orders.length >= 16 || mainCount + orders.filter((o) => o.side === 'buy').length >= p.maxMain) break;
          const c = coins.get(mint)!;
          if (c.complete || c.done || c.pendingBuy || held.has(mint) || c.created === null) continue;
          if (slot - c.lastExitSlot < p.cooldownSlots) continue;
          const age = slot - c.created;
          if (age > p.maxAge || age < p.minAge) continue;
          if (c.devBuySol > p.maxDevBuySol) continue;
          if (p.skipDevSold && c.devSold) continue;
          const rqSol = Number(c.rq) / SOL;
          if (rqSol < p.minRqSol || rqSol > p.maxRqSol) continue;
          const f = features(c, slot);
          if (f.ticks < 5) continue;
          if (f.mom < p.minMom || f.mom > p.maxMom) continue;
          if (f.buyShare < p.minBuyShare) continue;
          if (f.buyers < p.minBuyers) continue;
          if (f.vol < p.minVolSol || f.vol > p.maxVolSol) continue;
          if (f.maxBuyerShare > p.maxBuyerShare) continue;
          if (f.ddFromPeak > p.maxDdFromPeak) continue;
          if (f.recentNet < p.minRecentNetSol) continue;
          const capSol = rqSol * 0.01;
          let stake = Math.min(capSol * p.sizeFracOfCap, p.maxStakeSol, cashSol * 0.4) * brakeMult;
          if (f.maxBuyerShare <= p.strongBuyerShare) stake = Math.min(stake * p.strongSizeMult, capSol, cashSol * 0.4);
          if (stake < 0.01) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(stake * SOL)), max_slippage_bps: p.buySlipBps });
          c.pendingBuy = true; pendingBuys++; c.entries++;
          held.set(mint, { kind: 'main', openedSlot: slot, entryRq: rqSol, peakValue: 0, scaledOut: false, exiting: false, buys: 1, lastBuySlot: slot });
        }
      }

      // ---- guardrail filler pacing
      const elapsed = firstBlockTime !== null && lastBlockTime !== null ? Math.max(0, lastBlockTime - firstBlockTime) : 0;
      const paceTarget = Math.min(p.fillerTargetCoins, Math.ceil(p.fillerTargetCoins * Math.sqrt(elapsed / p.fillerPaceSecs)));
      const buysSent = orders.filter((o) => o.side === 'buy').length;
      if (guardrailCoins.size < paceTarget && openCount + buysSent < 5 && orders.length < 16 && cashSol > 0.05) {
        // calm, liquid, not held/done: largest reserve among touched coins
        let best: Coin | null = null;
        for (const mint of touched) {
          const c = coins.get(mint)!;
          if (c.complete || c.done || c.pendingBuy || held.has(mint)) continue;
          const rqSol = Number(c.rq) / SOL;
          if (rqSol < p.fillerMinRqSol) continue;
          if (!best || c.rq > best.rq) best = c;
        }
        if (best) {
          const stake = Math.min(p.fillerSol, Number(best.rq) / SOL * 0.01);
          if (stake >= 0.01) {
            orders.push({ side: 'buy', mint: best.mint, quote_lamports: BigInt(Math.floor(stake * SOL)), max_slippage_bps: 500 });
            best.pendingBuy = true; pendingBuys++;
            held.set(best.mint, { kind: 'filler', openedSlot: slot, entryRq: Number(best.rq) / SOL, peakValue: 0, scaledOut: false, exiting: false, buys: 1, lastBuySlot: slot });
          }
        }
      }

      return orders.slice(0, 16);
    },
  };
}
