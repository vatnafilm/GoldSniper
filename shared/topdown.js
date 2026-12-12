// Top-down Sweep: the rule found on 30 Nov 2026 (Exness 1m gold, six months).
//
// Buying (selling is the mirror image):
//   1. Bias: on the last closed 1H candle, close > EMA20 > EMA50.
//   2. Sweep: a 5m candle trades below the low of the last closed 15m candle
//      (`sweep: '1h'` uses the last closed 1H candle). That arms a pullback for
//      `wait` 5m candles; a 5m close under the 1H EMA50 cancels it.
//   3. Entry: while armed and in London + New York hours, a 5m candle closes
//      above the highest high of the 6 candles before it (market structure
//      shift). Enter at the market right after.
//   4. Stop: 0.10 under the lowest low of the pullback. Skipped when that is
//      less than `minSl` or more than `maxSl` dollars from the entry.
//   5. Three positions: TP1, TP2, TP3 at `tp1`, `tp2`, `tp3` times the risk.
//      After TP1 the others' stop goes to the entry; after TP2 the last one's
//      stop goes to TP1 (`lock`). Flat before the daily break.
//
// Everything reads closed candles only, so the bot and the backtest agree.

import { ema } from './indicators.js';
import { group } from './trend.js';
import { fiveMinutes, minutesToBreak } from './breakout5m.js';

const MIN = 60000;
const M5 = 5 * MIN;
const M15 = 15 * MIN;
const HOUR = 60 * MIN;
const MSS_BARS = 6;

export const TDS = {
  name: 'TDS',
  sweep: '15m', // which candle's low/high is swept: '15m' or '1h'
  wait: 24, // 5m candles a sweep stays armed (24 = two hours)
  session: 'ldny',
  minSl: 10, // dollars
  maxSl: 30,
  tp1: 1.5, // times the risk
  tp2: 3,
  tp3: 4.5,
  lock: true, // after TP2, the last position's stop goes to TP1
  volume: 0.01, // lots per position (three positions)
  maxDayLoss: 70, // dollars: no new entry that day once the day's loss reaches it
  cost: 0.25, // spread per trade, for the backtest
};
export const TDS_SWEEPS = ['15m', '1h'];
export const TDS_WAITS = [12, 24];
export const TDS_SESSIONS = { ldny: [7, 20], all: [0, 24] };
export const TDS_MIN_SL = [8, 10, 12];
export const TDS_TPS = [[1.5, 3, 4.5], [2, 4, 6], [1, 2, 3]];

export function inSessionTds(session, t) {
  const [a, b] = TDS_SESSIONS[session] ?? TDS_SESSIONS.ldny;
  const h = new Date(t).getUTCHours();
  return h >= a && h < b;
}

// For each candle of `list` (of `tfMs`), the index of the last closed candle of `big` (of `bigMs`).
function lastClosed(list, tfMs, big, bigMs) {
  const out = new Int32Array(list.length);
  let k = -1;
  for (let i = 0; i < list.length; i++) {
    const now = list[i].t + tfMs;
    while (k + 1 < big.length && big[k + 1].t + bigMs <= now) k++;
    out[i] = k;
  }
  return out;
}

// Candles and indicators the rule reads, from closed 1m candles.
export function prepareTds(c1, opt = TDS) {
  const c5 = fiveMinutes(c1);
  const h1 = group(c1, HOUR);
  const hc = h1.map((x) => x.c);
  const e20 = ema(hc, 20);
  const e50 = ema(hc, 50);
  const sw = opt.sweep === '1h' ? h1 : group(c1, M15);
  const swMs = opt.sweep === '1h' ? HOUR : M15;
  return { c5, h1, e20, e50, hx: lastClosed(c5, M5, h1, HOUR), sw, sx: lastClosed(c5, M5, sw, swMs) };
}

// Walk the 5m candles from `from` to the newest, as the bot would have, and say
// what each one did. Returns every entry signal and the state after the last candle.
export function scanTds(p, opt = TDS, from = 0) {
  const { c5, e20, e50, hx, sw, sx, h1 } = p;
  const signals = [];
  let armed = null;
  let last = null;
  for (let k = Math.max(from, MSS_BARS + 2); k < c5.length; k++) {
    const x = c5[k];
    const hk = hx[k];
    const sk = sx[k];
    if (hk < 60 || sk < 0) continue;
    const bias = h1[hk].c > e20[hk] && e20[hk] > e50[hk] ? 1 : h1[hk].c < e20[hk] && e20[hk] < e50[hk] ? -1 : 0;
    const zone = bias > 0 ? sw[sk].l : bias < 0 ? sw[sk].h : null;
    let H = -Infinity;
    let L = Infinity;
    for (let i = k - MSS_BARS; i < k; i++) {
      if (c5[i].h > H) H = c5[i].h;
      if (c5[i].l < L) L = c5[i].l;
    }
    let signal = 0;
    if (!bias) armed = null;
    else {
      if (armed && (armed.dir !== bias || k > armed.until)) armed = null;
      const touched = bias > 0 ? x.l <= zone : x.h >= zone;
      if (touched) {
        if (!armed) armed = { dir: bias, ext: bias > 0 ? x.l : x.h, until: k + opt.wait, zone, time: x.t };
        else armed.ext = bias > 0 ? Math.min(armed.ext, x.l) : Math.max(armed.ext, x.h);
        if (bias > 0 ? x.c < e50[hk] : x.c > e50[hk]) armed = null; // closed beyond the 1H EMA50
      } else if (armed) {
        armed.ext = bias > 0 ? Math.min(armed.ext, x.l) : Math.max(armed.ext, x.h);
        if (bias > 0 ? x.c > H : x.c < L) {
          if (inSessionTds(opt.session, x.t + M5)) {
            signal = bias;
            signals.push({ k, time: x.t, dir: bias, stop: armed.ext - bias * 0.1, zone: armed.zone, sweptAt: armed.time, level: bias > 0 ? H : L });
          }
          armed = null;
        }
      }
    }
    last = {
      k, time: x.t, close: x.c, trend: bias, e20: e20[hk], e50: e50[hk],
      zone, mssHigh: H, mssLow: L, session: inSessionTds(opt.session, x.t + M5),
      armed: armed ? { dir: armed.dir, ext: armed.ext, zone: armed.zone, time: armed.time, until: c5[Math.min(armed.until, c5.length - 1)].t + (armed.until - Math.min(armed.until, c5.length - 1)) * M5 } : null,
      signal,
      ...(signal ? { stop: signals[signals.length - 1].stop, swept: signals[signals.length - 1].zone, sweptAt: signals[signals.length - 1].sweptAt, level: signals[signals.length - 1].level } : {}),
    };
  }
  return { signals, last };
}

// What the rule sees after the last closed 5m candle, for the bot and the page.
export function tdsNow(c1, opt = TDS) {
  if (c1.length < 4000) return null;
  const p = prepareTds(c1, opt);
  if (p.c5.length < 120) return null;
  // A sweep stays armed at most `wait` candles: a few hundred candles of history is plenty.
  return scanTds(p, opt, p.c5.length - 400).last;
}

export const targetsTds = (dir, entry, risk, opt = TDS) => [opt.tp1, opt.tp2, opt.tp3].map((x, i) => ({ k: i + 1, r: x, tp: entry + dir * x * risk }));

// The backtest: entry at the next minute's open, exits checked minute by minute
// (the stop first when a minute touches both), flat before the daily break.
export function runTds(c1, opt = TDS) {
  const p = prepareTds(c1, opt);
  const { signals } = scanTds(p, opt);
  const at = new Map(c1.map((x, i) => [x.t, i]));
  const out = [];
  let busy = 0;
  for (const s of signals) {
    const end = s.time + M5;
    if (end <= busy) continue;
    const j = at.get(end);
    if (j == null) continue;
    const d = s.dir;
    const entry = c1[j].o;
    const risk = d * (entry - s.stop);
    if (!(risk >= opt.minSl) || risk > opt.maxSl) continue;
    const tps = targetsTds(d, entry, risk, opt);
    let stop = s.stop;
    const done = [null, null, null];
    let i = j;
    for (; i < c1.length; i++) {
      const b = c1[i];
      if (d > 0 ? b.l <= stop : b.h >= stop) {
        const px = d > 0 ? Math.min(b.o, stop) : Math.max(b.o, stop);
        for (let q = 0; q < 3; q++) if (done[q] == null) done[q] = px;
        break;
      }
      for (let q = 0; q < 3; q++) {
        if (done[q] == null && (d > 0 ? b.h >= tps[q].tp : b.l <= tps[q].tp)) {
          done[q] = tps[q].tp;
          if (q === 0) stop = entry;
          if (q === 1 && opt.lock) stop = tps[0].tp;
        }
      }
      if (done.every((v) => v != null)) break;
      const gap = i + 1 < c1.length && c1[i + 1].t - b.t > HOUR;
      if (gap || minutesToBreak(b.t + MIN) <= 1) {
        for (let q = 0; q < 3; q++) if (done[q] == null) done[q] = b.c;
        break;
      }
    }
    if (done.some((v) => v == null)) break;
    const moves = done.map((x) => d * (x - entry) - opt.cost);
    const usd = moves.reduce((a, m) => a + m * opt.volume * 100, 0);
    out.push({ time: c1[j].t, exitTime: c1[Math.min(i, c1.length - 1)].t + MIN, dir: d, entry, stop: s.stop, risk, tps: tps.map((t) => t.tp), exits: done, r: moves.reduce((a, m) => a + m, 0) / 3 / risk, usd });
    busy = c1[Math.min(i, c1.length - 1)].t;
  }
  return out;
}
