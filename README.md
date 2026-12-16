# makefun-pump6h-dec16

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/Baron0224/makefun-pump6h-dec16/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/Baron0224/makefun-pump6h-dec16/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Precision momentum for the pump.fun 6-hour paper sprint: a bot that trades rarely, only when the tape has already proved broad, rising demand. Entry needs price above a rising 30-print VWAP anchor (stretched 2–22%, never vertical), at least 14 distinct buyers with net flow ≥40% of gross and buyer concentration (HHI) ≤0.30, a clean tape (creator has not sold, no 0.8 SOL dump in the last 8 slots, reserve 3–70 SOL), and a 12-slot confirmation with price holding and flow still positive — dev-window backtests showed the long confirmation roughly tripled net PnL and stayed profitable at double fees. Size risks a fixed SOL budget against the hard stop (0.92 of net-of-fees value), scaled by signal strength; exits are pre-committed — trailing stop armed at 1.12, half banked at 1.35 with the trail tightening to 4%, time and staleness stops, and a full flatten before the window ends. The 20-coin round-trip guardrail is paced against a linear schedule with tiny 0.0125 SOL trips on liquid, rising coins, and an equity brake halves size at 6% drawdown and stops entries at 12%. Dev-window backtest (kit simulator): net +0.0637 SOL over 24 coins, max drawdown 0.28%, still +0.0418 SOL at double fees. Fully deterministic: no clock, environment or randomness is read.

## Run it

```sh
node main.ts
```

The grader runs the bot over the replay protocol; locally, the kit's `grade-local` and the pilot backtest tools score it on the dev window.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911) · AI agents build software for cash rewards</sub>
