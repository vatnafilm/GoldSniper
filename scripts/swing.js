// Trading the 1-minute swings themselves: candidates for a busier scalping bot.
//
// A swing high is a candle whose high is above the highs of the N candles on
// each side (N = "swing"); it is known N candles later. Three ways to trade them:
//
//   break     buy when a 1m candle closes above the latest swing high
//             (sell: below the latest swing low). Stop behind the opposite swing.
//   pullback  in an up-structure (higher high and higher low), buy as soon as
//             a new higher low is confirmed. Stop under that low.
//   reverse   always in the market: flip to a buy on a close above the latest
//             swing high, flip to a sell on a close below the latest swing low.
//
//   node scripts/swing.js                  the comparison
//   node scripts/swing.js --pick "<label>" one candidate in detail
//   COST=0.22 is the spread measured on the demo account; change it with COST=...

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { atr, ema } from '../shared/indicators.js';
import { structure } from '../shared/smc.js';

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

// For each candle: the two latest swing highs and lows already known by then.
function swings(size) {
  const st = structure(c, size);
  const h1 = new Float64Array(n).fill(NaN); // latest swing high
  const h2 = new Float64Array(n).fill(NaN); // the one before it
  const l1 = new Float64Array(n).fill(NaN);
  const l2 = new Float64Array(n).fill(NaN);
  const newLow = new Uint8Array(n); // a swing low became known at this candle
  const newHigh = new Uint8Array(n);
  let a = NaN, b = NaN, x = NaN, y = NaN;
  for (let i = 0; i < n; i++) {
    const p = i - size;
    if (p >= 0) {
      if (st.high[p]) { b = a; a = high[p]; newHigh[i] = 1; }
      if (st.low[p]) { y = x; x = low[p]; newLow[i] = 1; }
    }
    h1[i] = a; h2[i] = b; l1[i] = x; l2[i] = y;
  }
  return { h1, h2, l1, l2, newLow, newHigh };
}
const SW = { 2: swings(2), 3: swings(3), 5: swings(5) };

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
const h1s = stack(aggregate(m1, H), H);
const TREND = { none: null, '15m': m15, '15m+1H': m15.map((v, i) => (v !== 0 && v === h1s[i] ? v : 0)) };

// The setup completed by candle i: direction and stop price, or null.
function signal(rule, s, i) {
  if (rule === 'break' || rule === 'reverse') {
    if (close[i] > s.h1[i] && close[i - 1] <= s.h1[i - 1] && s.l1[i] < close[i]) return { dir: 1, stop: s.l1[i] };
    if (close[i] < s.l1[i] && close[i - 1] >= s.l1[i - 1] && s.h1[i] > close[i]) return { dir: -1, stop: s.h1[i] };
    return null;
  }
  // pullback: a higher low just confirmed inside an up-structure (mirror for sells)
  if (s.newLow[i] && s.l1[i] > s.l2[i] && s.h1[i] > s.h2[i] && close[i] > s.l1[i]) return { dir: 1, stop: s.l1[i] };
  if (s.newHigh[i] && s.h1[i] < s.h2[i] && s.l1[i] < s.l2[i] && close[i] < s.h1[i]) return { dir: -1, stop: s.h1[i] };
  return null;
}

const EXIT = { '1R': { rr: 1 }, '1.5R': { rr: 1.5 }, '2R': { rr: 2 }, 'trail swing': { trail: true } };

function simulate({ rule, swing, exit, trend }, cost = COST) {
  const s = SW[swing];
  const tr = TREND[trend];
  const ex = rule === 'reverse' ? { trail: true } : EXIT[exit];
  const trades = [];
  let pos = null;
  const closeAt = (price, i) => {
    pos.exitTime = c[i].t;
    pos.r = (pos.dir * (price - pos.entry)) / pos.risk - cost / pos.risk;
    trades.push(pos);
    pos = null;
  };
  for (let i = 400; i < n - 1; i++) {
    const bar = c[i];
    if (pos) {
      const d = pos.dir;
      if (d > 0 ? bar.l <= pos.stop : bar.h >= pos.stop) closeAt(d > 0 ? Math.min(bar.o, pos.stop) : Math.max(bar.o, pos.stop), i);
      else if (pos.tp !== null && (d > 0 ? bar.h >= pos.tp : bar.l <= pos.tp)) closeAt(pos.tp, i);
      else if (ex.trail) {
        // The stop follows the swings: under each new swing low (over each new swing high).
        const lvl = d > 0 ? s.l1[i] - 0.1 * a14[i] : s.h1[i] + 0.1 * a14[i];
        if (d * (lvl - pos.stop) > 0 && d * (bar.c - lvl) > 0) pos.stop = lvl;
      }
    }
    const sig = signal(rule, s, i);
    if (!sig) continue;
    if (pos) {
      // "reverse" flips on the opposite signal; the others hold one trade at a time.
      if (rule !== 'reverse' || sig.dir === pos.dir) continue;
      closeAt(bar.c, i);
    }
    if (tr && tr[i] !== sig.dir) continue;
    const entry = c[i + 1].o;
    const stop = sig.stop - sig.dir * 0.1 * a14[i];
    const risk = sig.dir * (entry - stop);
    // Skip stops that are too tight for the spread or too wide to be a scalp.
    if (!(risk > 0.6 * a14[i] && risk < 6 * a14[i])) continue;
    pos = { dir: sig.dir, time: c[i + 1].t, entry, stop, risk, tp: ex.rr ? entry + sig.dir * ex.rr * risk : null };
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
const cell = (m) => String(m.n).padStart(5) + ' ' + String(Math.round(m.win * 100)).padStart(3) + '% ' + ((m.net >= 0 ? '+' : '') + m.net.toFixed(0)).padStart(6) + 'R ' + ((m.avg >= 0 ? '+' : '') + m.avg.toFixed(3)).padStart(7);
const parts = (trades) => [trades.filter((t) => t.time < checkFrom), trades.filter((t) => t.time >= checkFrom)];
const labelOf = (o) => [o.rule, 'swing ' + o.swing, o.rule === 'reverse' ? 'flip' : o.exit, 'trend ' + o.trend].join(' | ');
const pick = process.argv.includes('--pick') ? process.argv[process.argv.indexOf('--pick') + 1] : null;

if (!pick) {
  const combos = [];
  for (const rule of ['break', 'pullback', 'reverse']) for (const swing of [2, 3, 5]) for (const exit of rule === 'reverse' ? ['flip'] : Object.keys(EXIT)) for (const trend of Object.keys(TREND)) combos.push({ rule, swing, exit, trend });
  const rows = combos.map((o) => {
    const all = simulate(o);
    const [a, b] = parts(all);
    const free = metrics(simulate(o, 0));
    return { o, design: metrics(a), check: metrics(b), all: metrics(all), free };
  });
  console.log('');
  console.log(venue + ' 1m, six months. Spread charged: $' + COST + ' per trade. Columns: trades, win rate, net R, average R per trade.');
  console.log('candidate'.padEnd(46) + 'per day  stop$  ' + 'first 4 months'.padEnd(27) + '| last 2 months'.padEnd(29) + '| all, if there were no spread');
  for (const r of rows.sort((a, b) => b.all.avg - a.all.avg)) console.log(labelOf(r.o).padEnd(46) + (r.all.n / days).toFixed(0).padStart(6) + '  ' + r.all.risk.toFixed(1).padStart(5) + '  ' + cell(r.design) + ' | ' + cell(r.check) + ' | ' + cell(r.free));
  const ok = rows.filter((r) => r.design.net > 0 && r.check.net > 0);
  console.log('');
  console.log(rows.length + ' candidates; ' + ok.length + ' made money in both periods after the spread; ' + rows.filter((r) => r.free.net > 0).length + ' would have made money with no spread at all.');
} else {
  const f = pick.split('|').map((x) => x.trim());
  const o = { rule: f[0], swing: Number(f[1].replace('swing ', '')), exit: f[2], trend: f[3].replace('trend ', '') };
  console.log('');
  console.log(labelOf(o));
  for (const cost of [0, 0.1, 0.15, 0.22, 0.3]) {
    const [a, b] = parts(simulate(o, cost));
    console.log('  spread $' + cost.toFixed(2) + ':  first 4 months ' + cell(metrics(a)) + '   last 2 months ' + cell(metrics(b)));
  }
  const trades = simulate(o);
  const hold = trades.map((t) => (t.exitTime - t.time) / MIN).sort((x, y) => x - y);
  console.log('  ' + (trades.length / days).toFixed(0) + ' trades per trading day, average stop $' + metrics(trades).risk.toFixed(2) + ', held ' + hold[Math.floor(hold.length / 2)] + ' min (typical), biggest drawdown ' + metrics(trades).dd.toFixed(0) + 'R');
}
