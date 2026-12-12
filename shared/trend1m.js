// Trend 1m: the trader's swing-break rule (asked for on 2026-11-26).
//
// In an up-trend look only for buys, in a down-trend only for sells. Enter the
// moment a 1m candle closes above the latest swing high (below the latest swing
// low for a sell). One to three positions, each with its own target in dollars
// of price from the entry, all with the same stop. Optionally, once the first
// target is reached, the stop of the others moves to the entry plus a little.
//
// A swing high is a candle whose high is above the highs of the `swing` candles
// on each side; it is only known `swing` candles later. The rule reads it then.

import { ema } from './indicators.js';
import { structure } from './smc.js';
import { OB1, trendOf } from './ob1m.js';

export const T1M = {
  name: 'T1M',
  trend: 'hhhl', // how the trend is read: see T1M_TRENDS
  swing: 3, // candles on each side of a swing high/low
  side: 'auto', // 'auto' = with the trend both ways, 'long' = buys only, 'short' = sells only
  legs: 2, // positions per entry, 1 to 3
  volume: 0.01, // lots per position
  tp1: 1, // dollars from the entry, per position
  tp2: 2,
  tp3: 3,
  sl: 3, // dollars from the entry, the same for every position
  be: false, // once TP1 is reached, move the stop of the others to the entry + beLock
  beLock: 0.1,
  cost: 0.22, // spread per position, for the backtest
};

// 'hhhl' = the last swing high and swing low are both higher than the ones before
// (lower for a down-trend); 'ema50' = 1m close against its EMA50; '15m' / '1h' = the
// last closed candle of that timeframe against its EMA50 (as the OB rule reads it).
export const T1M_TRENDS = ['hhhl', 'ema50', '15m', '1h', '15m1h'];
export const T1M_SWINGS = [2, 3, 5, 10];
export const T1M_SIDES = ['auto', 'long', 'short'];

// The latest two swing highs and lows known at each candle.
export function swingLevels(c, size) {
  const n = c.length;
  const st = structure(c, size);
  const h1 = new Float64Array(n).fill(NaN);
  const h2 = new Float64Array(n).fill(NaN);
  const l1 = new Float64Array(n).fill(NaN);
  const l2 = new Float64Array(n).fill(NaN);
  const ht = new Float64Array(n).fill(NaN); // when the latest swing high was made
  const lt = new Float64Array(n).fill(NaN);
  let a = NaN, b = NaN, x = NaN, y = NaN, at = NaN, xt = NaN;
  for (let i = 0; i < n; i++) {
    const p = i - size;
    if (p >= 0) {
      if (st.high[p]) { b = a; a = c[p].h; at = c[p].t; }
      if (st.low[p]) { y = x; x = c[p].l; xt = c[p].t; }
    }
    h1[i] = a; h2[i] = b; l1[i] = x; l2[i] = y; ht[i] = at; lt[i] = xt;
  }
  return { h1, h2, l1, l2, ht, lt };
}

// The trend at every candle: 1 up, -1 down, 0 neither.
export function trendsOf(c, opt, sw) {
  const n = c.length;
  const out = new Int8Array(n);
  if (opt.trend === 'hhhl') {
    for (let i = 0; i < n; i++) out[i] = sw.h1[i] > sw.h2[i] && sw.l1[i] > sw.l2[i] ? 1 : sw.h1[i] < sw.h2[i] && sw.l1[i] < sw.l2[i] ? -1 : 0;
  } else if (opt.trend === 'ema50') {
    const cl = c.map((x) => x.c);
    const e = ema(cl, 50);
    for (let i = 50; i < n; i++) out[i] = Math.sign(cl[i] - e[i]);
  } else {
    const m15 = opt.trend === '1h' ? null : trendOf(c, 15, OB1);
    const h1 = opt.trend === '15m' ? null : trendOf(c, 60, OB1);
    for (let i = 0; i < n; i++) {
      if (opt.trend === '15m') out[i] = m15[i];
      else if (opt.trend === '1h') out[i] = h1[i];
      else out[i] = m15[i] !== 0 && m15[i] === h1[i] ? m15[i] : 0;
    }
  }
  return out;
}

// The direction candle i signals, or 0: its close broke the latest swing level
// (the candle before had not), with the trend and the allowed side.
function signalAt(c, i, sw, tr, opt) {
  if (i < 1) return 0;
  let d = 0;
  if (c[i].c > sw.h1[i] && c[i - 1].c <= sw.h1[i - 1]) d = 1;
  else if (c[i].c < sw.l1[i] && c[i - 1].c >= sw.l1[i - 1]) d = -1;
  if (!d || tr[i] !== d) return 0;
  if ((opt.side === 'long' && d < 0) || (opt.side === 'short' && d > 0)) return 0;
  return d;
}

// The targets of an entry, in price.
export function targetsT1m(dir, entry, opt) {
  const n = Math.max(1, Math.min(3, opt.legs));
  return [opt.tp1, opt.tp2, opt.tp3].slice(0, n).map((x, k) => ({ k: k + 1, tp: entry + dir * x }));
}

// What the rule sees on the last closed candle, for the bot and the page.
export function t1mNow(c, opt = T1M) {
  const n = c.length;
  if (n < 200) return null;
  const sw = swingLevels(c, opt.swing);
  const tr = trendsOf(c, opt, sw);
  const i = n - 1;
  const t = tr[i];
  // The level to break next: with the trend, or both ways when the trend is unclear.
  return {
    time: c[i].t,
    close: c[i].c,
    trend: t,
    high: Number.isFinite(sw.h1[i]) ? sw.h1[i] : null,
    highTime: Number.isFinite(sw.ht[i]) ? sw.ht[i] : null,
    low: Number.isFinite(sw.l1[i]) ? sw.l1[i] : null,
    lowTime: Number.isFinite(sw.lt[i]) ? sw.lt[i] : null,
    signal: signalAt(c, i, sw, tr, opt),
    side: opt.side,
  };
}

// The backtest: one entry at a time, at the open after the signal candle. A
// candle that touches the stop and a target is counted as the stop.
export function runT1m(c, opt = T1M) {
  const n = c.length;
  const sw = swingLevels(c, opt.swing);
  const tr = trendsOf(c, opt, sw);
  const out = [];
  let pos = null;
  for (let i = 200; i < n - 1; i++) {
    const bar = c[i];
    if (pos) {
      const d = pos.dir;
      if (pos.beAt != null) { pos.stop = pos.beAt; pos.beAt = null; }
      for (const leg of pos.legs) {
        if (leg.exit != null) continue;
        if (d > 0 ? bar.l <= pos.stop : bar.h >= pos.stop) leg.exit = d > 0 ? Math.min(bar.o, pos.stop) : Math.max(bar.o, pos.stop);
        else if (d > 0 ? bar.h >= leg.tp : bar.l <= leg.tp) {
          leg.exit = leg.tp;
          if (opt.be && leg.k === 1) pos.beAt = pos.entry + d * opt.beLock;
        }
        if (leg.exit != null) leg.usd = (d * (leg.exit - pos.entry) - opt.cost) * opt.volume * 100;
      }
      if (pos.legs.every((l) => l.exit != null)) {
        pos.usd = pos.legs.reduce((a, l) => a + l.usd, 0);
        out.push(pos);
        pos = null;
      }
    }
    if (pos) continue;
    const d = signalAt(c, i, sw, tr, opt);
    if (!d) continue;
    const entry = c[i + 1].o;
    pos = { dir: d, time: c[i + 1].t, entry, stop: entry - d * opt.sl, beAt: null, legs: targetsT1m(d, entry, opt) };
  }
  return out;
}

