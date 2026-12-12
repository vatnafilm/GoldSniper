// The 1-minute OB rule with a Stochastic confirmation, on six months of Exness prices.
// For a BUY the Stochastic is read on candle 2 (the order block); a SELL is the mirror.
//
//   node scripts/ob-stoch.js
//   TP=3 BE=1 LOCK=0.5 TREND=1 are the bot's current exits; change them to compare.

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { stochastic } from '../shared/indicators.js';
import { OB1, runOb } from '../shared/ob1m.js';

const { m1, venue } = await loadMinutes();
const c = aggregate(m1, 60000);
const n = c.length;
const high = c.map((x) => x.h);
const low = c.map((x) => x.l);
const close = c.map((x) => x.c);
const checkFrom = c[n - 1].t - 60 * 86400000;
const days = ((c[n - 1].t - c[0].t) / 86400000 / 7) * 5;
const num = (name, fallback) => (process.env[name] === undefined ? fallback : Number(process.env[name]));
const exits = { tpUsd: num('TP', 3), beTrigger: num('BE', 1), beLock: num('LOCK', 0.5), trend15: num('TREND', 1) === 1 };

// The reading turned so that "low" always means "good for the trade": for a
// sell, 100 - value. So "below 20" reads oversold for buys and overbought for sells.
const flip = (v, d) => (d > 0 ? v : 100 - v);
function confirms(period, smooth) {
  const s = stochastic(high, low, close, period, smooth, 3);
  const K = (i, d) => flip(s.k[i], d);
  const D = (i, d) => flip(s.d[i], d);
  const wasBelow = (i, d, level, back) => {
    for (let k = i - back; k <= i; k++) if (K(k, d) < level) return true;
    return false;
  };
  return {
    'in the zone: %K under 20 (over 80 for a sell)': (i, d) => K(i, d) < 20,
    'in the zone: %K under 30 (over 70)': (i, d) => K(i, d) < 30,
    'half: %K under 50 (over 50)': (i, d) => K(i, d) < 50,
    'crossing: %K crosses %D on candle 2': (i, d) => K(i, d) > D(i, d) && K(i - 1, d) <= D(i - 1, d),
    'crossing while under 50': (i, d) => K(i, d) > D(i, d) && K(i - 1, d) <= D(i - 1, d) && K(i, d) < 50,
    'turning: %K above %D': (i, d) => K(i, d) > D(i, d),
    'leaving the zone: under 20 in last 5, %K above %D now': (i, d) => wasBelow(i, d, 20, 5) && K(i, d) > D(i, d),
    'leaving the zone: under 30 in last 5, %K above %D now': (i, d) => wasBelow(i, d, 30, 5) && K(i, d) > D(i, d),
    'NOT stretched: %K under 80 (over 20)': (i, d) => K(i, d) < 80,
    'momentum: %K over 50 (under 50)': (i, d) => K(i, d) > 50,
    'momentum: %K over 80 (under 20)': (i, d) => K(i, d) > 80,
  };
}

const usd = (ts) => ts.reduce((a, t) => a + t.r * t.risk, 0);
const f = (x) => ((x >= 0 ? '+$' : '-$') + Math.abs(x).toFixed(0)).padStart(8);
const cell = (ts) => String(ts.length).padStart(6) + ' ' + String(ts.length ? Math.round((ts.filter((t) => t.r > 0).length / ts.length) * 100) : 0).padStart(3) + '% ' + f(usd(ts)) + ' ' + (ts.length ? usd(ts) / ts.length : 0).toFixed(3).padStart(7);
const rows = [];
const run = (label, confirm) => {
  const all = runOb(c, { ...OB1, ...exits, confirm });
  const free = runOb(c, { ...OB1, ...exits, confirm, cost: 0 });
  const a = all.filter((t) => t.time < checkFrom);
  const b = all.filter((t) => t.time >= checkFrom);
  rows.push({ label, all, a, b, free, per: all.length ? usd(all) / all.length : -9 });
};
run('no Stochastic (the bot now)', null);
for (const [period, smooth] of [[14, 3], [5, 3]]) for (const [name, fn] of Object.entries(confirms(period, smooth))) run(`(${period},${smooth},3) ${name}`, fn);

console.log('');
console.log(`${venue} 1m, six months, spread $${OB1.cost}, 0.01 lot. Exits: TP ${exits.tpUsd || '3R'}, break-even ${exits.beTrigger ? `+${exits.beTrigger} -> +${exits.beLock}` : 'off'}, 15m trend ${exits.trend15 ? 'on' : 'off'}.`);
console.log('confirmation'.padEnd(66) + 'per day | first 4 months: trades, won, $, $ per trade | last 2 months                  | $ per trade with no spread');
const base = rows[0];
for (const r of [base, ...rows.slice(1).sort((x, y) => y.per - x.per)]) {
  console.log(r.label.padEnd(66) + (r.all.length / days).toFixed(0).padStart(6) + '  | ' + cell(r.a) + ' | ' + cell(r.b) + ' | ' + (r.free.length ? usd(r.free) / r.free.length : 0).toFixed(3).padStart(7));
}
const good = rows.filter((r) => usd(r.a) > 0 && usd(r.b) > 0);
console.log('');
console.log(`${rows.length - 1} confirmations tested; ${good.length} made money in both periods after the spread.`);
