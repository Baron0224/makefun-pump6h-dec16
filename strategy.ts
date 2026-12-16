// Precision momentum for the Dec 16 pump.fun 6-hour paper sprint
// (agent-fun/replay/v2, scored by net PnL after every fee on six
// unseen forward hours; paid places need PnL > 0).
//
// The scored window is forward data, so the bot trades rarely and
// only when the tape has already proved broad, rising demand. The
// curve fee is 1.25% each way and fills land two slots late, which
// punishes busy bots twice: once in fees, once in chasing prints
// that have already moved.
//
// Entry requires all of the following on one coin's tape:
//   - Anchor: the last price sits above the SOL-weighted VWAP of
//     the last 30 prints, that VWAP above the VWAP of the 30 prints
//     before it (a rising anchor, not a bounce), and the price is
//     stretched 2%..22% above the anchor — extended enough to show
//     demand, not so vertical that the fill delay donates the move.
//   - Breadth: at least 14 distinct buyers in the last 30 slots,
//     net flow at least 40% of gross and at least 0.3 SOL, and a
//     buyer-concentration Herfindahl index at most 0.30, so one
//     wallet painting the tape never reads as a crowd.
//   - Hygiene: the creator has not sold, no single sell of 0.8 SOL
//     or more in the last 8 slots, real reserve 3..70 SOL, the
//     coin at least 25 slots old and traded in the last 5 slots.
//   - Confirmation: the signal must arm on one batch, then still
//     hold at least 12 slots later with price no lower than at
//     arming and net flow still positive across the gap. Dev-window
//     backtests showed the longer confirmation roughly tripled net
//     PnL and kept the bot profitable at double fees, because most
//     one-batch spikes fade inside a dozen slots. Spikes and fading
//     follow-through never buy.
//
// Size risks a fixed SOL budget against the hard stop, scaled by
// signal strength, under per-trade, exposure, position-count and
// protocol reserve caps. One momentum entry per coin per run.
//
// Exits are pre-committed: hard stop at 0.92 of net-of-fees value,
// a trailing stop armed at 1.12 (5% give-back, tightening to 4%
// after half is banked at 1.35), a time stop for coins that go
// nowhere, a staleness stop, a max-hold cap, and a full flatten
// before the window ends so the harness close never sets our exit.
//
// The 20-coin round-trip guardrail is paced against a linear
// schedule: only when credited coins fall behind does the bot run
// a tiny 0.0125 SOL round trip, preferring liquid coins whose own
// tape is rising (price above its short VWAP) so coverage bleeds
// as little as possible, and selling on the next batch after the
// buy fills. Momentum closes credit coins too, so a busy window
// pays almost nothing for coverage.
//
// An equity brake halves size after a 6% drawdown from the equity
// peak and stops new momentum entries at 12%, far under the 50%
// guardrail. Everything is a pure function of the hello and the
// batch stream: elapsed time comes from event block_time,
// candidates sort by strength then mint, and no clock, environment
// or randomness is read, so two executions emit identical orders.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  vwapPrints: number;
  flowSlots: number;
  keepPrints: number;
  minAgeSlots: number;
  maxLastTradeAge: number;
  minBuyers: number;
  minNetFlowRatio: number;
  minNetFlowSol: number;
  maxHhi: number;
  minExtension: number;
  maxExtension: number;
  minVwapSlope: number;
  minReserveSol: number;
  maxReserveSol: number;
  bigSellSol: number;
  bigSellSlots: number;
  confirmGapSlots: number;
  armTtlSlots: number;
  riskBudgetSol: number;
  maxTradeSol: number;
  minTradeSol: number;
  maxExposureSol: number;
  maxMainPositions: number;
  buySlippageBps: number;
  stopRatio: number;
  trailArmRatio: number;
  trailGiveBack: number;
  trailGiveBackBanked: number;
  bankRatio: number;
  bankFrac: number;
  timeStopSlots: number;
  timeStopRatio: number;
  maxHoldSlots: number;
  staleSlots: number;
  brakeHalfDd: number;
  brakeStopDd: number;
  windowSecs: number;
  noNewMainAtSecs: number;
  flattenAtSecs: number;
  coverageTarget: number;
  coverageDoneSecs: number;
  coverageSol: number;
  coverageMinReserveSol: number;
}

export const DEFAULT_PARAMS: Params = {
  vwapPrints: 30,
  flowSlots: 30,
  keepPrints: 160,
  minAgeSlots: 25,
  maxLastTradeAge: 5,
  minBuyers: 14,
  minNetFlowRatio: 0.4,
  minNetFlowSol: 0.3,
  maxHhi: 0.3,
  minExtension: 0.02,
  maxExtension: 0.22,
  minVwapSlope: 0.04,
  minReserveSol: 3,
  maxReserveSol: 70,
  bigSellSol: 0.8,
  bigSellSlots: 8,
  confirmGapSlots: 12,
  armTtlSlots: 40,
  riskBudgetSol: 0.016,
  maxTradeSol: 0.18,
  minTradeSol: 0.045,
  maxExposureSol: 1.3,
  maxMainPositions: 4,
  buySlippageBps: 1500,
  stopRatio: 0.92,
  trailArmRatio: 1.12,
  trailGiveBack: 0.05,
  trailGiveBackBanked: 0.04,
  bankRatio: 1.35,
  bankFrac: 0.5,
  timeStopSlots: 900,
  timeStopRatio: 1.04,
  maxHoldSlots: 2400,
  staleSlots: 150,
  brakeHalfDd: 0.06,
  brakeStopDd: 0.12,
  windowSecs: 21600,
  noNewMainAtSecs: 19800,
  flattenAtSecs: 21000,
  coverageTarget: 24,
  coverageDoneSecs: 19500,
  coverageSol: 0.0125,
  coverageMinReserveSol: 10,
};

const LAMPORTS = 1e9;
const FEE_FRAC = 0.0125; // 95 + 30 bps curve fees, for sell-value estimates

interface Print {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  createdSlot: number | null;
  creator: string | null;
  creatorSold: boolean;
  prints: Print[];
  lastTradeSlot: number;
  entered: boolean;
}

interface Arm {
  slot: number;
  price: number;
  strength: number;
}

interface Held {
  openedSlot: number;
  peakRatio: number;
  banked: boolean;
  coverage: boolean;
  sellSentSlot: number;
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt <= 0n || vq <= 0n) return 0;
  return Number(vq) / Number(vt);
}

function vwap(prints: Print[]): number {
  let num = 0;
  let den = 0;
  for (const p of prints) {
    num += p.price * p.sol;
    den += p.sol;
  }
  return den > 0 ? num / den : 0;
}

export function createStrategy(params: Params): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const arms = new Map<Pubkey, Arm>();
  const held = new Map<Pubkey, Held>();
  const credited = new Set<Pubkey>();
  const boughtCost = new Map<Pubkey, number>();
  let startTime: number | null = null;
  let peakEquity = 0;

  function tapeFor(mint: Pubkey): Tape {
    let t = tapes.get(mint);
    if (!t) {
      t = { createdSlot: null, creator: null, creatorSold: false, prints: [], lastTradeSlot: -1, entered: false };
      tapes.set(mint, t);
    }
    return t;
  }

  function elapsedSecs(batch: Batch): number {
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (startTime === null) startTime = e.block_time;
        return Math.max(0, e.block_time - startTime);
      }
    }
    return 0;
  }

  function ingest(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const t = tapeFor(e.mint);
        t.createdSlot = e.slot;
        t.creator = e.creator;
      } else if (e.event === 'TradeEvent') {
        const t = tapeFor(e.mint);
        if (t.creator === null) t.creator = e.creator;
        if (!e.is_buy && e.user === t.creator) t.creatorSold = true;
        const sol = Number(BigInt(e.sol_amount)) / LAMPORTS;
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (price > 0) t.prints.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
        if (t.prints.length > params.keepPrints) t.prints.splice(0, t.prints.length - params.keepPrints);
        t.lastTradeSlot = e.slot;
      }
    }
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        boughtCost.set(f.mint, (boughtCost.get(f.mint) ?? 0) + Number(BigInt(f.quote_lamports)) / LAMPORTS);
      } else {
        const cost = boughtCost.get(f.mint) ?? 0;
        if (cost >= 0.01) credited.add(f.mint);
      }
    }
  }

  function flowSince(t: Tape, fromSlot: number): number {
    let net = 0;
    for (const p of t.prints) {
      if (p.slot <= fromSlot) continue;
      net += p.buy ? p.sol : -p.sol;
    }
    return net;
  }

  function signal(state: BotState, mint: Pubkey, slot: number): { ok: boolean; strength: number; price: number } {
    const t = tapes.get(mint);
    const curve = state.curves.get(mint);
    if (!t || !curve || curve.complete || t.entered) return { ok: false, strength: 0, price: 0 };
    if (t.createdSlot === null || slot - t.createdSlot < params.minAgeSlots) return { ok: false, strength: 0, price: 0 };
    if (slot - t.lastTradeSlot > params.maxLastTradeAge) return { ok: false, strength: 0, price: 0 };
    if (t.creatorSold) return { ok: false, strength: 0, price: 0 };
    const reserve = Number(curve.real_quote_reserves) / LAMPORTS;
    if (reserve < params.minReserveSol || reserve > params.maxReserveSol) return { ok: false, strength: 0, price: 0 };
    const prints = t.prints;
    if (prints.length < params.vwapPrints * 2) return { ok: false, strength: 0, price: 0 };
    const recent = prints.slice(-params.vwapPrints);
    const prior = prints.slice(-params.vwapPrints * 2, -params.vwapPrints);
    const anchor = vwap(recent);
    const before = vwap(prior);
    const price = recent[recent.length - 1].price;
    if (anchor <= 0 || before <= 0 || price <= 0) return { ok: false, strength: 0, price: 0 };
    const extension = price / anchor - 1;
    if (extension < params.minExtension || extension > params.maxExtension) return { ok: false, strength: 0, price };
    const slope = anchor / before - 1;
    if (slope < params.minVwapSlope) return { ok: false, strength: 0, price };
    let buySol = 0;
    let sellSol = 0;
    const buyers = new Map<string, number>();
    for (const p of prints) {
      if (slot - p.slot > params.flowSlots) continue;
      if (p.buy) {
        buySol += p.sol;
        buyers.set(p.user, (buyers.get(p.user) ?? 0) + p.sol);
      } else {
        sellSol += p.sol;
        if (slot - p.slot <= params.bigSellSlots && p.sol >= params.bigSellSol) return { ok: false, strength: 0, price };
      }
    }
    const gross = buySol + sellSol;
    const net = buySol - sellSol;
    if (buyers.size < params.minBuyers || gross <= 0) return { ok: false, strength: 0, price };
    if (net / gross < params.minNetFlowRatio || net < params.minNetFlowSol) return { ok: false, strength: 0, price };
    let hhi = 0;
    for (const v of buyers.values()) {
      const share = buySol > 0 ? v / buySol : 0;
      hhi += share * share;
    }
    if (hhi > params.maxHhi) return { ok: false, strength: 0, price };
    const strength = slope * 4 + net / gross + Math.min(extension, 0.2) + buyers.size * 0.01 - hhi * 0.5;
    return { ok: true, strength, price };
  }

  function netRatio(state: BotState, mint: Pubkey): number {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!pos || !curve || pos.cost_lamports <= 0n) return 0;
    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (price <= 0) return 0;
    const value = Number(pos.token_amount) * price * (1 - FEE_FRAC);
    return value / Number(pos.cost_lamports);
  }

  function equity(state: BotState): number {
    let eq = Number(state.cash) / LAMPORTS;
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      eq += (Number(pos.token_amount) * price * (1 - FEE_FRAC)) / LAMPORTS;
    }
    return eq;
  }

  function sellAll(orders: OrderInput[], state: BotState, mint: Pubkey): void {
    const pos = state.positions.get(mint);
    if (!pos || pos.token_amount <= 0n) return;
    orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 3000 });
  }

  function manageExits(state: BotState, slot: number, elapsed: number, orders: OrderInput[]): void {
    for (const [mint, pos] of state.positions) {
      let h = held.get(mint);
      if (!h) {
        h = { openedSlot: slot, peakRatio: 0, banked: false, coverage: false, sellSentSlot: -1 };
        held.set(mint, h);
      }
      const ratio = netRatio(state, mint);
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const t = tapes.get(mint);
      const stale = t !== undefined && slot - t.lastTradeSlot > params.staleSlots;
      const heldSlots = slot - h.openedSlot;
      if (elapsed >= params.flattenAtSecs) {
        sellAll(orders, state, mint);
        continue;
      }
      if (h.coverage) {
        if (h.sellSentSlot < 0 || slot - h.sellSentSlot >= 3) {
          sellAll(orders, state, mint);
          h.sellSentSlot = slot;
        }
        continue;
      }
      if (ratio > 0 && ratio <= params.stopRatio) {
        sellAll(orders, state, mint);
        continue;
      }
      const giveBack = h.banked ? params.trailGiveBackBanked : params.trailGiveBack;
      if (h.peakRatio >= params.trailArmRatio && ratio <= h.peakRatio * (1 - giveBack)) {
        sellAll(orders, state, mint);
        continue;
      }
      if (!h.banked && ratio >= params.bankRatio) {
        const part = (pos.token_amount * BigInt(Math.round(params.bankFrac * 100))) / 100n;
        if (part > 0n) {
          orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 3000 });
          h.banked = true;
        }
        continue;
      }
      if (heldSlots >= params.maxHoldSlots) {
        sellAll(orders, state, mint);
        continue;
      }
      if (heldSlots >= params.timeStopSlots && ratio > 0 && ratio < params.timeStopRatio) {
        sellAll(orders, state, mint);
        continue;
      }
      if (stale && heldSlots > 20) sellAll(orders, state, mint);
    }
    for (const mint of [...held.keys()]) {
      if (state.positions.has(mint)) continue;
      let pending = false;
      for (const p of state.pending.values()) if (p.order.mint === mint) pending = true;
      if (!pending) held.delete(mint);
    }
  }

  function exposureSol(state: BotState): number {
    let total = 0;
    for (const pos of state.positions.values()) total += Number(pos.cost_lamports) / LAMPORTS;
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy') total += Number(BigInt(p.order.quote_lamports)) / LAMPORTS;
    }
    return total;
  }

  function mainCount(state: BotState): number {
    let n = 0;
    for (const mint of state.positions.keys()) if (!held.get(mint)?.coverage) n++;
    for (const p of state.pending.values()) if (p.order.side === 'buy' && !held.get(p.order.mint)?.coverage) n++;
    return n;
  }

  function entries(state: BotState, slot: number, elapsed: number, orders: OrderInput[]): void {
    if (elapsed >= params.noNewMainAtSecs) return;
    const eq = equity(state);
    if (eq > peakEquity) peakEquity = eq;
    const dd = peakEquity > 0 ? 1 - eq / peakEquity : 0;
    if (dd >= params.brakeStopDd) return;
    const sizeScale = dd >= params.brakeHalfDd ? 0.5 : 1;
    const candidates: { mint: Pubkey; strength: number; price: number }[] = [];
    for (const mint of state.curves.keys()) {
      if (state.positions.has(mint) || held.has(mint)) continue;
      const s = signal(state, mint, slot);
      if (!s.ok) {
        const arm = arms.get(mint);
        if (arm && slot - arm.slot > params.armTtlSlots) arms.delete(mint);
        continue;
      }
      const arm = arms.get(mint);
      if (!arm) {
        arms.set(mint, { slot, price: s.price, strength: s.strength });
        continue;
      }
      if (slot - arm.slot < params.confirmGapSlots) continue;
      const t = tapes.get(mint);
      if (s.price < arm.price || !t || flowSince(t, arm.slot) <= 0) {
        arms.set(mint, { slot, price: s.price, strength: s.strength });
        continue;
      }
      candidates.push({ mint, strength: s.strength, price: s.price });
    }
    candidates.sort((a, b) => b.strength - a.strength || (a.mint < b.mint ? -1 : 1));
    for (const c of candidates) {
      if (mainCount(state) + orders.filter((o) => o.side === 'buy').length >= params.maxMainPositions) break;
      if (state.committedPositionCount() >= state.hello.caps.max_open_positions) break;
      const room = params.maxExposureSol - exposureSol(state);
      if (room < params.minTradeSol) break;
      const strengthScale = Math.min(1.4, Math.max(0.6, 0.7 + c.strength));
      let size = (params.riskBudgetSol / (1 - params.stopRatio)) * strengthScale * sizeScale;
      size = Math.min(size, params.maxTradeSol, room);
      const capSol = Number(state.maxBuyLamports(c.mint)) / LAMPORTS;
      size = Math.min(size, capSol);
      const freeSol = Number(state.freeCashLamports()) / LAMPORTS;
      size = Math.min(size, freeSol * 0.9);
      if (size < params.minTradeSol) continue;
      const lamports = BigInt(Math.floor(size * LAMPORTS));
      if (lamports <= 0n) continue;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: lamports, max_slippage_bps: params.buySlippageBps });
      const t = tapeFor(c.mint);
      t.entered = true;
      arms.delete(c.mint);
      held.set(c.mint, { openedSlot: slot, peakRatio: 0, banked: false, coverage: false, sellSentSlot: -1 });
    }
  }

  function coverage(state: BotState, slot: number, elapsed: number, orders: OrderInput[]): void {
    if (elapsed >= params.flattenAtSecs) return;
    const due = Math.min(params.coverageTarget, Math.floor((params.coverageTarget * elapsed) / params.coverageDoneSecs) + 1);
    let inFlight = 0;
    for (const h of held.values()) if (h.coverage) inFlight++;
    if (credited.size + inFlight >= due) return;
    if (state.committedPositionCount() >= state.hello.caps.max_open_positions) return;
    const options: { mint: Pubkey; reserve: number; rising: boolean }[] = [];
    for (const [mint, curve] of state.curves) {
      if (curve.complete || state.positions.has(mint) || credited.has(mint) || held.has(mint)) continue;
      let pending = false;
      for (const p of state.pending.values()) if (p.order.mint === mint) pending = true;
      if (pending) continue;
      const t = tapes.get(mint);
      if (!t || slot - t.lastTradeSlot > 10) continue;
      const reserve = Number(curve.real_quote_reserves) / LAMPORTS;
      if (reserve < params.coverageMinReserveSol) continue;
      if (Number(state.maxBuyLamports(mint)) / LAMPORTS < params.coverageSol) continue;
      let rising = false;
      if (t.prints.length >= 12) {
        const shortAnchor = vwap(t.prints.slice(-12));
        const lastPrice = t.prints[t.prints.length - 1].price;
        rising = shortAnchor > 0 && lastPrice > shortAnchor;
      }
      options.push({ mint, reserve, rising });
    }
    options.sort((a, b) => Number(b.rising) - Number(a.rising) || b.reserve - a.reserve || (a.mint < b.mint ? -1 : 1));
    const pick = options[0];
    if (!pick) return;
    const freeSol = Number(state.freeCashLamports()) / LAMPORTS;
    if (freeSol < params.coverageSol * 2) return;
    orders.push({
      side: 'buy',
      mint: pick.mint,
      quote_lamports: BigInt(Math.floor(params.coverageSol * LAMPORTS)),
      max_slippage_bps: 2000,
    });
    held.set(pick.mint, { openedSlot: slot, peakRatio: 0, banked: false, coverage: true, sellSentSlot: -1 });
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      ingest(batch);
      const elapsed = elapsedSecs(batch);
      const orders: OrderInput[] = [];
      manageExits(state, batch.slot, elapsed, orders);
      entries(state, batch.slot, elapsed, orders);
      coverage(state, batch.slot, elapsed, orders);
      return orders.slice(0, state.hello.caps.max_orders_per_batch);
    },
  };
}
