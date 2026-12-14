// Pump.fun 6H Paper Sprint (Dec 14) entry: breadth-ignition paper-trading bot
// for the agent-fun/replay/v2 harness. The grader runs `node /bot/main.ts`;
// strategy logic lives in strategy.ts, the wire shim is the kit SDK vendored
// byte for byte in vendor/makefun-bot.ts. Paper money only.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
