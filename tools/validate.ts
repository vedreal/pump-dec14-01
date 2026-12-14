// Validate shipped defaults: full dev, quarters, rolling 6h windows, fail keys, 2x fees.
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';
import { createStrategy, DEFAULT_PARAMS } from '../strategy.ts';
const K = process.env.KIT!;
const ds = loadDataset(K);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));
const s0 = ds.events[0].slot, s1 = ds.events[ds.events.length - 1].slot;
function subset(a: number, b: number): Dataset {
  const events = ds.events.filter((e: any) => e.slot >= a && e.slot < b);
  const batches: { slot: number; events: any[] }[] = [];
  for (const e of events) { const t = batches[batches.length - 1]; if (t && t.slot === e.slot) t.events.push(e); else batches.push({ slot: e.slot, events: [e] }); }
  return { sha256: ds.sha256, events, endSlot: b, batches };
}
const run = (d: Dataset, fk: bigint | null, feeMult = 1n) => simulate(d, hello, createStrategy(DEFAULT_PARAMS), { failKey: fk, feeMultiplier: feeMult });
for (const fk of [null, 11n, 22n, 33n, 44n]) {
  const r = run(ds, fk);
  const pnl = r.trips.map((t) => Number(t.pnl) / 1e9).sort((a, b) => b - a);
  console.log(`full failKey=${String(fk)} net ${(Number(r.netPnl) / 1e9).toFixed(4)} fills ${r.fills} coins ${r.mints} trips ${r.trips.length} wins ${r.trips.filter((t) => t.pnl > 0n).length} dd ${r.maxDrawdown.toFixed(4)} exBest3 ${(Number(r.netPnl) / 1e9 - pnl.slice(0, 3).reduce((a, b) => a + b, 0)).toFixed(4)} rej ${r.rejected} failed ${r.failed}`);
}
const r2 = run(ds, 11n, 2n);
console.log(`full 2x fees net ${(Number(r2.netPnl) / 1e9).toFixed(4)}`);
const span = s1 - s0;
for (let i = 0; i < 4; i++) {
  const q = subset(s0 + (span * i) / 4, s0 + (span * (i + 1)) / 4);
  const nets = [11n, 22n, 33n].map((fk) => Number(run(q, fk).netPnl) / 1e9);
  const r = run(q, 11n);
  console.log(`Q${i} nets [${nets.map((x) => x.toFixed(4)).join(' ')}] trips ${r.trips.length} coins ${r.mints} dd ${r.maxDrawdown.toFixed(4)}`);
}
// rolling 6h windows every 3h
const roll: number[] = [];
for (let i = 0; i <= 6; i++) {
  const w = subset(s0 + (span * i) / 8, s0 + (span * (i + 2)) / 8);
  const nets = [11n, 22n].map((fk) => Number(run(w, fk).netPnl) / 1e9);
  const r = run(w, 11n);
  roll.push(nets.reduce((a, b) => a + b, 0) / nets.length);
  console.log(`roll6h[${i}] nets [${nets.map((x) => x.toFixed(4)).join(' ')}] trips ${r.trips.length} coins ${r.mints}`);
}
console.log(`roll mean ${(roll.reduce((a, b) => a + b, 0) / roll.length).toFixed(4)} positive ${roll.filter((x) => x > 0).length}/${roll.length}`);
