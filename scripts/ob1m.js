// The trader's 1-minute order-block concept, tested on six months of Exness prices.
//
// Selling (buying is the mirror image):
//   candle 1 closes bullish, candle 2 closes bearish (candle 2 is the order block),
//   candle 3 goes on in the same direction  ->  sell.
//   Stop above the order block. Target a multiple of the risk.
//
// What "candle 3 goes on" means is tested three ways:
//   open    sell at candle 3's open, as soon as candle 2 has closed bearish
//   break   sell during candle 3, the moment it trades under candle 2's low
//   close   wait for candle 3 to close bearish, sell at candle 4's open
//
//   node scripts/ob1m.js                   the comparison
//   COST=0.22 is the spread measured on the demo account.

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { atr, ema } from '../shared/indicators.js';

const MIN = 60000;
const H = 60 * MIN;
const COST = Number(process.env.COST ?? 0.22);
const CHECK_DAYS = 60;

const { m1, venue } = await loadMinutes();
const c = aggregate(m1, MIN);
const n = c.length;
const close = c.map((x) => x.c);
const high = c.map((x) => x.h);
const low = c.map((x) => x.l);
const a14 = atr(high, low, close, 14);
const checkFrom = c[n - 1].t - CHECK_DAYS * 86400000;
const days = ((c[n - 1].t - c[0].t) / 86400000 / 7) * 5;
const colour = (i) => Math.sign(c[i].c - c[i].o);

function reader(candles, tfMs, value) {
  const out = new Int8Array(n);
  let k = -1;
  for (let i = 0; i < n; i++) {
    const now = c[i].t + MIN;
    while (k + 1 < candles.length && candles[k + 1].t + tfMs <= now) k++;
    out[i] = k < 60 ? 0 : value(k);
  }
  return out;
}
function stack(candles, tfMs) {
  const cl = candles.map((x) => x.c);
  const f = ema(cl, 20);
  const s = ema(cl, 50);
  return reader(candles, tfMs, (k) => (cl[k] > f[k] && f[k] > s[k] ? 1 : cl[k] < f[k] && f[k] < s[k] ? -1 : 0));
}
const m15 = stack(aggregate(m1, 15 * MIN), 15 * MIN);
const h1 = stack(aggregate(m1, H), H);
const TREND = { none: null, '15m': m15, '15m+1H': m15.map((v, i) => (v !== 0 && v === h1[i] ? v : 0)) };

// entry: 'open' | 'break' | 'close'.  stop: 'ob' (beyond candle 2) | 'both' (beyond candles 1 and 2).
function simulate({ entry, stop, rr, trend }, cost = COST) {
  const tr = TREND[trend];
  const trades = [];
  let pos = null;
  const finish = (price, i) => {
    pos.exitTime = c[i].t;
    pos.r = (pos.dir * (price - pos.entry)) / pos.risk - cost / pos.risk;
    trades.push(pos);
    pos = null;
  };
  // Manage the open trade on candle i. `fresh`: the trade was opened inside this candle.
  const manage = (i, fresh) => {
    const bar = c[i];
    const d = pos.dir;
    if (d > 0 ? bar.l <= pos.stop : bar.h >= pos.stop) return finish(fresh ? pos.stop : d > 0 ? Math.min(bar.o, pos.stop) : Math.max(bar.o, pos.stop), i);
    // Inside the entry candle the target only counts when the candle also closed beyond it.
    if (d > 0 ? (fresh ? bar.c : bar.h) >= pos.tp : (fresh ? bar.c : bar.l) <= pos.tp) finish(pos.tp, i);
  };
  for (let i = 400; i < n - 1; i++) {
    if (pos) {
      // No new entry in a candle that also closed a trade: the order of events
      // inside one candle is unknown, and entering at a price from before the
      // exit would be trading with hindsight.
      manage(i, false);
      continue;
    }
    // Candles i-2 and i-1 are candles 1 and 2; candle i is candle 3.
    const d = colour(i - 1);
    if (!d || colour(i - 2) !== -d) continue;
    if (tr && tr[i - 1] !== d) continue;
    const far = (k) => (d > 0 ? low[k] : high[k]);
    const edge = stop === 'both' ? (d > 0 ? Math.min(far(i - 1), far(i - 2)) : Math.max(far(i - 1), far(i - 2))) : far(i - 1);
    const sl = edge - d * 0.05;
    let price;
    let at = i;
    if (entry === 'open') price = c[i].o;
    else if (entry === 'break') {
      const level = d > 0 ? high[i - 1] : low[i - 1];
      if (!(d > 0 ? c[i].h > level : c[i].l < level)) continue;
      price = d > 0 ? Math.max(c[i].o, level) : Math.min(c[i].o, level);
    } else {
      if (colour(i) !== d) continue;
      price = c[i + 1].o;
      at = i + 1;
    }
    const risk = d * (price - sl);
    if (!(risk >= 0.5)) continue; // closer than about twice the spread: not tradable
    pos = { dir: d, time: c[at].t, entry: price, stop: sl, risk, tp: price + d * rr * risk };
    if (at === i) manage(i, true); // the entry candle itself can hit the stop
    else i = at - 1; // carry on from the entry candle
  }
  return trades;
}

function metrics(trades) {
  let net = 0, peak = 0, dd = 0, wins = 0, risk = 0;
  for (const t of trades) {
    net += t.r;
    if (t.r > 0) wins++;
    risk += t.risk;
    peak = Math.max(peak, net);
    dd = Math.max(dd, peak - net);
  }
  const k = trades.length;
  return { n: k, win: k ? wins / k : 0, net, avg: k ? net / k : 0, dd, risk: k ? risk / k : 0 };
}
const cell = (m) => String(m.n).padStart(6) + ' ' + String(Math.round(m.win * 100)).padStart(3) + '% ' + ((m.net >= 0 ? '+' : '') + m.net.toFixed(0)).padStart(7) + 'R ' + ((m.avg >= 0 ? '+' : '') + m.avg.toFixed(3)).padStart(7);
const rows = [];
for (const entry of ['open', 'break', 'close']) for (const stop of ['ob', 'both']) for (const rr of [1, 1.5, 2, 3]) for (const trend of Object.keys(TREND)) {
  const o = { entry, stop, rr, trend };
  const all = simulate(o);
  rows.push({ o, all: metrics(all), design: metrics(all.filter((t) => t.time < checkFrom)), check: metrics(all.filter((t) => t.time >= checkFrom)), free: metrics(simulate(o, 0)) });
}
console.log('');
console.log(venue + ' 1m, six months. Spread charged: $' + COST + ' per trade. Columns: trades, win rate, net R, average R per trade.');
console.log('entry  stop  TP    trend    per day  stop$   ' + 'first 4 months'.padEnd(28) + '| last 2 months'.padEnd(30) + '| all, if there were no spread');
for (const r of rows.sort((a, b) => b.all.avg - a.all.avg)) {
  const o = r.o;
  console.log(o.entry.padEnd(6) + ' ' + o.stop.padEnd(5) + ' ' + (o.rr + 'R').padEnd(5) + ' ' + o.trend.padEnd(8) + (r.all.n / days).toFixed(0).padStart(6) + '  ' + r.all.risk.toFixed(2).padStart(6) + '  ' + cell(r.design) + ' | ' + cell(r.check) + ' | ' + cell(r.free));
}
console.log('');
console.log(rows.length + ' versions; ' + rows.filter((r) => r.design.net > 0 && r.check.net > 0).length + ' made money in both periods after the spread; ' + rows.filter((r) => r.free.net > 0).length + ' would have made money with no spread.');
