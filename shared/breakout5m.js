// 5m Breakout: the scalping rule found on 26 Nov 2026 (1,246 versions tested on
// six months of Exness 1m gold; this one held up on the two months it never saw).
//
// Buying (selling is the mirror image):
//   1. Trend: on the last closed 1H candle, close > EMA20 > EMA50 ('1h4h' also
//      wants the last closed 4H candle above its EMA50).
//   2. Hours: 07:00–20:00 UTC (London + New York) by default.
//   3. Entry: a closed 5m candle closes above the highest high of the `n` 5m
//      candles before it, the first to do so. Enter at the market right after.
//   4. Stop: `slAtr` x ATR(14, 5m) under that candle's close. No target.
//   5. Exit: after every closed 5m candle the stop moves up to `trailAtr` x ATR
//      under that candle's high, never down. Flat before the daily market break
//      (17:00 New York), like the backtest.
//
// Everything reads closed candles only, so the bot and the backtest agree.

import { atr, ema } from './indicators.js';
import { group, readHigher } from './trend.js';
import { dayAnchor } from './smc.js';

const MIN = 60000;
const M5 = 5 * MIN;
const HOUR = 60 * MIN;

export const B5M = {
  name: 'B5M',
  trend: '1h',
  session: 'ldny',
  n: 12, // 5m candles: 12 = one hour
  slAtr: 1.5,
  trailAtr: 3,
  volume: 0.03, // lots, one position
  maxDayLoss: 70, // dollars: no new entry that day once the day's loss reaches it
  cost: 0.25, // spread per trade, for the backtest
  minRisk: 0.3, // x ATR: skip when the price already ran most of the way to the stop
};
export const B5M_TRENDS = ['1h', '1h4h'];
export const B5M_SESSIONS = { ldny: [7, 20], ny: [12, 20], all: [0, 24] };
export const B5M_NS = [8, 12, 16, 24];
export const B5M_SL = [1.25, 1.5, 2];
export const B5M_TRAIL = [2.5, 3];

export function inSessionB5m(session, t) {
  const [a, b] = B5M_SESSIONS[session] ?? B5M_SESSIONS.ldny;
  const h = new Date(t).getUTCHours();
  return h >= a && h < b;
}

// Minutes left before the daily break (17:00 New York, which also starts the weekend).
export function minutesToBreak(t) {
  const m = Math.floor(t / MIN) % 1440;
  const a = dayAnchor(t) / MIN;
  return (a - m + 1440) % 1440;
}

// 5m candles from closed 1m candles. The newest one counts only when its last minute has closed.
export function fiveMinutes(c1) {
  const bars = group(c1, M5);
  const last = bars[bars.length - 1];
  if (last && c1[c1.length - 1].t < last.t + 4 * MIN) bars.pop();
  return bars;
}

// Indicators and the trend for each 5m candle.
export function prepareB5m(c1, c5, opt = B5M) {
  const cl = c5.map((x) => x.c);
  const hi = c5.map((x) => x.h);
  const lo = c5.map((x) => x.l);
  const h1 = group(c1, HOUR);
  const hc = h1.map((x) => x.c);
  const f1 = ema(hc, 20);
  const s1 = ema(hc, 50);
  const side1 = readHigher(c5, M5, h1, HOUR, 60, (k) => (hc[k] > f1[k] && f1[k] > s1[k] ? 1 : hc[k] < f1[k] && f1[k] < s1[k] ? -1 : 0));
  let trend = side1;
  if (opt.trend === '1h4h') {
    const h4 = group(c1, 4 * HOUR, dayAnchor);
    const e4 = ema(h4.map((x) => x.c), 50);
    const side4 = readHigher(c5, M5, h4, 4 * HOUR, 60, (k) => Math.sign(h4[k].c - e4[k]));
    trend = side1.map((v, i) => (v !== 0 && v === side4[i] ? v : 0));
  }
  return { cl, hi, lo, atr: atr(hi, lo, cl, 14), trend };
}

function range(p, from, to) {
  let H = -Infinity;
  let L = Infinity;
  for (let i = Math.max(0, from); i < to; i++) {
    if (p.hi[i] > H) H = p.hi[i];
    if (p.lo[i] < L) L = p.lo[i];
  }
  return { H, L };
}

// The direction candle k signals, or 0.
export function signalB5m(c5, p, k, opt = B5M) {
  if (k < opt.n + 2) return 0;
  const now = range(p, k - opt.n, k);
  const before = range(p, k - 1 - opt.n, k - 1);
  let d = 0;
  if (p.cl[k] > now.H && p.cl[k - 1] <= before.H) d = 1;
  else if (p.cl[k] < now.L && p.cl[k - 1] >= before.L) d = -1;
  if (!d || p.trend[k] !== d) return 0;
  if (!inSessionB5m(opt.session, c5[k].t + M5)) return 0;
  return d;
}

// What the rule sees after the last closed 5m candle, for the bot and the page.
export function b5mNow(c1, opt = B5M) {
  if (c1.length < 400) return null;
  const c5 = fiveMinutes(c1);
  if (c5.length < opt.n + 60) return null;
  const p = prepareB5m(c1, c5, opt);
  const k = c5.length - 1;
  const next = range(p, k - opt.n + 1, k + 1); // what the next 5m candle has to close beyond
  return {
    time: c5[k].t, // the 5m candle's start; it closed 5 minutes later
    close: p.cl[k],
    atr: p.atr[k],
    trend: p.trend[k],
    session: inSessionB5m(opt.session, c5[k].t + M5),
    signal: signalB5m(c5, p, k, opt),
    high: next.H,
    low: next.L,
    stopIfBuy: next.H - opt.slAtr * p.atr[k],
    stopIfSell: next.L + opt.slAtr * p.atr[k],
    barHigh: p.hi[k],
    barLow: p.lo[k],
  };
}

// The trailing stop after the last closed 5m candle, or null when it does not improve.
export function trailB5m(dir, stop, n, opt = B5M) {
  if (!n) return null;
  const next = dir > 0 ? n.barHigh - opt.trailAtr * n.atr : n.barLow + opt.trailAtr * n.atr;
  return dir * (next - stop) >= 0.1 ? next : null;
}

// The backtest: signals on closed 5m candles, entry at the next minute's open,
// exits checked minute by minute (the stop first when a minute touches both),
// trailed at each 5m close, flat before the daily break. One trade at a time.
export function runB5m(c1, opt = B5M) {
  const c5 = fiveMinutes(c1);
  const p = prepareB5m(c1, c5, opt);
  const n1 = c1.length;
  const out = [];
  let j = 0; // minute index
  let busyUntil = -1;
  for (let k = opt.n + 2; k < c5.length; k++) {
    const d = signalB5m(c5, p, k, opt);
    if (!d) continue;
    const end = c5[k].t + M5;
    while (j < n1 && c1[j].t < end) j++;
    if (j >= n1 || j <= busyUntil || c1[j].t - end >= 10 * MIN) continue;
    const entry = c1[j].o;
    const stop0 = p.cl[k] - d * opt.slAtr * p.atr[k];
    const risk = d * (entry - stop0);
    if (!(risk > opt.minRisk * p.atr[k]) || risk > 4 * p.atr[k]) continue;
    let stop = stop0;
    let exit = null;
    let reason = 'sl';
    let i = j;
    let kk = k;
    for (; i < n1; i++) {
      const b = c1[i];
      if (d > 0 ? b.l <= stop : b.h >= stop) {
        exit = d > 0 ? Math.min(b.o, stop) : Math.max(b.o, stop);
        reason = d * (stop - stop0) > 0 ? 'trail' : 'sl';
        break;
      }
      const gap = i + 1 < n1 && c1[i + 1].t - b.t > HOUR;
      if (gap || minutesToBreak(b.t + MIN) <= 1) {
        exit = b.c;
        reason = 'break';
        break;
      }
      if ((b.t + MIN) % M5 === 0) {
        while (kk + 1 < c5.length && c5[kk + 1].t + M5 <= b.t + MIN) kk++;
        if (c5[kk].t >= c5[k].t) {
          const next = d > 0 ? p.hi[kk] - opt.trailAtr * p.atr[kk] : p.lo[kk] + opt.trailAtr * p.atr[kk];
          if (d * (next - stop) > 0) stop = next;
        }
      }
    }
    if (exit == null) break;
    const move = d * (exit - entry) - opt.cost;
    out.push({ time: c1[j].t, exitTime: c1[i].t + MIN, dir: d, entry, exit, stop0, risk, reason, r: move / risk, usd: move * opt.volume * 100 });
    busyUntil = i;
  }
  return out;
}
