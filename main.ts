// Dec 16 pump.fun 6H paper sprint — entry point.
//
// The grader executes `node /bot/main.ts`. The harness greets the bot
// with one hello line, then streams one batch per slot (chain events,
// marks, fills); each batch gets exactly one reply line of orders,
// fills land two slots later. vendor/makefun-bot.ts is the kit SDK
// verbatim: it maintains BotState, invokes onBatch per batch, checks
// the orders and writes the reply. Trading judgement lives entirely
// in strategy.ts; this file only connects it.
//
// Two executions of the bot must produce identical action logs, so
// nothing here touches the wall clock, the environment or a random
// source: slots and block_time arrive inside the batches.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

// Refuse to start if an edit ever pushes the parameters past the
// competition's hard edges: five open positions at most (one slot is
// always reserved for coverage round trips), the 50% drawdown
// guardrail (the brake must trip far earlier), the 0.01 SOL minimum
// round-trip size, the 20-coin coverage requirement, and a flatten
// that begins before the six-hour window closes. Failing at hello
// beats silently forfeiting paid places.
const cfg = { ...DEFAULT_PARAMS };
const guardrails: [boolean, string][] = [
  [cfg.maxMomentumPositions <= 4, 'momentum positions would starve coverage trips'],
  [cfg.maxExposureSol <= 2.5, 'exposure leaves too little drawdown headroom'],
  [cfg.coverageTradeSol >= 0.011, 'coverage size under the 0.01 SOL round-trip floor'],
  [cfg.coverageGoal >= 21, 'coverage goal must clear 20 coins with margin'],
  [cfg.flattenSecs < cfg.windowSecs, 'flatten must start inside the window'],
  [cfg.stopRatio > 0.8 && cfg.stopRatio < 1, 'stop ratio outside the sane net-of-fees band'],
  [cfg.maxStretch <= 0.4, 'stretch cap too loose for a forward window'],
  [cfg.maxBuyerHhi <= 0.3, 'buyer concentration cap too loose'],
  [cfg.bankedTrailGiveBack <= cfg.trailGiveBack, 'trail must not loosen after banking'],
  [cfg.fuseSlots >= 5, 'confirmation fuse too short to filter spikes'],
];
for (const [holds, complaint] of guardrails) {
  if (!holds) throw new Error(`guardrail: ${complaint}`);
}

await runBot(createStrategy(cfg));
