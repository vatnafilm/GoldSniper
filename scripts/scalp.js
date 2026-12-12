// One-minute scalping candidates on six months of Exness gold candles.
//
// Same method as scripts/trend.js: every candidate is a (trend, entry, stop,
// exit) combination, ranked on the first four months only; the last two months
// are kept aside and looked at afterwards.
//
//   node scripts/scalp.js                     the comparison
//   node scripts/scalp.js --pick "<label>"    one candidate in detail
//   COST=0.2 node scripts/scalp.js            another spread assumption (dollars per trade)

import { loadMinutes } from './data.js';
import { aggregate } from '../shared/orderflow.js';
import { atr, ema } from '../shared/indicators.js';
import { dayAnchor, firstAt } from '../shared/smc.js';

const MIN = 60000;
const H = 60 * MIN;
const COST = Number(process.env.COST ?? 0.3);
const CHECK_DAYS = 60;

const { m1, venue } = await loadMinutes();
const c = aggregate(m1, MIN);
const n = c.length;
const close = c.map((x) => x.c);
const high = c.map((x) => x.h);
const low = c.map((x) => x.l);
const e20 = ema(close, 20);
const e50 = ema(close, 50);
const a14 = atr(high, low, close, 14);
const checkFrom = c[n - 1].t - CHECK_DAYS * 86400000;

// Highest high / lowest low of the `len` candles before each candle.
function rolling(len) {
  const hi = new Float64Array(n).fill(Infinity);
  const lo = new Float64Array(n).fill(-Infinity);
  for (let i = len; i < n; i++) {
    let a = -Infinity;
    let b = Infinity;
    for (let k = i - len; k < i; k++) {
      if (high[k] > a) a = high[k];
      if (low[k] < b) b = low[k];
    }
    hi[i] = a;
    lo[i] = b;
  }
  return { hi, lo };
}
const R = { 5: rolling(5), 20: rolling(20), 60: rolling(60), 120: rolling(120) };

// ---- trend, from bigger candles that had closed by the end of 1m candle i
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
function side(candles, tfMs, period) {
  const e = ema(candles.map((x) => x.c), period);
  return reader(candles, tfMs, (k) => Math.sign(candles[k].c - e[k]));
}
const both = (a, b) => a.map((v, i) => (v !== 0 && v === b[i] ? v : 0));
const m15 = stack(aggregate(m1, 15 * MIN), 15 * MIN);
const h1 = stack(aggregate(m1, H), H);
const h4 = side(aggregate(m1, 4 * H, dayAnchor), 4 * H, 50);
const TREND = {
  '15m stack': m15,
  '1H stack': h1,
  '15m + 1H stack': both(m15, h1),
  '1H stack + 4H': both(h1, h4),
  'none': null,
};

// ---- entries: true when 1m candle i completes the setup in direction d
const turned = (i, d) => (d > 0 ? close[i] > c[i].o && close[i] > high[i - 1] : close[i] < c[i].o && close[i] < low[i - 1]);
const touched = (i, d, line, bars) => {
  for (let k = i - bars + 1; k <= i; k++) if (d > 0 ? low[k] <= line[k] : high[k] >= line[k]) return true;
  return false;
};
const broke = (len) => (i, d) => (d > 0 ? close[i] > R[len].hi[i] && close[i - 1] <= R[len].hi[i - 1] : close[i] < R[len].lo[i] && close[i - 1] >= R[len].lo[i - 1]);
const ENTRY = {
  'pullback EMA20': (i, d) => d * (e20[i] - e50[i]) > 0 && touched(i, d, e20, 3) && d * (close[i] - e20[i]) > 0 && turned(i, d),
  'pullback EMA50': (i, d) => touched(i, d, e50, 4) && d * (close[i] - e50[i]) > 0 && turned(i, d),
  'breakout 20m': broke(20),
  'breakout 1h': broke(60),
  'breakout 2h': broke(120),
  // One strong candle: at least 1.5 ATR tall, closing in its outer quarter, beyond the last 5 candles.
  'momentum candle': (i, d) => {
    const range = high[i] - low[i];
    if (range < 1.5 * a14[i - 1]) return false;
    return d > 0 ? close[i] >= high[i] - 0.25 * range && close[i] > R[5].hi[i] : close[i] <= low[i] + 0.25 * range && close[i] < R[5].lo[i];
  },
};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const STOP = {
  swing: (i, d) => close[i] - d * clamp(d > 0 ? close[i] - Math.min(R[5].lo[i], low[i]) + 0.25 * a14[i] : Math.max(R[5].hi[i], high[i]) - close[i] + 0.25 * a14[i], 0.75 * a14[i], 3 * a14[i]),
  '1.5 ATR': (i, d) => close[i] - d * 1.5 * a14[i],
  '3 ATR': (i, d) => close[i] - d * 3 * a14[i],
  '6 ATR': (i, d) => close[i] - d * 6 * a14[i],
};
const EXIT = { '1R': { rr: 1 }, '1.5R': { rr: 1.5 }, '2R': { rr: 2 }, '3R': { rr: 3 }, 'trail 3 ATR': { trail: 3 } };
const SESSIONS = { all: null, 'London+NY': (hr) => hr >= 14 || hr < 1, Asia: (hr) => hr >= 6 && hr < 14 };

function simulate({ trend, entry, stop, exit, session = 'all' }, cost = COST) {
  const tr = TREND[trend];
  const sig = ENTRY[entry];
  const stopAt = STOP[stop];
  const ex = EXIT[exit];
  const ses = SESSIONS[session];
  const trades = [];
  let pos = null;
  for (let i = 300; i < n - 1; i++) {
    const bar = c[i];
    if (pos) {
      const d = pos.dir;
      let out = null;
      if (d > 0 ? bar.l <= pos.stop : bar.h >= pos.stop) out = d > 0 ? Math.min(bar.o, pos.stop) : Math.max(bar.o, pos.stop);
      else if (pos.tp !== null && (d > 0 ? bar.h >= pos.tp : bar.l <= pos.tp)) out = pos.tp;
      if (out !== null) {
        pos.exitTime = bar.t;
        pos.r = (d * (out - pos.entry)) / pos.risk - cost / pos.risk;
        trades.push(pos);
        pos = null;
      } else if (ex.trail) pos.stop = d > 0 ? Math.max(pos.stop, bar.h - ex.trail * a14[i]) : Math.min(pos.stop, bar.l + ex.trail * a14[i]);
    }
    if (pos) continue;
    const d = tr ? tr[i] : sig(i, 1) ? 1 : sig(i, -1) ? -1 : 0;
    if (!d || !sig(i, d)) continue;
    if (ses && !ses(new Date(bar.t + MIN + 7 * H).getUTCHours())) continue;
    const entryPrice = c[i + 1].o;
    const s = stopAt(i, d);
    const risk = d * (entryPrice - s);
    if (!(risk > 0.4 * a14[i])) continue;
    pos = { dir: d, time: c[i + 1].t, entry: entryPrice, stop: s, risk, tp: ex.rr ? entryPrice + d * ex.rr * risk : null };
  }
  return trades;
}

function metrics(trades) {
  let net = 0;
  let peak = 0;
  let dd = 0;
  let wins = 0;
  let risk = 0;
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
const cell = (m) => String(m.n).padStart(5) + ' ' + String(Math.round(m.win * 100)).padStart(3) + '% ' + ((m.net >= 0 ? '+' : '') + m.net.toFixed(1)).padStart(8) + 'R ' + ((m.avg >= 0 ? '+' : '') + m.avg.toFixed(3)).padStart(7) + ' dd' + m.dd.toFixed(0).padStart(4);
const parts = (trades) => [trades.filter((t) => t.time < checkFrom), trades.filter((t) => t.time >= checkFrom)];
const labelOf = (o) => [o.trend, o.entry, 'stop ' + o.stop, o.exit, o.session && o.session !== 'all' ? o.session : null].filter(Boolean).join(' | ');
const day = (t) => new Date(t).toISOString().slice(0, 10);
const pick = process.argv.includes('--pick') ? process.argv[process.argv.indexOf('--pick') + 1] : null;

if (!pick) {
  const combos = [];
  for (const trend of Object.keys(TREND)) for (const entry of Object.keys(ENTRY)) for (const stop of Object.keys(STOP)) for (const exit of Object.keys(EXIT)) combos.push({ trend, entry, stop, exit });
  const rows = combos.map((o) => {
    const [a, b] = parts(simulate(o));
    return { o, design: metrics(a), check: metrics(b) };
  });
  let atrSum = 0;
  for (let i = n - 20000; i < n; i++) atrSum += a14[i];
  console.log('');
  console.log(venue + ' 1m, ' + day(c[0].t) + ' to ' + day(c[n - 1].t) + '. Cost $' + COST + ' per trade. Recent 1m ATR about $' + (atrSum / 20000).toFixed(2) + '.');
  console.log('Design: up to ' + day(checkFrom) + '. Check: the two months after. Columns: trades, win rate, net R, average R per trade, biggest drawdown (R)');
  for (const keyName of ['trend', 'entry', 'stop', 'exit']) {
    console.log('');
    console.log('by ' + keyName + ': share of candidates that made money, and their average result per trade');
    for (const k of [...new Set(rows.map((r) => r.o[keyName]))]) {
      const g = rows.filter((r) => r.o[keyName] === k);
      const avg = (f) => g.reduce((s, r) => s + f(r), 0) / g.length;
      console.log('  ' + String(k).padEnd(20) + ' design: ' + String(Math.round(avg((r) => (r.design.net > 0 ? 1 : 0)) * 100)).padStart(3) + '% positive, avg ' + avg((r) => r.design.avg).toFixed(3).padStart(7) + 'R   check: ' + String(Math.round(avg((r) => (r.check.net > 0 ? 1 : 0)) * 100)).padStart(3) + '% positive, avg ' + avg((r) => r.check.avg).toFixed(3).padStart(7) + 'R   avg stop $' + avg((r) => r.design.risk).toFixed(1));
    }
  }
  const ranked = rows.filter((r) => r.design.n >= 200).sort((a, b) => b.design.avg - a.design.avg);
  console.log('');
  console.log('Top 15 on the DESIGN months (the check column was not used to choose them):');
  console.log('candidate'.padEnd(64) + 'design (4 months)'.padEnd(40) + '| check (last 2 months)');
  for (const r of ranked.slice(0, 15)) console.log(labelOf(r.o).padEnd(64) + cell(r.design) + ' | ' + cell(r.check) + '  stop $' + r.design.risk.toFixed(1));
  const pos = rows.filter((r) => r.design.net > 0);
  console.log('');
  console.log(rows.length + ' candidates; ' + pos.length + ' made money in design; of those, ' + pos.filter((r) => r.check.net > 0).length + ' also made money in the check months.');
} else {
  const f = pick.split('|').map((x) => x.trim().replace(/^stop /, ''));
  const o = { trend: f[0], entry: f[1], stop: f[2], exit: f[3], session: f[4] ?? 'all' };
  console.log('');
  console.log(labelOf(o));
  for (const cost of [0, 0.15, 0.2, 0.3, 0.5]) {
    const [a, b] = parts(simulate(o, cost));
    console.log('  cost $' + cost.toFixed(2) + ':  design ' + cell(metrics(a)) + '   check ' + cell(metrics(b)));
  }
  const trades = simulate(o);
  const [a, b] = parts(trades);
  const hold = trades.map((t) => (t.exitTime - t.time) / MIN).sort((x, y) => x - y);
  console.log('  avg stop $' + metrics(trades).risk.toFixed(2) + ', held ' + hold[Math.floor(hold.length / 2)] + ' min (typical), ' + (trades.length / ((c[n - 1].t - c[0].t) / 86400000 / 7 * 5)).toFixed(1) + ' trades per trading day');
  console.log('  buys ' + cell(metrics(trades.filter((t) => t.dir > 0))) + '   sells ' + cell(metrics(trades.filter((t) => t.dir < 0))));
  console.log('  by month:');
  for (let t0 = c[0].t; t0 < c[n - 1].t; t0 += 30.4 * 86400000) console.log('    ' + day(t0) + '  ' + cell(metrics(trades.filter((t) => t.time >= t0 && t.time < t0 + 30.4 * 86400000))));
  const hr = (t) => new Date(t.time + 7 * H).getUTCHours();
  console.log('  by session of entry (UTC+7):');
  for (const [name, g] of [['Asia 06-13', (x) => x >= 6 && x < 14], ['London 14-18', (x) => x >= 14 && x < 19], ['New York 19-00', (x) => x >= 19 || x < 1], ['late 01-05', (x) => x >= 1 && x < 6]]) console.log('    ' + name.padEnd(15) + cell(metrics(a.filter((t) => g(hr(t))))) + '   check ' + cell(metrics(b.filter((t) => g(hr(t))))));
}
