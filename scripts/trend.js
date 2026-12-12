// Trend-following strategies on three years of Exness 15-minute gold candles.
//
// Every candidate is a (trend, entry, stop, exit) combination. Candidates are
// ranked on the first two years only ("design" period); the last year is kept
// aside and looked at afterwards ("check" period), so a rule that merely fits
// the past shows up as one that falls apart in the check.
//
//   node scripts/sync-history.js 15m 1100     download the candles first
//   node scripts/trend.js                     the comparison
//   node scripts/trend.js --pick "<label>"    one candidate in detail

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { aggregate } from '../shared/orderflow.js';
import { atr, ema, rsi } from '../shared/indicators.js';
import { dayAnchor, firstAt } from '../shared/smc.js';

const MIN = 60000;
const H = 60 * MIN;
const TF = 15 * MIN;
const COST = Number(process.env.COST ?? 0.3); // spread + slippage per trade, dollars
const CHECK_DAYS = 365;

// Self-checks: DATA=<file in data/> uses other candles; UNTIL=<date> cuts the
// data off there (trades before the cut must not change: nothing may look ahead);
// WINDOW=<from>,<to> prints the trades of one stretch on their own.
const cols = JSON.parse(fs.readFileSync(path.join(config.dataDir, process.env.DATA ?? 'exness-15m.json'), 'utf8'));
if (process.env.UNTIL) {
  const cut = cols.t.findIndex((t) => t >= Date.parse(process.env.UNTIL));
  if (cut > 0) for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) cols[k] = cols[k].slice(0, cut);
}
cols.b = cols.t.map(() => 0);
const c = aggregate(cols, TF);
const n = c.length;
const close = c.map((x) => x.c);
const high = c.map((x) => x.h);
const low = c.map((x) => x.l);
const e20 = ema(close, 20);
const e50 = ema(close, 50);
const a14 = atr(high, low, close, 14);
const r14 = rsi(close, 14);
const checkFrom = c[n - 1].t - CHECK_DAYS * 86400000;

// ---- big trend, read from candles that had closed by the end of 15m candle i
function closedReader(candles, tfMs, value) {
  return (time) => {
    let k = firstAt(candles, time) - 1;
    while (k >= 0 && candles[k].t + tfMs > time) k--;
    return k < 60 ? 0 : value(k);
  };
}
function side(candles, tfMs, period) {
  const e = ema(candles.map((x) => x.c), period);
  return closedReader(candles, tfMs, (k) => Math.sign(candles[k].c - e[k]));
}
function stack(candles, tfMs, fast, slow) {
  const cl = candles.map((x) => x.c);
  const f = ema(cl, fast);
  const s = ema(cl, slow);
  return closedReader(candles, tfMs, (k) => (cl[k] > f[k] && f[k] > s[k] ? 1 : cl[k] < f[k] && f[k] < s[k] ? -1 : 0));
}
const h1 = aggregate(cols, H);
const h4 = aggregate(cols, 4 * H, dayAnchor);
const d1 = aggregate(cols, 24 * H, dayAnchor);
const both = (a, b) => (t) => (a(t) === b(t) ? a(t) : 0);
const TREND_FN = {
  '1H+4H EMA50': both(side(h1, H, 50), side(h4, 4 * H, 50)),
  '4H EMA50': side(h4, 4 * H, 50),
  '1H stack + 4H': both(stack(h1, H, 20, 50), side(h4, 4 * H, 50)),
  '4H + Daily': both(side(h4, 4 * H, 50), side(d1, 24 * H, 20)),
  'none': null,
};
const TREND = {};
for (const [name, f] of Object.entries(TREND_FN)) {
  const arr = new Int8Array(n);
  if (f) for (let i = 0; i < n; i++) arr[i] = f(c[i].t + TF);
  TREND[name] = arr;
}

// ---- entries: true when 15m candle i completes the setup in direction d
const hh = (i, len) => { let m = -Infinity; for (let k = i - len; k < i; k++) m = Math.max(m, high[k]); return m; };
const ll = (i, len) => { let m = Infinity; for (let k = i - len; k < i; k++) m = Math.min(m, low[k]); return m; };
const turned = (i, d) => (d > 0 ? close[i] > c[i].o && close[i] > high[i - 1] : close[i] < c[i].o && close[i] < low[i - 1]);
const touched = (i, d, line, bars) => {
  for (let k = i - bars + 1; k <= i; k++) if (d > 0 ? low[k] <= line[k] : high[k] >= line[k]) return true;
  return false;
};
const ENTRY = {
  // Price dips back to the 15m EMA20 and a candle turns back with the trend.
  'pullback EMA20': (i, d) => d * (e20[i] - e50[i]) > 0 && touched(i, d, e20, 3) && d * (close[i] - e20[i]) > 0 && turned(i, d),
  // A deeper dip, to the 15m EMA50.
  'pullback EMA50': (i, d) => touched(i, d, e50, 4) && d * (close[i] - e50[i]) > 0 && turned(i, d),
  // RSI dipped against the trend and turns back.
  'RSI dip': (i, d) => (d > 0 ? Math.min(r14[i - 1], r14[i - 2]) < 40 : Math.max(r14[i - 1], r14[i - 2]) > 60) && turned(i, d),
  // A close beyond the range of the last 5 hours / 12 hours.
  'breakout 5h': (i, d) => (d > 0 ? close[i] > hh(i, 20) && close[i - 1] <= hh(i - 1, 20) : close[i] < ll(i, 20) && close[i - 1] >= ll(i - 1, 20)),
  'breakout 12h': (i, d) => (d > 0 ? close[i] > hh(i, 48) && close[i - 1] <= hh(i - 1, 48) : close[i] < ll(i, 48) && close[i - 1] >= ll(i - 1, 48)),
};
// ---- stops: a price, set when the setup completes
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const STOP = {
  // Beyond the low of the last 5 candles, kept between 0.75 and 3 ATR away.
  swing: (i, d) => close[i] - d * clamp(d > 0 ? close[i] - ll(i + 1, 5) + 0.25 * a14[i] : hh(i + 1, 5) - close[i] + 0.25 * a14[i], 0.75 * a14[i], 3 * a14[i]),
  '1.5 ATR': (i, d) => close[i] - d * 1.5 * a14[i],
  '2.5 ATR': (i, d) => close[i] - d * 2.5 * a14[i],
};
// ---- exits: a fixed reward-to-risk, or a trailing stop with no target
const EXIT = { '1.5R': { rr: 1.5 }, '2R': { rr: 2 }, '3R': { rr: 3 }, 'trail 3 ATR': { trail: 3 }, '2R, stop to entry at 1R': { rr: 2, even: 1 } };
const SESSIONS = { all: null, 'London+NY': (hr) => hr >= 14 || hr < 1 };

export function simulate({ trend, entry, stop, exit, session = 'all', sides = 0 }) {
  const tr = TREND_FN[trend] ? TREND[trend] : null; // 'none': take both directions
  const sig = ENTRY[entry];
  const stopAt = STOP[stop];
  const ex = EXIT[exit];
  const ses = SESSIONS[session];
  const trades = [];
  let pos = null;
  for (let i = 260; i < n - 1; i++) {
    const bar = c[i];
    if (pos) {
      const d = pos.dir;
      let out = null;
      if (d > 0 ? bar.l <= pos.stop : bar.h >= pos.stop) out = d > 0 ? Math.min(bar.o, pos.stop) : Math.max(bar.o, pos.stop); // a gap through the stop fills at the open
      else if (pos.tp !== null && (d > 0 ? bar.h >= pos.tp : bar.l <= pos.tp)) out = pos.tp;
      if (out !== null) {
        pos.exit = out;
        pos.exitTime = bar.t;
        pos.r = (d * (out - pos.entry)) / pos.risk - COST / pos.risk;
        trades.push(pos);
        pos = null;
      } else {
        if (ex.trail) pos.stop = d > 0 ? Math.max(pos.stop, bar.h - ex.trail * a14[i]) : Math.min(pos.stop, bar.l + ex.trail * a14[i]);
        if (ex.even && d * (bar.c - pos.entry) >= ex.even * pos.risk) pos.stop = d > 0 ? Math.max(pos.stop, pos.entry) : Math.min(pos.stop, pos.entry);
      }
    }
    if (pos) continue;
    const d = tr ? tr[i] : sig(i, 1) ? 1 : sig(i, -1) ? -1 : 0;
    if (!d || (sides && d !== sides) || !sig(i, d)) continue;
    if (ses && !ses(new Date(bar.t + TF + 7 * H).getUTCHours())) continue;
    const entryPrice = c[i + 1].o;
    const s = stopAt(i, d);
    const risk = d * (entryPrice - s);
    if (!(risk > 0.4 * a14[i])) continue; // the open gapped to the stop
    pos = { dir: d, time: c[i + 1].t, entry: entryPrice, stop: s, risk, tp: ex.rr ? entryPrice + d * ex.rr * risk : null };
  }
  return trades;
}

export function metrics(trades) {
  let net = 0;
  let peak = 0;
  let dd = 0;
  let wins = 0;
  let gain = 0;
  let loss = 0;
  let risk = 0;
  for (const t of trades) {
    net += t.r;
    if (t.r > 0) { wins++; gain += t.r; } else loss -= t.r;
    risk += t.risk;
    peak = Math.max(peak, net);
    dd = Math.max(dd, peak - net);
  }
  const k = trades.length;
  return { n: k, win: k ? wins / k : 0, net, avg: k ? net / k : 0, dd, pf: loss ? gain / loss : 0, risk: k ? risk / k : 0 };
}
const cell = (m) => String(m.n).padStart(5) + ' ' + String(Math.round(m.win * 100)).padStart(3) + '% ' + ((m.net >= 0 ? '+' : '') + m.net.toFixed(1)).padStart(7) + 'R ' + ((m.avg >= 0 ? '+' : '') + m.avg.toFixed(2)).padStart(6) + ' dd' + m.dd.toFixed(0).padStart(3);
const parts = (trades) => [trades.filter((t) => t.time < checkFrom), trades.filter((t) => t.time >= checkFrom)];
const labelOf = (o) => [o.trend, o.entry, 'stop ' + o.stop, o.exit, o.session === 'all' || !o.session ? null : o.session].filter(Boolean).join(' | ');

const day = (t) => new Date(t).toISOString().slice(0, 10);
const pick = process.argv.includes('--pick') ? process.argv[process.argv.indexOf('--pick') + 1] : null;

if (!pick) {
  const combos = [];
  for (const trend of Object.keys(TREND)) {
    for (const entry of Object.keys(ENTRY)) {
      for (const stop of Object.keys(STOP)) {
        for (const exit of Object.keys(EXIT)) combos.push({ trend, entry, stop, exit, session: 'all' });
      }
    }
  }
  const rows = combos.map((o) => {
    const [a, b] = parts(simulate(o));
    return { o, design: metrics(a), check: metrics(b) };
  });
  console.log('');
  console.log('Exness ' + cols.symbol + ' 15m, ' + day(c[0].t) + ' to ' + day(c[n - 1].t) + '. Cost $' + COST + ' per trade. Stop first when a candle touches both.');
  console.log('Design period: up to ' + day(checkFrom) + ' (gold ' + c[260].c.toFixed(0) + ' -> ' + c[firstAt(c, checkFrom)].c.toFixed(0) + ').  Check period: after it (gold -> ' + c[n - 1].c.toFixed(0) + ').');
  console.log('Columns: trades, win rate, net R, average R per trade, biggest drawdown (R)');
  const groupBy = (keyName) => {
    console.log('');
    console.log('by ' + keyName + ': share of candidates that made money, and their average result per trade');
    const keys = [...new Set(rows.map((r) => r.o[keyName]))];
    for (const k of keys) {
      const g = rows.filter((r) => r.o[keyName] === k);
      const avg = (f) => g.reduce((s, r) => s + f(r), 0) / g.length;
      console.log('  ' + String(k).padEnd(26) + ' design: ' + String(Math.round(avg((r) => (r.design.net > 0 ? 1 : 0)) * 100)).padStart(3) + '% positive, avg ' + avg((r) => r.design.avg).toFixed(3).padStart(7) + 'R   check: ' + String(Math.round(avg((r) => (r.check.net > 0 ? 1 : 0)) * 100)).padStart(3) + '% positive, avg ' + avg((r) => r.check.avg).toFixed(3).padStart(7) + 'R');
    }
  };
  for (const k of ['trend', 'entry', 'stop', 'exit']) groupBy(k);
  // Rank on the design period only: average R per trade, with enough trades to mean something.
  const ranked = rows.filter((r) => r.design.n >= 150).sort((a, b) => b.design.avg - a.design.avg);
  console.log('');
  console.log('Top 15 on the DESIGN period (the check column was not used to choose them):');
  console.log('candidate'.padEnd(74) + 'design (2 years)'.padEnd(36) + '| check (last year)');
  for (const r of ranked.slice(0, 15)) console.log(labelOf(r.o).padEnd(74) + cell(r.design) + ' | ' + cell(r.check));
  // The same candidates ranked by how smooth the ride was: net R for each R of drawdown.
  const smooth = rows.filter((r) => r.design.n >= 150 && r.design.net > 0).sort((a, b) => b.design.net / b.design.dd - a.design.net / a.design.dd);
  console.log('');
  console.log('Top 12 on the DESIGN period by net R per R of drawdown (smoothest):');
  for (const r of smooth.slice(0, 12)) console.log(labelOf(r.o).padEnd(74) + cell(r.design) + ' | ' + cell(r.check));
  const pos = ranked.filter((r) => r.design.net > 0);
  console.log('');
  console.log(rows.length + ' candidates; ' + pos.length + ' made money in design; of those, ' + pos.filter((r) => r.check.net > 0).length + ' also made money in the check year.');
} else {
  const o = Object.fromEntries(['trend', 'entry', 'stop', 'exit', 'session'].map((k, i) => [k, pick.split('|').map((x) => x.trim().replace(/^stop /, ''))[i] ?? 'all']));
  const trades = simulate(o);
  console.log('');
  console.log(labelOf(o) + '   (cost $' + COST + ')');
  const [a, b] = parts(trades);
  console.log('  design ' + cell(metrics(a)) + '   check ' + cell(metrics(b)) + '   avg stop $' + metrics(trades).risk.toFixed(1) + '   profit factor ' + metrics(trades).pf.toFixed(2));
  console.log('  buys   ' + cell(metrics(trades.filter((t) => t.dir > 0))) + '   sells ' + cell(metrics(trades.filter((t) => t.dir < 0))));
  {
    const wins = trades.filter((t) => t.r > 0);
    const losses = trades.filter((t) => t.r <= 0);
    const avg = (g) => g.reduce((a, t) => a + t.r, 0) / (g.length || 1);
    const hold = trades.map((t) => (t.exitTime - t.time) / H).sort((x, y) => x - y);
    let streak = 0;
    let worst = 0;
    for (const t of trades) { streak = t.r > 0 ? 0 : streak + 1; worst = Math.max(worst, streak); }
    const weeks = (c[n - 1].t - c[260].t) / (7 * 86400000);
    const last = trades.slice(-60);
    console.log('  average win +' + avg(wins).toFixed(2) + 'R, average loss ' + avg(losses).toFixed(2) + 'R, biggest win +' + Math.max(...trades.map((t) => t.r)).toFixed(1) + 'R, longest losing run ' + worst + ' trades');
    console.log('  ' + (trades.length / weeks).toFixed(1) + ' trades a week; held for ' + hold[Math.floor(hold.length / 2)].toFixed(1) + ' hours (typical), ' + hold[Math.floor(hold.length * 0.9)].toFixed(0) + ' hours (long ones); stop distance on the last 60 trades: $' + (last.reduce((a, t) => a + t.risk, 0) / last.length).toFixed(1));
  }
  if (process.env.WINDOW) {
    const [w0, w1] = process.env.WINDOW.split(',').map((x) => Date.parse(x));
    const g = trades.filter((t) => t.time >= w0 && t.time < w1);
    console.log('  WINDOW ' + process.env.WINDOW + ': ' + cell(metrics(g)) + '   first: ' + g.slice(0, 3).map((t) => new Date(t.time).toISOString().slice(5, 16) + (t.dir > 0 ? ' B ' : ' S ') + t.entry.toFixed(2) + ' ' + t.r.toFixed(2)).join(' ; ') + '   last: ' + g.slice(-2).map((t) => new Date(t.time).toISOString().slice(5, 16) + ' ' + t.r.toFixed(2)).join(' ; '));
  }
  console.log('  by half-year:');
  for (let t0 = c[0].t; t0 < c[n - 1].t; t0 += 182.5 * 86400000) {
    const g = trades.filter((t) => t.time >= t0 && t.time < t0 + 182.5 * 86400000);
    const k0 = firstAt(c, t0);
    const k1 = Math.min(n - 1, firstAt(c, t0 + 182.5 * 86400000));
    console.log('    ' + day(t0) + '  gold ' + c[k0].c.toFixed(0).padStart(5) + ' -> ' + c[k1].c.toFixed(0).padStart(5) + '  ' + cell(metrics(g)) + '  avg stop $' + metrics(g).risk.toFixed(1));
  }
  console.log('  by session of entry (UTC+7):');
  const hr = (t) => new Date(t.time + 7 * H).getUTCHours();
  for (const [name, f] of [['Asia 06-13', (x) => x >= 6 && x < 14], ['London 14-18', (x) => x >= 14 && x < 19], ['New York 19-00', (x) => x >= 19 || x < 1], ['late 01-05', (x) => x >= 1 && x < 6]]) console.log('    ' + name.padEnd(15) + cell(metrics(a.filter((t) => f(hr(t))))) + '   check ' + cell(metrics(b.filter((t) => f(hr(t))))));
  for (const cost of [0.2, 0.5]) {
    const adj = trades.map((t) => ({ ...t, r: t.r + COST / t.risk - cost / t.risk }));
    const [x, y] = parts(adj);
    console.log('  with cost $' + cost.toFixed(2) + ':  design ' + cell(metrics(x)) + '   check ' + cell(metrics(y)));
  }
}
