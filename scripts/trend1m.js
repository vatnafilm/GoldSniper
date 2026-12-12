// The user's "1m Trend" idea (2026-11-26): in an up-trend look only for buys;
// enter when a 1m candle closes above the latest swing high; two positions,
// TP1 $1 and TP2 $2 from the entry, stop $3 (mirror for sells in a down-trend).
//
// A swing high is a candle whose high is above the highs of the N candles on each
// side; it is known N candles later. Entry at the next candle's open (the moment
// the breaking candle has closed). One entry at a time. When one candle touches
// both the stop and a target, the stop is assumed first.
//
//   node scripts/trend1m.js                  the comparison
//   COST=0.22 is the spread per position measured on the demo account.

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { ema } from '../shared/indicators.js';
import { structure } from '../shared/smc.js';

const MIN = 60000;
const COST = Number(process.env.COST ?? 0.22);
const CHECK_DAYS = 60;
const TP_FIRST = process.env.TP_FIRST === '1';

const { m1, venue } = await loadMinutes();
const c = aggregate(m1, MIN);
const n = c.length;
const close = c.map((x) => x.c);
const high = c.map((x) => x.h);
const checkFrom = c[n - 1].t - CHECK_DAYS * 86400000;
const last30 = c[n - 1].t - 30 * 86400000;
const days = ((c[n - 1].t - c[0].t) / 86400000 / 7) * 5;

function swings(size) {
  const st = structure(c, size);
  const h1 = new Float64Array(n).fill(NaN);
  const h2 = new Float64Array(n).fill(NaN);
  const l1 = new Float64Array(n).fill(NaN);
  const l2 = new Float64Array(n).fill(NaN);
  let a = NaN, b = NaN, x = NaN, y = NaN;
  for (let i = 0; i < n; i++) {
    const p = i - size;
    if (p >= 0) {
      if (st.high[p]) { b = a; a = high[p]; }
      if (st.low[p]) { y = x; x = c[p].l; }
    }
    h1[i] = a; h2[i] = b; l1[i] = x; l2[i] = y;
  }
  return { h1, h2, l1, l2 };
}
const SW = { 2: swings(2), 3: swings(3), 5: swings(5), 10: swings(10) };

// Trend of a higher timeframe at 1m candle i: last closed candle against its EMA50.
function higher(tfMin) {
  const cs = aggregate(m1, tfMin * MIN);
  const cl = cs.map((x) => x.c);
  const e = ema(cl, 50);
  const out = new Int8Array(n);
  let k = -1;
  for (let i = 0; i < n; i++) {
    while (k + 1 < cs.length && cs[k + 1].t + tfMin * MIN <= c[i].t + MIN) k++;
    out[i] = k < 60 ? 0 : cl[k] > e[k] ? 1 : cl[k] < e[k] ? -1 : 0;
  }
  return out;
}
const e20 = ema(close, 20);
const e50 = ema(close, 50);
const e200 = ema(close, 200);
const t15 = higher(15);
const t1h = higher(60);
const t5 = higher(5);
const TREND = {
  none: () => 0,
  '1m EMA50': (i) => (close[i] > e50[i] ? 1 : close[i] < e50[i] ? -1 : 0),
  '1m EMA20>50': (i) => (close[i] > e20[i] && e20[i] > e50[i] ? 1 : close[i] < e20[i] && e20[i] < e50[i] ? -1 : 0),
  '1m EMA200': (i) => (close[i] > e200[i] ? 1 : close[i] < e200[i] ? -1 : 0),
  '1m HH+HL': null, // filled per swing size below
  '5m': (i) => t5[i],
  '15m': (i) => t15[i],
  '1H': (i) => t1h[i],
  '15m+1H': (i) => (t15[i] !== 0 && t15[i] === t1h[i] ? t15[i] : 0),
};

function simulate({ swing, trend, side, be, tp1 = 1, tp2 = 2, sl = 3 }, cost = COST) {
  const s = SW[swing];
  const tr = trend === '1m HH+HL'
    ? (i) => (s.h1[i] > s.h2[i] && s.l1[i] > s.l2[i] ? 1 : s.h1[i] < s.h2[i] && s.l1[i] < s.l2[i] ? -1 : 0)
    : TREND[trend];
  const entries = [];
  let pos = null;
  for (let i = 400; i < n - 1; i++) {
    const bar = c[i];
    if (pos) {
      const d = pos.dir;
      // Break-even for the second position, from the candle after the first target.
      if (pos.be != null) { pos.legs[1].stop = pos.be; pos.be = null; }
      for (const leg of pos.legs) {
        if (leg.exit != null) continue;
        const hitStop = d > 0 ? bar.l <= leg.stop : bar.h >= leg.stop;
        const hitTp = d > 0 ? bar.h >= leg.tp : bar.l <= leg.tp;
        // Both in one candle: the stop first, unless TP_FIRST=1 (the optimistic bound).
        if (hitStop && !(hitTp && TP_FIRST)) leg.exit = d > 0 ? Math.min(bar.o, leg.stop) : Math.max(bar.o, leg.stop);
        else if (hitTp) {
          leg.exit = leg.tp;
          if (be && leg.k === 1) pos.be = pos.entry + d * be;
        }
      }
      if (pos.legs.every((l) => l.exit != null)) {
        pos.usd = pos.legs.reduce((a, l) => a + d * (l.exit - pos.entry) - cost, 0);
        pos.win = pos.usd > 0;
        entries.push(pos);
        pos = null;
      }
    }
    if (pos) continue;
    let dir = 0;
    if (close[i] > s.h1[i] && close[i - 1] <= s.h1[i - 1]) dir = 1;
    else if (close[i] < s.l1[i] && close[i - 1] >= s.l1[i - 1]) dir = -1;
    if (!dir) continue;
    if (side === 'buy' && dir < 0) continue;
    if (trend !== 'none' && tr(i) !== dir) continue;
    const entry = c[i + 1].o;
    pos = { dir, time: c[i + 1].t, entry, legs: [{ k: 1, tp: entry + dir * tp1, stop: entry - dir * sl }, { k: 2, tp: entry + dir * tp2, stop: entry - dir * sl }] };
  }
  return entries;
}

function metrics(list) {
  let usd = 0, peak = 0, dd = 0, wins = 0, run = 0, worst = 0;
  for (const t of list) {
    usd += t.usd;
    if (t.usd > 0) { wins++; run = 0; } else worst = Math.max(worst, ++run);
    peak = Math.max(peak, usd);
    dd = Math.max(dd, peak - usd);
  }
  return { n: list.length, win: list.length ? wins / list.length : 0, usd, dd, worst };
}
const money = (x) => (x >= 0 ? '+$' : '-$') + Math.abs(x).toFixed(0);
const cell = (m) => `${String(m.n).padStart(5)} ${String(Math.round(m.win * 100)).padStart(3)}% ${money(m.usd).padStart(7)}`;

const rows = [];
for (const swing of [2, 3, 5, 10]) for (const trend of Object.keys(TREND)) for (const side of ['both', 'buy']) for (const be of [0, 0.1]) {
  const o = { swing, trend, side, be };
  const all = simulate(o);
  rows.push({ o, all: metrics(all), a: metrics(all.filter((t) => t.time < checkFrom)), b: metrics(all.filter((t) => t.time >= checkFrom)), m30: metrics(all.filter((t) => t.time >= last30)), free: metrics(simulate(o, 0)) });
}
console.log(`\n${venue} 1m, ${days.toFixed(0)} trading days. 2 × 0.01 lot, TP1 $1, TP2 $2, stop $3, spread $${COST} per position.`);
console.log('Columns: entries, entries in profit, dollars.  BE = second position\'s stop to entry +0.1 after TP1.');
console.log('version'.padEnd(40) + 'per day ' + 'first 4 months'.padEnd(20) + '| last 2 months'.padEnd(22) + '| last 30 days'.padEnd(22) + '| drawdown | no spread');
for (const r of rows.sort((x, y) => y.all.usd - x.all.usd)) {
  const label = `swing ${r.o.swing} | ${r.o.trend} | ${r.o.side === 'buy' ? 'buys only' : 'buy+sell'}${r.o.be ? ' | BE' : ''}`;
  console.log(label.padEnd(40) + (r.all.n / days).toFixed(1).padStart(6) + '  ' + cell(r.a) + ' | ' + cell(r.b) + ' | ' + cell(r.m30) + ' | ' + money(-r.all.dd).padStart(7) + ' | ' + money(r.free.usd).padStart(7));
}
const ok = rows.filter((r) => r.a.usd > 0 && r.b.usd > 0);
console.log(`\n${rows.length} versions; ${ok.length} made money in both periods after the spread; ${rows.filter((r) => r.free.usd > 0).length} would with no spread.`);

// The break-even point of this exit: win rate needed.
console.log('Per entry: both targets hit = +$3 - $0.44 = +$2.56; TP1 then stop = -$2 - $0.44 = -$2.44; stop = -$6 - $0.44 = -$6.44.');

// Other exits on the best entry filter, for comparison.
const best = rows.filter((r) => !r.o.be)[0].o;
console.log(`\nSame entries (${best.swing} | ${best.trend} | ${best.side}), other targets and stops:`);
for (const [tp1, tp2, sl] of [[1, 2, 3], [1, 2, 2], [1.5, 3, 3], [2, 4, 3], [3, 6, 3], [2, 4, 2], [3, 6, 4]]) {
  const all = simulate({ ...best, be: 0, tp1, tp2, sl });
  const a = metrics(all.filter((t) => t.time < checkFrom));
  const b = metrics(all.filter((t) => t.time >= checkFrom));
  console.log(`  TP ${tp1}/${tp2} SL ${sl}`.padEnd(22) + cell(a) + ' | ' + cell(b) + ' | drawdown ' + money(-metrics(all).dd));
}
