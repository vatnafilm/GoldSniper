// Where does the order block sit? The trader's idea (2026-11-26): the bot often
// enters at an OB in the middle of a swing's range; take only OBs at a swing low
// (buy) / swing high (sell), or at support / resistance. Each filter is simulated
// inside the loop (the bot skips what it refuses and is free for the next OB),
// with the bot's current settings, on the first four months and the last two.
//
//   node scripts/ob-zone.js

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { OB1, runOb } from '../shared/ob1m.js';
import { swingLevels } from '../shared/trend1m.js';
import { structure } from '../shared/smc.js';

const MIN = 60000;
const { m1, venue } = await loadMinutes();
const c = aggregate(m1, MIN);
const n = c.length;
const checkFrom = c[n - 1].t - 60 * 86400000;
const last30 = c[n - 1].t - 30 * 86400000;
const days = ((c[n - 1].t - c[0].t) / 86400000 / 7) * 5;

// The bot's settings on 2026-11-26 (news pause cannot be simulated here).
const BOT = { tpUsd: 0, slUsd: 0, beTrigger: 1, beLock: 0.5, beTriggerR: 2, legs: 3, trend15: true, trend1h: false, trendX: false, minSl: 2, maxSl: 5, stoch: true, noSweep: false, skipFrom: 19, skipTo: 24 };
const base = { ...OB1, ...BOT };

// The OB's far edge: the low of candles 1 and 2 for a buy, the high for a sell. j = candle 2.
const edge = (j, d) => (d > 0 ? Math.min(c[j - 1].l, c[j].l) : Math.max(c[j - 1].h, c[j].h));

// Where the edge sits in the range of the last N candles: 0 = at the low, 1 = at the high (a buy's view; mirrored for a sell).
function place(j, d, N) {
  let hi = -Infinity;
  let lo = Infinity;
  for (let k = Math.max(0, j - N + 1); k <= j; k++) {
    hi = Math.max(hi, c[k].h);
    lo = Math.min(lo, c[k].l);
  }
  if (!(hi > lo)) return 0.5;
  const x = (edge(j, d) - lo) / (hi - lo);
  return d > 0 ? x : 1 - x;
}

// The OB makes the swing: its edge is the lowest low (highest high) of the N candles before it.
function atSwing(j, d, N) {
  const e = edge(j, d);
  for (let k = Math.max(0, j - 1 - N); k < j - 1; k++) if (d > 0 ? c[k].l < e : c[k].h > e) return false;
  return true;
}

// Inside the range between the latest confirmed swing low and swing high (size s): bottom part for a buy.
const SW = { 5: swingLevels(c, 5), 10: swingLevels(c, 10) };
function swingPlace(j, d, s) {
  const { h1, l1 } = SW[s];
  const hi = h1[j];
  const lo = l1[j];
  if (!(hi > lo)) return 0.5;
  const x = (edge(j, d) - lo) / (hi - lo);
  return d > 0 ? x : 1 - x;
}

// Support / resistance: older 1m swing lows (highs) of size 5 from the last `hours`, not the last 15 minutes.
const PIVOTS = {};
function pivots(size) {
  if (PIVOTS[size]) return PIVOTS[size];
  const st = structure(c, size);
  const lows = [];
  const highs = [];
  for (let p = 0; p < n; p++) {
    if (st.low[p]) lows.push(p);
    if (st.high[p]) highs.push(p);
  }
  return (PIVOTS[size] = { lows, highs });
}
function nearLevel(j, d, hours, tol, size = 5) {
  const e = edge(j, d);
  const pv = pivots(size);
  const list = d > 0 ? pv.lows : pv.highs;
  const from = j - hours * 60;
  // A swing at p is known at p + 5; keep those known by candle 1 and older than 15 minutes.
  let lo = 0;
  let hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] < from) lo = m + 1; else hi = m; }
  for (let q = lo; q < list.length; q++) {
    const p = list[q];
    if (p + size > j - 1 || p > j - 15) break;
    const lvl = d > 0 ? c[p].l : c[p].h;
    // The OB tested the level and held: its edge within `tol` of it, not far through.
    if (Math.abs(e - lvl) <= tol) return true;
  }
  return false;
}

const VARIANTS = {
  'now (no location filter)': null,
  'OB at swing low/high (10 candles)': (j, d) => atSwing(j, d, 10),
  'OB at swing low/high (20 candles)': (j, d) => atSwing(j, d, 20),
  'OB at swing low/high (30 candles)': (j, d) => atSwing(j, d, 30),
  'bottom third of last 30 candles': (j, d) => place(j, d, 30) <= 1 / 3,
  'bottom third of last 60 candles': (j, d) => place(j, d, 60) <= 1 / 3,
  'bottom quarter of last 60 candles': (j, d) => place(j, d, 60) <= 0.25,
  'bottom third of last 120 candles': (j, d) => place(j, d, 120) <= 1 / 3,
  'middle third of last 60 (to compare)': (j, d) => place(j, d, 60) > 1 / 3 && place(j, d, 60) < 2 / 3,
  'top third of last 60 (to compare)': (j, d) => place(j, d, 60) >= 2 / 3,
  'bottom third of swing range (swing 5)': (j, d) => swingPlace(j, d, 5) <= 1 / 3,
  'bottom third of swing range (swing 10)': (j, d) => swingPlace(j, d, 10) <= 1 / 3,
  'S/R: old swing within $0.5, last 4h': (j, d) => nearLevel(j, d, 4, 0.5),
  'S/R: old swing within $1, last 4h': (j, d) => nearLevel(j, d, 4, 1),
  'S/R: old swing within $1, last 12h': (j, d) => nearLevel(j, d, 12, 1),
  'swing (20) or S/R ($1, 4h)': (j, d) => atSwing(j, d, 20) || nearLevel(j, d, 4, 1),
  'bottom third (60) or S/R ($1, 4h)': (j, d) => place(j, d, 60) <= 1 / 3 || nearLevel(j, d, 4, 1),
};

function stats(trades) {
  let usd = 0, peak = 0, dd = 0;
  const entries = new Map();
  for (const t of trades.slice().sort((a, b) => a.exitTime - b.exitTime)) {
    const u = t.r * t.risk; // dollars at 0.01 lot, after the spread
    usd += u;
    peak = Math.max(peak, usd);
    dd = Math.max(dd, peak - usd);
    entries.set(t.signalTime, (entries.get(t.signalTime) ?? 0) + u);
  }
  const won = [...entries.values()].filter((x) => x > 0).length;
  return { n: entries.size, win: entries.size ? won / entries.size : 0, usd, dd };
}
const money = (x) => (x >= 0 ? '+$' : '-$') + Math.abs(x).toFixed(0);
const cell = (s) => `${String(s.n).padStart(5)} ${String(Math.round(s.win * 100)).padStart(3)}% ${money(s.usd).padStart(7)}`;

console.log(`\n${venue} 1m, ${days.toFixed(0)} trading days. The bot's settings: 15m trend, SL 2-5, Stochastic, 3 positions 1R/2R/3R, BE at 2R, no entries 19-24.`);
console.log('Columns: entries, entries in profit, dollars at 0.01 lot after the $0.22 spread.');
console.log('filter'.padEnd(42) + 'per day  ' + 'first 4 months'.padEnd(20) + '| last 2 months'.padEnd(22) + '| last 30 days'.padEnd(22) + '| drawdown');
for (const [name, f] of Object.entries(VARIANTS)) {
  const all = runOb(c, f ? { ...base, confirm: f } : base);
  const s = stats(all);
  console.log(name.padEnd(42) + (s.n / days).toFixed(1).padStart(6) + '   ' + cell(stats(all.filter((t) => t.time < checkFrom))) + ' | ' + cell(stats(all.filter((t) => t.time >= checkFrom))) + ' | ' + cell(stats(all.filter((t) => t.time >= last30))) + ' | ' + money(-s.dd).padStart(7));
}

// The S/R filter around the chosen numbers: does it hold, or was one setting lucky?
if (process.env.GRID) {
  console.log('\nS/R neighbourhood (with the Stochastic): swing size, hours back, distance');
  for (const size of [3, 5, 10]) for (const hours of [2, 4, 8]) for (const tol of [0.75, 1, 1.5]) {
    const all = runOb(c, { ...base, confirm: (j, d) => nearLevel(j, d, hours, tol, size) });
    const s = stats(all);
    console.log(`swing ${size} | ${hours}h | $${tol}`.padEnd(22) + (s.n / days).toFixed(1).padStart(6) + '   ' + cell(stats(all.filter((t) => t.time < checkFrom))) + ' | ' + cell(stats(all.filter((t) => t.time >= checkFrom))) + ' | drawdown ' + money(-s.dd));
  }
}

// The same filters without the Stochastic (the user switches it on and off).
console.log('\nWithout the Stochastic:');
for (const name of ['now (no location filter)', 'OB at swing low/high (20 candles)', 'bottom third of last 60 candles', 'middle third of last 60 (to compare)', 'S/R: old swing within $1, last 4h', 'bottom third (60) or S/R ($1, 4h)']) {
  const f = VARIANTS[name];
  const o = { ...base, stoch: false, ...(f ? { confirm: f } : {}) };
  const all = runOb(c, o);
  const s = stats(all);
  console.log(name.padEnd(42) + (s.n / days).toFixed(1).padStart(6) + '   ' + cell(stats(all.filter((t) => t.time < checkFrom))) + ' | ' + cell(stats(all.filter((t) => t.time >= checkFrom))) + ' | ' + cell(stats(all.filter((t) => t.time >= last30))) + ' | ' + money(-s.dd).padStart(7));
}
