// Sweep strategy params on dev window: full 24h + four ~6h quarters, mean over fail keys.
// usage: node tools/sweep.ts '<base json>' '<grid json>' [top]
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';
import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';

const K = process.env.KIT!;
const ds = loadDataset(K);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));
const s0 = ds.events[0].slot, s1 = ds.events[ds.events.length - 1].slot;
function subset(a: number, b: number): Dataset {
  const events = ds.events.filter((e: any) => e.slot >= a && e.slot < b);
  const batches: { slot: number; events: any[] }[] = [];
  for (const e of events) {
    const t = batches[batches.length - 1];
    if (t && t.slot === e.slot) t.events.push(e); else batches.push({ slot: e.slot, events: [e] });
  }
  return { sha256: ds.sha256, events, endSlot: b, batches };
}
const quarters = [0, 1, 2, 3].map((i) => subset(s0 + ((s1 - s0) * i) / 4, s0 + ((s1 - s0) * (i + 1)) / 4));
const FAIL_KEYS = process.env.FAST ? [11n] : [11n, 22n, 33n];

export function evaluate(params: Params) {
  const qNets: number[] = []; let qTrips = 0, qCoins = 99, worstDd = 0;
  for (const q of quarters) {
    let sum = 0;
    for (const fk of FAIL_KEYS) {
      const r = simulate(q, hello, createStrategy(params), { failKey: fk });
      sum += Number(r.netPnl) / 1e9;
      qTrips = Math.min(qTrips === 0 ? 99 : qTrips, r.trips.length);
      qCoins = Math.min(qCoins, r.mints);
      worstDd = Math.max(worstDd, r.maxDrawdown);
    }
    qNets.push(sum / FAIL_KEYS.length);
  }
  let full = 0, fullTrips = 0, fullFills = 0, exBest = 0;
  for (const fk of FAIL_KEYS) {
    const r = simulate(ds, hello, createStrategy(params), { failKey: fk });
    const net = Number(r.netPnl) / 1e9;
    const pnl = r.trips.map((t) => Number(t.pnl) / 1e9).sort((a, b) => b - a);
    full += net / FAIL_KEYS.length;
    exBest += (net - (pnl[0] ?? 0) - (pnl[1] ?? 0) - (pnl[2] ?? 0)) / FAIL_KEYS.length;
    fullTrips = r.trips.length; fullFills = r.fills;
    worstDd = Math.max(worstDd, r.maxDrawdown);
  }
  const qMean = qNets.reduce((a, b) => a + b, 0) / 4;
  return { qNets, qMean, qWorst: Math.min(...qNets), full, exBest, fullTrips, fullFills, minQTrips: qTrips, minQCoins: qCoins, worstDd };
}

if (process.argv[1]?.endsWith('sweep.ts')) {
  const base = { ...DEFAULT_PARAMS, ...JSON.parse(process.argv[2] ?? '{}') } as Params;
  const grid = JSON.parse(process.argv[3] ?? '{}') as Record<string, unknown[]>;
  const top = Number(process.argv[4] ?? 25);
  const keys = Object.keys(grid);
  let combos: Record<string, unknown>[] = [{}];
  for (const k of keys) {
    const next: Record<string, unknown>[] = [];
    for (const c of combos) for (const v of grid[k]!) next.push({ ...c, [k]: v });
    combos = next;
  }
  const rows = combos.map((c) => ({ c, r: evaluate({ ...base, ...c } as Params) }));
  rows.sort((a, b) => (b.r.qMean + b.r.qWorst * 0.5) - (a.r.qMean + a.r.qWorst * 0.5));
  for (const { c, r } of rows.slice(0, top)) {
    console.log(`qMean ${r.qMean.toFixed(4)} qWorst ${r.qWorst.toFixed(4)} q [${r.qNets.map((x) => x.toFixed(3)).join(' ')}] full ${r.full.toFixed(4)} exBest3 ${r.exBest.toFixed(3)} trips ${r.fullTrips} minQTrips ${r.minQTrips} dd ${r.worstDd.toFixed(3)} ${JSON.stringify(c)}`);
  }
}
