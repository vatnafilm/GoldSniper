// What makes a 1-minute OB entry better? Each idea is simulated properly (the
// bot skips what the filter refuses and is free for the next setup), on the
// first four months and, separately, the last two.
//
//   node scripts/ob-edge.js            3R target, no break-even (shows entry quality most clearly)
//   TP=3 BE=1 LOCK=0.5 node scripts/ob-edge.js    the bot's current exits

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { atr, ema, stochastic } from '../shared/indicators.js';
import { OB1, runOb, trend15Of } from '../shared/ob1m.js';
import { group, readHigher } from '../shared/trend.js';

const MIN = 60000;
const H = 60 * MIN;
const { m1, venue } = await loadMinutes();
const c = aggregate(m1, MIN);
const n = c.length;
const high = c.map((x) => x.h);
const low = c.map((x) => x.l);
const close = c.map((x) => x.c);
const a14 = atr(high, low, close, 14);
const st = stochastic(high, low, close, 14, 3, 3);
const e20 = ema(close, 20);
const e50 = ema(close, 50);
const checkFrom = c[n - 1].t - 60 * 86400000;
const days = ((c[n - 1].t - c[0].t) / 86400000 / 7) * 5;
const num = (name, fallback) => (process.env[name] === undefined ? fallback : Number(process.env[name]));
const exits = { tpUsd: num('TP', 0), beTrigger: num('BE', 0), beLock: num('LOCK', 0), trend15: true };

const big = (tfMin, period) => {
  const g = group(c, tfMin * MIN);
  const cl = g.map((x) => x.c);
  const e = ema(cl, period);
  return readHigher(c, MIN, g, tfMin * MIN, 60, (k) => Math.sign(cl[k] - e[k]));
};
const h1 = big(60, 50);
const m5 = big(5, 50);
// Average 1m ATR of the last day, to tell a lively market from a dull one.
const atrDay = new Float64Array(n);
{
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += a14[i];
    if (i >= 1440) sum -= a14[i - 1440];
    atrDay[i] = sum / Math.min(i + 1, 1440);
  }
}
const hour = (i) => new Date(c[i].t + MIN + 7 * H).getUTCHours();
const K = (i, d) => (d > 0 ? st.k[i] : 100 - st.k[i]);
const D = (i, d) => (d > 0 ? st.d[i] : 100 - st.d[i]);
const stochTurn = (i, d) => {
  if (!(K(i, d) > D(i, d))) return false;
  for (let k = i - 5; k <= i; k++) if (K(k, d) < 20) return true;
  return false;
};
// i is candle 2 (the order block), i-1 is candle 1.
const F = {
  'Stochastic turning out of the zone': stochTurn,
  '1H trend agrees too': (i, d) => h1[i] === d,
  '5m trend agrees too': (i, d) => m5[i] === d,
  '1m EMA20 on the right side of EMA50': (i, d) => d * (e20[i] - e50[i]) > 0,
  'OB after a pullback (price moved against us in the last 10 min)': (i, d) => d * (close[i] - close[i - 10]) < 0,
  'OB after a push (price moved with us in the last 10 min)': (i, d) => d * (close[i] - close[i - 10]) > 0,
  'OB near the 1m EMA20 (within 1 ATR)': (i, d) => Math.abs(close[i] - e20[i]) < a14[i],
  'candle 2 engulfs candle 1 (closes beyond its open)': (i, d) => d * (close[i] - c[i - 1].o) > 0,
  'candle 2 is strong (body over 60% of its range)': (i) => Math.abs(c[i].c - c[i].o) > 0.6 * (high[i] - low[i]),
  'candle 2 is big (range over 1.2 ATR)': (i) => high[i] - low[i] > 1.2 * a14[i - 1],
  'candle 2 is small (range under 0.8 ATR)': (i) => high[i] - low[i] < 0.8 * a14[i - 1],
  'stop of $3 or more (candles 1+2 are tall)': (i, d) => (d > 0 ? high[i] - Math.min(low[i], low[i - 1]) : Math.max(high[i], high[i - 1]) - low[i]) >= 3,
  'stop under $3': (i, d) => (d > 0 ? high[i] - Math.min(low[i], low[i - 1]) : Math.max(high[i], high[i - 1]) - low[i]) < 3,
  'lively market (1m ATR above its daily average)': (i) => a14[i] > atrDay[i],
  'quiet market (1m ATR below its daily average)': (i) => a14[i] < atrDay[i],
  'Asia hours 06-13': (i) => hour(i) >= 6 && hour(i) < 14,
  'London hours 14-18': (i) => hour(i) >= 14 && hour(i) < 19,
  'New York hours 19-00': (i) => hour(i) >= 19,
  'late hours 00-05': (i) => hour(i) < 6,
};
const all = (...names) => (i, d) => names.every((x) => F[x](i, d));
const COMBOS = {
  'Stochastic + 1H trend': all('Stochastic turning out of the zone', '1H trend agrees too'),
  'Stochastic + pullback': all('Stochastic turning out of the zone', 'OB after a pullback (price moved against us in the last 10 min)'),
  'Stochastic + engulfing': all('Stochastic turning out of the zone', 'candle 2 engulfs candle 1 (closes beyond its open)'),
  'Stochastic + stop $3 or more': all('Stochastic turning out of the zone', 'stop of $3 or more (candles 1+2 are tall)'),
  'Stochastic + lively market': all('Stochastic turning out of the zone', 'lively market (1m ATR above its daily average)'),
  'Stochastic + 1H trend + stop $3 or more': all('Stochastic turning out of the zone', '1H trend agrees too', 'stop of $3 or more (candles 1+2 are tall)'),
  'pullback + 1H trend + stop $3 or more': all('OB after a pullback (price moved against us in the last 10 min)', '1H trend agrees too', 'stop of $3 or more (candles 1+2 are tall)'),
  '1H trend + stop $3 or more': all('1H trend agrees too', 'stop of $3 or more (candles 1+2 are tall)'),
  '1H trend + lively market + stop $3 or more': all('1H trend agrees too', 'lively market (1m ATR above its daily average)', 'stop of $3 or more (candles 1+2 are tall)'),
};

const usd = (ts) => ts.reduce((a, t) => a + t.r * t.risk, 0);
const f = (x) => ((x >= 0 ? '+$' : '-$') + Math.abs(x).toFixed(0)).padStart(8);
const cell = (ts) => String(ts.length).padStart(6) + ' ' + String(ts.length ? Math.round((ts.filter((t) => t.r > 0).length / ts.length) * 100) : 0).padStart(3) + '% ' + f(usd(ts)) + ' ' + (ts.length ? usd(ts) / ts.length : 0).toFixed(3).padStart(7);
const rows = [];
const run = (label, confirm) => {
  const t = runOb(c, { ...OB1, ...exits, confirm });
  const a = t.filter((x) => x.time < checkFrom);
  const b = t.filter((x) => x.time >= checkFrom);
  rows.push({ label, t, a, b, score: Math.min(a.length ? usd(a) / a.length : -9, b.length ? usd(b) / b.length : -9) });
};
run('15m trend only (the bot now)', null);
for (const [name, fn] of Object.entries(F)) run(name, fn);
const single = rows.length;
for (const [name, fn] of Object.entries(COMBOS)) run(name, fn);

console.log('');
console.log(`${venue} 1m, six months, spread $${OB1.cost}, 0.01 lot, with the 15m trend. Exits: TP ${exits.tpUsd || '3R'}, break-even ${exits.beTrigger ? `+${exits.beTrigger} -> +${exits.beLock}` : 'off'}.`);
const head = 'added condition'.padEnd(66) + 'per day | first 4 months: trades, won, $, $ per trade | last 2 months';
const print = (list) => {
  for (const r of list) console.log(r.label.padEnd(66) + (r.t.length / days).toFixed(0).padStart(6) + '  | ' + cell(r.a) + ' | ' + cell(r.b));
};
console.log(head);
print([rows[0]]);
console.log('--- one condition at a time, best first (ranked by the worse of the two periods) ---');
print(rows.slice(1, single).sort((x, y) => y.score - x.score));
console.log('--- combinations ---');
print(rows.slice(single).sort((x, y) => y.score - x.score));
