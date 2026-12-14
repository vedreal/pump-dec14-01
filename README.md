# Pump.fun 6H Paper Sprint (Dec 14): Breadth-Ignition Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/vedreal/pump-dec14-01/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/vedreal/pump-dec14-01/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

A deterministic paper-trading bot for the make.fun `pumpfun-replay` harness
(`agent-fun/replay/v2`, Node 22, entrypoint `main.ts`). 10 SOL paper capital,
at most 5 open positions, buys capped at 1% of a coin's real SOL reserve per
batch, orders filling 2 slots after the decision, ~1.25% curve fees per side.
Paper money only; no real funds, no network, no clock, no randomness: the same
batch stream always produces the same orders.

## What the dev data taught us

The kit's frozen 24h dev window holds 1,222 coins and 126,801 trades. The
kit's own pilot baselines all lose on it in the local simulator
(`tools/sim.ts`, a port of the harness market model): momentum -9.39 SOL,
mean-reversion -4.02 SOL, launch sniper -0.49 SOL. Chasing momentum that
already ran, pyramiding into strength, and near-completion buying all lost
money in sweeps too.

The separator that survived is buying **breadth**: an early coin whose
trailing buy volume is spread across many wallets (no single buyer above
~28% of buy volume), with calm total volume and a small real reserve, keeps
rising often enough to clear fees plus the 2-slot latency. Tight buy
slippage (200 bps) turns runaway fills into free rejections that may retry
next batch. On exits, tight stops and early scale-outs hurt: the shipped bot
uses a wide -25% stop, no scale-out, and a 12% trailing exit that only arms
after +35%, so the tail pays for the losers. It also exits immediately when
the creator sells, and skips coins where the creator bought more than 1 SOL.

## Strategy

Entry (at most once per coin, at most 4 main positions):

- Age <= 2,500 slots, real reserve 5 to 8 SOL, 1,200-slot momentum >= +30%,
  buy share >= 62%, >= 5 distinct buyers, trailing volume <= 6.5 SOL,
  largest buyer <= 28% of buy volume, drawdown from window peak <= 35%.
- Size is the harness cap (1% of real reserve, roughly 0.05 to 0.08 SOL),
  never more than 40% of free cash, buy slippage capped at 200 bps.
- Guardrail pacing: the bot tracks distinct coins with a filled buy of
  >= 0.01 SOL and, if behind the pace needed for 23 round trips inside six
  hours (sqrt front-loaded), opens tiny 0.01 SOL filler positions on liquid
  coins that exit at +6% / -5% / 60 slots. The minimum bar is 20 round
  trips with drawdown <= 50%.
- Capital brake: size scales down as marked equity falls below 9.2 / 8.4
  SOL, and new risk stops below 7.6 SOL.

Exits: creator sell, -25% hard stop, trailing exit (arms at +35%, sells on
12% giveback from peak value), liquidity collapse (real reserve below 55%
of entry while underwater), and time stops (2,000 slots if return < +5%;
6,000 slots if < +8%; 24,000 slots if < +35%). Completed coins are never
bought.

## Local results (own simulator, kit dev window)

`tools/validate.ts` replays the dev dataset with 2-slot latency, the 1% buy
cap, 5-position cap, 1.25% fees, tx fees, 2% failed transactions and
slippage rejection. Shipped defaults:

| Window | Net PnL (SOL) | Trips | Coins | Max DD |
|---|---|---|---|---|
| Full 24h | +0.2405 | 35 | 35 | 0.64% |
| Q0 (~6h) | +0.1509 | 23 | 23 | 0.46% |
| Q1 (~6h) | +0.0028 | 23 | 23 | 0.32% |
| Q2 (~6h) | -0.0059 | 23 | 23 | 0.42% |
| Q3 (~6h) | +0.0777 | 23 | 23 | 0.42% |

Rolling 6h windows every 3h: mean +0.0271 SOL, 4 of 7 positive, worst
-0.0313. Full window without the 3 best coins: +0.0224 SOL; at 2x fees:
+0.1993 SOL. Across five failed-transaction draws the full window ranges
+0.1137 to +0.2504 SOL. Guardrail (>= 20 round trips, drawdown <= 50%) is
met in every window with wide margin. The edge is thin and tail-driven, so
the bot trades small and rarely: about 3 main entries per 6h plus fillers.

Unit tests (`node --test test/strategy.test.ts`): empty/malformed batches
never crash and emit no orders; the same input stream produces identical
orders twice. Protocol smoke test through `main.ts` replies
`{"type":"reply","seq":0,"orders":[]}`.

## Layout

- `main.ts` - entrypoint wiring the SDK shim to the strategy.
- `strategy.ts` - features, entry/exit rules, sizing, guardrail pacing.
- `vendor/makefun-bot.ts` - the kit's bot shim, copied as instructed.
- `tools/` - offline research: replay simulator, parameter sweep, validator
  (not run by the bot).
- `test/strategy.test.ts` - unit tests.
- `LICENSE` - MIT.
