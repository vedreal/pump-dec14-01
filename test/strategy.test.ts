import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BotState, type Hello } from '../vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from '../strategy.ts';

const hello: Hello = {
  type: 'hello', protocol: 'agent-fun/replay/v2', seed: '42',
  universe: { program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', quote: 'SOL', mayhem: 'excluded', exclude_cashback: true, sample: { hash: 'sha256', modulus: 16, residue: 15 } },
  capital: { lamports: '10000000000' },
  caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
  latency_slots: 2,
  fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
};
const batch = (slot: number, events: any[] = []) => ({
  type: 'batch' as const, seq: slot, slot, events, marks: [], fills: [],
  account: { cash_lamports: '10000000000', positions: [] },
});

test('empty and malformed batches emit no orders and never crash', () => {
  const s = createStrategy(DEFAULT_PARAMS);
  const st = new BotState(hello);
  assert.deepEqual(s.onBatch(st, batch(1) as any), []);
  assert.deepEqual(s.onBatch(st, { ...batch(2), events: undefined } as any), []);
});

test('deterministic: same stream, same orders', () => {
  const mint = 'FdfDYUcHRar4ezebmC7dbYvFLjoFK7ceUy5WzHzvpump';
  const mk = () => {
    const s = createStrategy(DEFAULT_PARAMS);
    const st = new BotState(hello);
    const out: any[] = [];
    const evs: any[] = [{ event: 'CreateEvent', mint, creator: 'E1CrPhVtP9A7XWyAZQacdG5LxZSENRDm2FVrmV3Ndz1Y', slot: 10, block_time: 1000, virtual_quote_reserves: '30000000000', virtual_token_reserves: '1073000000000000', real_token_reserves: '793100000000000' }];
    out.push(s.onBatch(st, batch(10, evs) as any));
    for (let i = 0; i < 30; i++) {
      const rq = 5_000_000_000n + BigInt(i) * 10_000_000n;
      out.push(s.onBatch(st, batch(11 + i, [{
        event: 'TradeEvent', mint, slot: 11 + i, block_time: 1000 + i, is_buy: true,
        user: `Buyer${i % 9}1111111111111111111111111111111`.slice(0, 40),
        sol_amount: '100000000', virtual_quote_reserves: (30_000_000_000n + rq).toString(),
        virtual_token_reserves: '900000000000000', real_quote_reserves: rq.toString(),
      }]) as any));
    }
    return JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
  };
  assert.equal(mk(), mk());
});
