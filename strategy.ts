// Dec 16 pump.fun sprint bot — selective momentum with a long fuse.
//
// Six unseen hours decide this bounty, and the curve takes 1.25% on
// every leg while fills arrive two slots after the order. A busy bot
// therefore pays twice for noise. This one waits: it only buys a coin
// whose own tape already shows a crowd pushing price up a rising
// anchor, and it decides every exit before it enters.
//
// What an entry must prove (all of it, on the same tape):
//   Anchor — last price above the SOL-weighted average of the last
//     30 prints, that average above the 30 prints before it, and
//     the stretch over the anchor between 2% and 22%. Rising, but
//     not vertical: vertical prints are where the fill delay hurts.
//   Crowd — 14+ distinct buyers inside 30 slots, buys beating sells
//     by 40% of gross flow and 0.3 SOL net, and no single wallet
//     dominating (Herfindahl of buy shares ≤ 0.30).
//   Clean tape — creator has never sold, no 0.8 SOL-or-bigger dump
//     in the last 8 slots, real reserve 3–70 SOL, coin ≥25 slots
//     old and traded within 5 slots.
//   Patience — the signal arms, then must still hold 12 slots later
//     with price at or above the arming print and net flow across
//     the gap still positive. Backtests on the dev window: the
//     12-slot fuse roughly tripled net PnL versus a 5-slot fuse and
//     stayed profitable at double fees, because most spikes fade
//     inside a dozen slots.
//
// Sizing risks a fixed SOL budget to the hard stop, scaled by how
// strong the signal reads, capped per trade, in total exposure, and
// by the protocol's own reserve limits. One entry per coin, ever.
//
// Exits are mechanical: stop at 0.92 of net-of-fees value; trail
// from 1.12 with 5% give-back, tightening to 4% once half the
// position is banked at 1.35; cut coins that sit under 1.04 after
// 900 slots, anything stale for 150 slots, anything held 2400
// slots; flatten everything at 21000s so the harness close never
// prices our exit.
//
// The 20-coin round-trip guardrail runs on a schedule, not a
// scramble: credited coins are compared with a linear pace line,
// and only a shortfall triggers a 0.0125 SOL round trip — on a
// liquid coin whose short tape is rising, sold the batch after the
// buy fills. Momentum closes credit coins as well, so coverage is
// nearly free in an active window.
//
// Drawdown brake: size halves at 6% under the equity peak, new
// entries stop at 12% — far inside the 50% guardrail. The bot is a
// pure function of the hello and the batches: elapsed time derives
// from event block_time, ties break by mint, and no clock, random
// source or environment value is ever read.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  anchorPrints: number;
  flowWindowSlots: number;
  tapeKeepPrints: number;
  minCoinAgeSlots: number;
  maxIdleSlots: number;
  minDistinctBuyers: number;
  minNetFlowShare: number;
  minNetFlowSol: number;
  maxBuyerHhi: number;
  minStretch: number;
  maxStretch: number;
  minAnchorSlope: number;
  minReserveSol: number;
  maxReserveSol: number;
  dumpSol: number;
  dumpWindowSlots: number;
  fuseSlots: number;
  armExpirySlots: number;
  riskSolPerTrade: number;
  maxTradeSol: number;
  minTradeSol: number;
  maxExposureSol: number;
  maxMomentumPositions: number;
  buySlippageBps: number;
  stopRatio: number;
  trailArmRatio: number;
  trailGiveBack: number;
  bankedTrailGiveBack: number;
  bankRatio: number;
  bankShare: number;
  driftStopSlots: number;
  driftStopRatio: number;
  maxHoldSlots: number;
  staleSlots: number;
  brakeHalfDrawdown: number;
  brakeStopDrawdown: number;
  windowSecs: number;
  lastEntrySecs: number;
  flattenSecs: number;
  coverageGoal: number;
  coveragePaceSecs: number;
  coverageTradeSol: number;
  coverageMinReserveSol: number;
}

export const DEFAULT_PARAMS: Params = {
  anchorPrints: 30,
  flowWindowSlots: 30,
  tapeKeepPrints: 160,
  minCoinAgeSlots: 25,
  maxIdleSlots: 5,
  minDistinctBuyers: 14,
  minNetFlowShare: 0.4,
  minNetFlowSol: 0.3,
  maxBuyerHhi: 0.3,
  minStretch: 0.02,
  maxStretch: 0.22,
  minAnchorSlope: 0.04,
  minReserveSol: 3,
  maxReserveSol: 70,
  dumpSol: 0.8,
  dumpWindowSlots: 8,
  fuseSlots: 12,
  armExpirySlots: 40,
  riskSolPerTrade: 0.016,
  maxTradeSol: 0.18,
  minTradeSol: 0.045,
  maxExposureSol: 1.3,
  maxMomentumPositions: 4,
  buySlippageBps: 1500,
  stopRatio: 0.92,
  trailArmRatio: 1.12,
  trailGiveBack: 0.05,
  bankedTrailGiveBack: 0.04,
  bankRatio: 1.35,
  bankShare: 0.5,
  driftStopSlots: 900,
  driftStopRatio: 1.04,
  maxHoldSlots: 2400,
  staleSlots: 150,
  brakeHalfDrawdown: 0.06,
  brakeStopDrawdown: 0.12,
  windowSecs: 21600,
  lastEntrySecs: 19800,
  flattenSecs: 21000,
  coverageGoal: 24,
  coveragePaceSecs: 19500,
  coverageTradeSol: 0.0125,
  coverageMinReserveSol: 10,
};

const LAMPORTS_PER_SOL = 1_000_000_000;
const CURVE_FEE = 0.0125;

interface TapePrint {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface CoinTape {
  bornSlot: number | null;
  creator: string | null;
  creatorDumped: boolean;
  prints: TapePrint[];
  lastPrintSlot: number;
  traded: boolean;
}

interface ArmedSignal {
  armedAtSlot: number;
  armedPrice: number;
}

interface PositionMemory {
  openedAtSlot: number;
  peakNetRatio: number;
  bankedHalf: boolean;
  isCoverage: boolean;
  lastSellSlot: number;
}

interface SignalReading {
  fires: boolean;
  strength: number;
  price: number;
}

const NO_SIGNAL: SignalReading = { fires: false, strength: 0, price: 0 };

function curvePrice(virtualQuote: bigint, virtualTokens: bigint): number {
  return virtualTokens > 0n && virtualQuote > 0n ? Number(virtualQuote) / Number(virtualTokens) : 0;
}

function weightedMeanPrice(prints: TapePrint[]): number {
  let weighted = 0;
  let weight = 0;
  for (const print of prints) {
    weighted += print.price * print.sol;
    weight += print.sol;
  }
  return weight > 0 ? weighted / weight : 0;
}

class MomentumBot {
  private readonly cfg: Params;
  private readonly tapes = new Map<Pubkey, CoinTape>();
  private readonly armed = new Map<Pubkey, ArmedSignal>();
  private readonly memory = new Map<Pubkey, PositionMemory>();
  private readonly creditedCoins = new Set<Pubkey>();
  private readonly spentByCoin = new Map<Pubkey, number>();
  private firstBlockTime: number | null = null;
  private equityPeak = 0;

  constructor(cfg: Params) {
    this.cfg = cfg;
  }

  private tape(mint: Pubkey): CoinTape {
    let tape = this.tapes.get(mint);
    if (tape === undefined) {
      tape = { bornSlot: null, creator: null, creatorDumped: false, prints: [], lastPrintSlot: -1, traded: false };
      this.tapes.set(mint, tape);
    }
    return tape;
  }

  private secondsElapsed(batch: Batch): number {
    for (const event of batch.events) {
      if (event.block_time === null) continue;
      if (this.firstBlockTime === null) this.firstBlockTime = event.block_time;
      return Math.max(0, event.block_time - this.firstBlockTime);
    }
    return 0;
  }

  private absorb(batch: Batch): void {
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        const tape = this.tape(event.mint);
        tape.bornSlot = event.slot;
        tape.creator = event.creator;
      } else if (event.event === 'TradeEvent') {
        const tape = this.tape(event.mint);
        if (tape.creator === null) tape.creator = event.creator;
        if (!event.is_buy && event.user === tape.creator) tape.creatorDumped = true;
        const price = curvePrice(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
        if (price > 0) {
          tape.prints.push({
            slot: event.slot,
            isBuy: event.is_buy,
            sol: Number(BigInt(event.sol_amount)) / LAMPORTS_PER_SOL,
            user: event.user,
            price,
          });
        }
        if (tape.prints.length > this.cfg.tapeKeepPrints) {
          tape.prints.splice(0, tape.prints.length - this.cfg.tapeKeepPrints);
        }
        tape.lastPrintSlot = event.slot;
      }
    }
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'buy') {
        const spent = Number(BigInt(fill.quote_lamports)) / LAMPORTS_PER_SOL;
        this.spentByCoin.set(fill.mint, (this.spentByCoin.get(fill.mint) ?? 0) + spent);
      } else if ((this.spentByCoin.get(fill.mint) ?? 0) >= 0.01) {
        this.creditedCoins.add(fill.mint);
      }
    }
  }

  private netFlowAfter(tape: CoinTape, slot: number): number {
    let net = 0;
    for (const print of tape.prints) {
      if (print.slot > slot) net += print.isBuy ? print.sol : -print.sol;
    }
    return net;
  }

  private readSignal(state: BotState, mint: Pubkey, slot: number): SignalReading {
    const cfg = this.cfg;
    const tape = this.tapes.get(mint);
    const curve = state.curves.get(mint);
    if (tape === undefined || curve === undefined || curve.complete || tape.traded) return NO_SIGNAL;
    if (tape.bornSlot === null || slot - tape.bornSlot < cfg.minCoinAgeSlots) return NO_SIGNAL;
    if (slot - tape.lastPrintSlot > cfg.maxIdleSlots) return NO_SIGNAL;
    if (tape.creatorDumped) return NO_SIGNAL;
    const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
    if (reserveSol < cfg.minReserveSol || reserveSol > cfg.maxReserveSol) return NO_SIGNAL;
    if (tape.prints.length < cfg.anchorPrints * 2) return NO_SIGNAL;

    const recent = tape.prints.slice(-cfg.anchorPrints);
    const earlier = tape.prints.slice(-cfg.anchorPrints * 2, -cfg.anchorPrints);
    const anchor = weightedMeanPrice(recent);
    const priorAnchor = weightedMeanPrice(earlier);
    const lastPrice = recent[recent.length - 1].price;
    if (anchor <= 0 || priorAnchor <= 0 || lastPrice <= 0) return NO_SIGNAL;

    const stretch = lastPrice / anchor - 1;
    if (stretch < cfg.minStretch || stretch > cfg.maxStretch) return { ...NO_SIGNAL, price: lastPrice };
    const slope = anchor / priorAnchor - 1;
    if (slope < cfg.minAnchorSlope) return { ...NO_SIGNAL, price: lastPrice };

    let bought = 0;
    let sold = 0;
    const byBuyer = new Map<string, number>();
    for (const print of tape.prints) {
      if (slot - print.slot > cfg.flowWindowSlots) continue;
      if (print.isBuy) {
        bought += print.sol;
        byBuyer.set(print.user, (byBuyer.get(print.user) ?? 0) + print.sol);
      } else {
        sold += print.sol;
        const freshDump = slot - print.slot <= cfg.dumpWindowSlots && print.sol >= cfg.dumpSol;
        if (freshDump) return { ...NO_SIGNAL, price: lastPrice };
      }
    }
    const gross = bought + sold;
    const net = bought - sold;
    if (byBuyer.size < cfg.minDistinctBuyers || gross <= 0) return { ...NO_SIGNAL, price: lastPrice };
    if (net / gross < cfg.minNetFlowShare || net < cfg.minNetFlowSol) return { ...NO_SIGNAL, price: lastPrice };

    let hhi = 0;
    for (const amount of byBuyer.values()) {
      const share = bought > 0 ? amount / bought : 0;
      hhi += share * share;
    }
    if (hhi > cfg.maxBuyerHhi) return { ...NO_SIGNAL, price: lastPrice };

    const strength = slope * 4 + net / gross + Math.min(stretch, 0.2) + byBuyer.size * 0.01 - hhi * 0.5;
    return { fires: true, strength, price: lastPrice };
  }

  private positionNetRatio(state: BotState, mint: Pubkey): number {
    const position = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (position === undefined || curve === undefined || position.cost_lamports <= 0n) return 0;
    const price = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (price <= 0) return 0;
    return (Number(position.token_amount) * price * (1 - CURVE_FEE)) / Number(position.cost_lamports);
  }

  private markToMarketEquity(state: BotState): number {
    let equity = Number(state.cash) / LAMPORTS_PER_SOL;
    for (const [mint, position] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      const price = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      equity += (Number(position.token_amount) * price * (1 - CURVE_FEE)) / LAMPORTS_PER_SOL;
    }
    return equity;
  }

  private queueSellAll(orders: OrderInput[], state: BotState, mint: Pubkey): void {
    const position = state.positions.get(mint);
    if (position !== undefined && position.token_amount > 0n) {
      orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: 3000 });
    }
  }

  private runExits(state: BotState, slot: number, elapsed: number, orders: OrderInput[]): void {
    const cfg = this.cfg;
    for (const [mint, position] of state.positions) {
      let mem = this.memory.get(mint);
      if (mem === undefined) {
        mem = { openedAtSlot: slot, peakNetRatio: 0, bankedHalf: false, isCoverage: false, lastSellSlot: -1 };
        this.memory.set(mint, mem);
      }
      const ratio = this.positionNetRatio(state, mint);
      if (ratio > mem.peakNetRatio) mem.peakNetRatio = ratio;
      const heldSlots = slot - mem.openedAtSlot;
      const tape = this.tapes.get(mint);
      const wentQuiet = tape !== undefined && slot - tape.lastPrintSlot > cfg.staleSlots;

      if (elapsed >= cfg.flattenSecs) {
        this.queueSellAll(orders, state, mint);
        continue;
      }
      if (mem.isCoverage) {
        if (mem.lastSellSlot < 0 || slot - mem.lastSellSlot >= 3) {
          this.queueSellAll(orders, state, mint);
          mem.lastSellSlot = slot;
        }
        continue;
      }
      if (ratio > 0 && ratio <= cfg.stopRatio) {
        this.queueSellAll(orders, state, mint);
        continue;
      }
      const giveBack = mem.bankedHalf ? cfg.bankedTrailGiveBack : cfg.trailGiveBack;
      if (mem.peakNetRatio >= cfg.trailArmRatio && ratio <= mem.peakNetRatio * (1 - giveBack)) {
        this.queueSellAll(orders, state, mint);
        continue;
      }
      if (!mem.bankedHalf && ratio >= cfg.bankRatio) {
        const slice = (position.token_amount * BigInt(Math.round(cfg.bankShare * 100))) / 100n;
        if (slice > 0n) {
          orders.push({ side: 'sell', mint, token_amount: slice, max_slippage_bps: 3000 });
          mem.bankedHalf = true;
        }
        continue;
      }
      if (heldSlots >= cfg.maxHoldSlots) {
        this.queueSellAll(orders, state, mint);
        continue;
      }
      if (heldSlots >= cfg.driftStopSlots && ratio > 0 && ratio < cfg.driftStopRatio) {
        this.queueSellAll(orders, state, mint);
        continue;
      }
      if (wentQuiet && heldSlots > 20) this.queueSellAll(orders, state, mint);
    }
    for (const mint of [...this.memory.keys()]) {
      if (state.positions.has(mint)) continue;
      let stillPending = false;
      for (const pending of state.pending.values()) {
        if (pending.order.mint === mint) stillPending = true;
      }
      if (!stillPending) this.memory.delete(mint);
    }
  }

  private committedExposureSol(state: BotState): number {
    let total = 0;
    for (const position of state.positions.values()) total += Number(position.cost_lamports) / LAMPORTS_PER_SOL;
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'buy') total += Number(BigInt(pending.order.quote_lamports)) / LAMPORTS_PER_SOL;
    }
    return total;
  }

  private momentumSlotsUsed(state: BotState): number {
    let used = 0;
    for (const mint of state.positions.keys()) if (!this.memory.get(mint)?.isCoverage) used++;
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'buy' && !this.memory.get(pending.order.mint)?.isCoverage) used++;
    }
    return used;
  }

  private runEntries(state: BotState, slot: number, elapsed: number, orders: OrderInput[]): void {
    const cfg = this.cfg;
    if (elapsed >= cfg.lastEntrySecs) return;
    const equity = this.markToMarketEquity(state);
    if (equity > this.equityPeak) this.equityPeak = equity;
    const drawdown = this.equityPeak > 0 ? 1 - equity / this.equityPeak : 0;
    if (drawdown >= cfg.brakeStopDrawdown) return;
    const brakeScale = drawdown >= cfg.brakeHalfDrawdown ? 0.5 : 1;

    const confirmed: { mint: Pubkey; strength: number }[] = [];
    for (const mint of state.curves.keys()) {
      if (state.positions.has(mint) || this.memory.has(mint)) continue;
      const reading = this.readSignal(state, mint, slot);
      const arm = this.armed.get(mint);
      if (!reading.fires) {
        if (arm !== undefined && slot - arm.armedAtSlot > cfg.armExpirySlots) this.armed.delete(mint);
        continue;
      }
      if (arm === undefined) {
        this.armed.set(mint, { armedAtSlot: slot, armedPrice: reading.price });
        continue;
      }
      if (slot - arm.armedAtSlot < cfg.fuseSlots) continue;
      const tape = this.tapes.get(mint);
      const heldUp = reading.price >= arm.armedPrice && tape !== undefined && this.netFlowAfter(tape, arm.armedAtSlot) > 0;
      if (!heldUp) {
        this.armed.set(mint, { armedAtSlot: slot, armedPrice: reading.price });
        continue;
      }
      confirmed.push({ mint, strength: reading.strength });
    }
    confirmed.sort((a, b) => b.strength - a.strength || (a.mint < b.mint ? -1 : 1));

    let queuedBuys = 0;
    for (const candidate of confirmed) {
      if (this.momentumSlotsUsed(state) + queuedBuys >= cfg.maxMomentumPositions) break;
      if (state.committedPositionCount() >= state.hello.caps.max_open_positions) break;
      const headroom = cfg.maxExposureSol - this.committedExposureSol(state);
      if (headroom < cfg.minTradeSol) break;
      const conviction = Math.min(1.4, Math.max(0.6, 0.7 + candidate.strength));
      let sizeSol = (cfg.riskSolPerTrade / (1 - cfg.stopRatio)) * conviction * brakeScale;
      sizeSol = Math.min(sizeSol, cfg.maxTradeSol, headroom);
      sizeSol = Math.min(sizeSol, Number(state.maxBuyLamports(candidate.mint)) / LAMPORTS_PER_SOL);
      sizeSol = Math.min(sizeSol, (Number(state.freeCashLamports()) / LAMPORTS_PER_SOL) * 0.9);
      if (sizeSol < cfg.minTradeSol) continue;
      const lamports = BigInt(Math.floor(sizeSol * LAMPORTS_PER_SOL));
      if (lamports <= 0n) continue;
      orders.push({ side: 'buy', mint: candidate.mint, quote_lamports: lamports, max_slippage_bps: cfg.buySlippageBps });
      queuedBuys++;
      this.tape(candidate.mint).traded = true;
      this.armed.delete(candidate.mint);
      this.memory.set(candidate.mint, {
        openedAtSlot: slot,
        peakNetRatio: 0,
        bankedHalf: false,
        isCoverage: false,
        lastSellSlot: -1,
      });
    }
  }

  private runCoverage(state: BotState, slot: number, elapsed: number, orders: OrderInput[]): void {
    const cfg = this.cfg;
    if (elapsed >= cfg.flattenSecs) return;
    const paceDue = Math.min(cfg.coverageGoal, Math.floor((cfg.coverageGoal * elapsed) / cfg.coveragePaceSecs) + 1);
    let coverageInFlight = 0;
    for (const mem of this.memory.values()) if (mem.isCoverage) coverageInFlight++;
    if (this.creditedCoins.size + coverageInFlight >= paceDue) return;
    if (state.committedPositionCount() >= state.hello.caps.max_open_positions) return;

    const candidates: { mint: Pubkey; reserveSol: number; rising: boolean }[] = [];
    for (const [mint, curve] of state.curves) {
      if (curve.complete || state.positions.has(mint) || this.creditedCoins.has(mint) || this.memory.has(mint)) continue;
      let hasPending = false;
      for (const pending of state.pending.values()) {
        if (pending.order.mint === mint) hasPending = true;
      }
      if (hasPending) continue;
      const tape = this.tapes.get(mint);
      if (tape === undefined || slot - tape.lastPrintSlot > 10) continue;
      const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
      if (reserveSol < cfg.coverageMinReserveSol) continue;
      if (Number(state.maxBuyLamports(mint)) / LAMPORTS_PER_SOL < cfg.coverageTradeSol) continue;
      let rising = false;
      if (tape.prints.length >= 12) {
        const shortAnchor = weightedMeanPrice(tape.prints.slice(-12));
        rising = shortAnchor > 0 && tape.prints[tape.prints.length - 1].price > shortAnchor;
      }
      candidates.push({ mint, reserveSol, rising });
    }
    candidates.sort(
      (a, b) => Number(b.rising) - Number(a.rising) || b.reserveSol - a.reserveSol || (a.mint < b.mint ? -1 : 1),
    );
    const pick = candidates[0];
    if (pick === undefined) return;
    if (Number(state.freeCashLamports()) / LAMPORTS_PER_SOL < cfg.coverageTradeSol * 2) return;
    orders.push({
      side: 'buy',
      mint: pick.mint,
      quote_lamports: BigInt(Math.floor(cfg.coverageTradeSol * LAMPORTS_PER_SOL)),
      max_slippage_bps: 2000,
    });
    this.memory.set(pick.mint, {
      openedAtSlot: slot,
      peakNetRatio: 0,
      bankedHalf: false,
      isCoverage: true,
      lastSellSlot: -1,
    });
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    this.absorb(batch);
    const elapsed = this.secondsElapsed(batch);
    const orders: OrderInput[] = [];
    this.runExits(state, batch.slot, elapsed, orders);
    this.runEntries(state, batch.slot, elapsed, orders);
    this.runCoverage(state, batch.slot, elapsed, orders);
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  }
}

export function createStrategy(cfg: Params): Bot {
  return new MomentumBot(cfg);
}
