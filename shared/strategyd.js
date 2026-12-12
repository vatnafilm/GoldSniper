// Strategy D: the chart's own 5m and 15m gold signals, filtered and managed on one-minute candles.
// Found with ChatGPT on 9 Dec 2026 (6.5-month Exness backtest: 403 trades, +42R, drawdown 7R).
// The rules are locked for the 100-trade test: change nothing here while it runs.
//
//   Base     every new BUY/SELL of the engine (shared/engine.js) on 5m and 15m, inside the kill zones
//   Filter   BUY only in the lower half of the 72-hour range (discount), SELL only in the upper half (premium)
//            no "shock" one-minute candle in the last 20 minutes (range >= 3 x ATR60 or body >= 2 x ATR60)
//            entries 00:30-22:00 UTC Monday to Thursday, Friday until 15:30
//   Entry    the signal candle's close
//   Stop     beyond the signal candle's extreme by 0.2 x ATR(5m), at least $10; no trade if > 1.5 x ATR(15m)
//   Exit     one target at 1.35R, or after 90 minutes, or on an opposite base signal (at that minute's close)
//   Limits   one trade at a time, 5 minutes after an exit, at most 8 a day (UTC)
//
// The same code runs live (server/dsignals.js) and in the backtest, one closed minute at a time.

import { simulate } from './engine.js';
import { kzAllows } from '../server/killzone.js';

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const D_RULES = {
  tfs: ['5m', '15m'],
  rangeH: 72, // premium/discount range, in closed 1h candles
  shockLook: 20, // minutes
  shockRange: 3, shockBody: 2, // x ATR60 of the one-minute candles
  stopPad: 0.2, // x ATR(5m)
  minStop: 10, // dollars
  maxStopAtr15: 1.5,
  target: 1.35, // R
  maxMin: 90,
  cooldown: 5, // minutes after an exit
  maxPerDay: 8,
  session: [0.5, 22], fridayEnd: 15.5, // UTC hours
};

const TF_MS = { '5m': 5 * MIN, '15m': 15 * MIN, '1h': HOUR };
const HTF_OF = { '5m': '15m', '15m': '1h' };

// Wilder ATR, warmed with a plain average (as the research harness).
function atr(h, l, c, p) {
  const n = h.length;
  const o = new Float64Array(n);
  let a = 0;
  for (let i = 0; i < n; i++) {
    const tr = i ? Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])) : h[i] - l[i];
    a = i < p ? (a * i + tr) / (i + 1) : (a * (p - 1) + tr) / p;
    o[i] = a;
  }
  return o;
}

// Candles of one timeframe from the minutes, with the minute index where each one ends.
function agg(M, tfMs) {
  const b = { t: [], o: [], h: [], l: [], c: [], end: [] };
  let cur = -1;
  for (let i = 0; i < M.n; i++) {
    const t = Math.floor(M.t[i] / tfMs) * tfMs;
    if (cur < 0 || b.t[cur] !== t) {
      b.t.push(t); b.o.push(M.o[i]); b.h.push(M.h[i]); b.l.push(M.l[i]); b.c.push(M.c[i]); b.end.push(i);
      cur++;
    } else {
      if (M.h[i] > b.h[cur]) b.h[cur] = M.h[i];
      if (M.l[i] < b.l[cur]) b.l[cur] = M.l[i];
      b.c[cur] = M.c[i];
      b.end[cur] = i;
    }
  }
  b.n = b.t.length;
  b.tf = tfMs;
  // A candle is closed once its time span is over (the minute after its last one has begun).
  const lastEnd = M.n ? M.t[M.n - 1] + MIN : 0;
  b.closed = b.n && b.t[b.n - 1] + tfMs > lastEnd ? b.n - 1 : b.n;
  b.atr = atr(b.h, b.l, b.c, 14);
  return b;
}

// Index of the last candle of `b` that had closed when minute i closed (-1 if none).
function closedAt(b, M, i) {
  const t = M.t[i] + MIN;
  let lo = 0;
  let hi = b.n;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (b.t[m] + b.tf <= t) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}

const rows = (b, n = b.n) => Array.from({ length: n }, (_, k) => ({ t: b.t[k], o: b.o[k], h: b.h[k], l: b.l[k], c: b.c[k] }));

// Everything the rules need, from closed one-minute candles ({ t, o, h, l, c }, oldest first).
// `kz`: the admin's kill zones (signals.kz). The last candle of each timeframe counts only once closed.
export function prepareD(minutes, { kz = null } = {}) {
  const n = minutes.length;
  const M = { n, t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n) };
  minutes.forEach((m, i) => { M.t[i] = m.t; M.o[i] = m.o; M.h[i] = m.h; M.l[i] = m.l; M.c[i] = m.c; });
  const B = { '5m': agg(M, TF_MS['5m']), '15m': agg(M, TF_MS['15m']), '1h': agg(M, HOUR) };
  // Base signals: every new side of the engine (no trade of its own, so every flip counts), in the kill zones.
  const base = new Map(); // minute index where the signal candle ends -> [signal]
  const list = [];
  for (const tf of D_RULES.tfs) {
    const bars = B[tf];
    const htf = B[HTF_OF[tf]];
    if (bars.closed < 80) continue;
    const at = new Map(bars.t.map((t, k) => [t, k]));
    simulate({
      interval: tf, candles: rows(bars, bars.closed), htfCandles: rows(htf, htf.closed), closedCount: bars.closed,
      skip: (t, x) => {
        if (!kzAllows(kz, tf, t)) return true;
        const k = at.get(t - bars.tf);
        if (k == null) return true;
        const s = { id: `d:${tf}:${bars.t[k]}`, tf, candle: bars.t[k], time: t, dir: x.dir, iC: bars.end[k], h: bars.h[k], l: bars.l[k], c: bars.c[k] };
        list.push(s);
        if (!base.has(s.iC)) base.set(s.iC, []);
        base.get(s.iC).push(s);
        return true;
      },
    });
  }
  // Shock minutes.
  const a60 = atr(M.h, M.l, M.c, 60);
  const shock = new Uint8Array(n);
  for (let i = 60; i < n; i++) {
    const A = a60[i - 1];
    if (M.h[i] - M.l[i] >= D_RULES.shockRange * A || Math.abs(M.c[i] - M.o[i]) >= D_RULES.shockBody * A) shock[i] = 1;
  }
  return { M, B, base, list, shock };
}

// High, low and middle of the last 72 closed 1h candles at time t (null with under 36 of them).
export function rangeAt(P, t) {
  const h = P.B['1h'];
  let lo = 0;
  let hi = h.n;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (h.t[m] + HOUR <= t) lo = m + 1;
    else hi = m;
  }
  if (lo < D_RULES.rangeH / 2) return null;
  let H = -Infinity;
  let L = Infinity;
  for (let k = Math.max(0, lo - D_RULES.rangeH); k < lo; k++) {
    if (h.h[k] > H) H = h.h[k];
    if (h.l[k] < L) L = h.l[k];
  }
  return { H, L, mid: (H + L) / 2 };
}

const utcH = (t) => (t % DAY) / HOUR;
export function inSessionD(t) {
  const wd = new Date(t).getUTCDay();
  if (wd < 1 || wd > 5) return false;
  const h = utcH(t);
  return h >= D_RULES.session[0] && h < (wd === 5 ? Math.min(D_RULES.session[1], D_RULES.fridayEnd) : D_RULES.session[1]);
}
export const dayUtc = (t) => Math.floor(t / DAY);

// Why a base signal at minute i does not become a trade (null = it does), and the trade if it does.
// `book`: { open, lastExit (time), perDay: { [utc day]: n } }.
export function candidateD(P, s, book) {
  const { M } = P;
  const i = s.iC;
  if (book.open) return { skip: 'busy' };
  if (book.lastExit != null && M.t[i] <= book.lastExit + D_RULES.cooldown * MIN) return { skip: 'cooldown' };
  for (let z = i; z > i - D_RULES.shockLook && z >= 0; z--) if (P.shock[z]) return { skip: 'shock' };
  const tEntry = M.t[i] + MIN;
  const r = rangeAt(P, tEntry);
  if (!r) return { skip: 'no_range' };
  const pd = (s.c - r.L) / Math.max(r.H - r.L, 1e-9); // 0 = range low, 1 = range high
  if (s.dir > 0 ? s.c > r.mid : s.c < r.mid) return { skip: s.dir > 0 ? 'premium' : 'discount', pd };
  if (!inSessionD(tEntry)) return { skip: 'session' };
  if ((book.perDay[dayUtc(tEntry)] ?? 0) >= D_RULES.maxPerDay) return { skip: 'day_max' };
  const k5 = closedAt(P.B['5m'], M, i);
  const k15 = closedAt(P.B['15m'], M, i);
  if (k5 < 14 || k15 < 14) return { skip: 'warmup' };
  const a5 = P.B['5m'].atr[k5];
  const a15 = P.B['15m'].atr[k15];
  const entry = M.c[i];
  // The signal candle's extreme, over its own minutes.
  let ext = s.dir > 0 ? Infinity : -Infinity;
  for (let z = i; z >= 0 && M.t[z] >= s.candle; z--) ext = s.dir > 0 ? Math.min(ext, M.l[z]) : Math.max(ext, M.h[z]);
  let stop = ext - s.dir * D_RULES.stopPad * a5;
  let risk = Math.abs(entry - stop);
  if (risk < D_RULES.minStop) {
    stop = entry - s.dir * D_RULES.minStop;
    risk = D_RULES.minStop;
  }
  if (risk > D_RULES.maxStopAtr15 * a15) return { skip: 'stop_wide', risk };
  const tp = entry + s.dir * D_RULES.target * risk;
  return {
    trade: {
      id: s.id, interval: s.tf, rule: 'd', candle: s.candle, time: tEntry, side: s.dir > 0 ? 'BUY' : 'SELL', dir: s.dir,
      entry, sl: stop, stop, tp1: tp, tp2: tp, tp1R: D_RULES.target, tp2R: D_RULES.target, risk,
      pd: +pd.toFixed(3), range: { H: r.H, L: r.L }, until: tEntry + D_RULES.maxMin * MIN,
      tp1Hit: false, done: false, res: null, exit: null, exitTime: null, r: null,
    },
  };
}

// R of a closed trade (before costs).
export const rOf = (t) => (t.exit == null ? null : (t.dir * (t.exit - t.entry)) / t.risk);

// One closed minute for the open trade: stop first (a gap fills at the open), then the target,
// then an opposite base signal, then the 90 minutes. The first minute after the entry checks only the stop.
// Returns the exit reason ('sl', 'tp2', 'flip', 'time') or null.
export function followD(P, t, i) {
  const { M } = P;
  const o = M.o[i], h = M.h[i], l = M.l[i], c = M.c[i];
  const close = (px, res) => {
    t.done = true;
    t.exit = px;
    t.exitTime = M.t[i] + MIN;
    t.res = res;
    t.r = rOf(t);
    if (res === 'tp2') t.tp1Hit = true;
    return res;
  };
  if (t.dir > 0 ? l <= t.stop : h >= t.stop) return close(t.dir > 0 ? Math.min(o, t.stop) : Math.max(o, t.stop), 'sl');
  if (M.t[i] < t.time + MIN) return null; // the fill minute
  if (t.dir > 0 ? h >= t.tp2 : l <= t.tp2) return close(t.tp2, 'tp2');
  if ((P.base.get(i) ?? []).some((s) => s.dir === -t.dir)) return close(c, 'flip');
  if (M.t[i] + MIN - t.time >= D_RULES.maxMin * MIN + MIN) return close(c, 'time');
  return null;
}

// The rules over minutes `from`..`to` (indexes into P.M), with `book` carried along.
// Calls `on(type, trade, extra)` for 'new', exits and skipped signals ('skip').
export function stepD(P, book, from, to, on = () => {}) {
  for (let i = from; i <= to; i++) {
    if (book.open) {
      const res = followD(P, book.open, i);
      if (res) {
        const t = book.open;
        book.open = null;
        book.lastExit = P.M.t[i];
        on(res, t);
      }
    }
    for (const s of P.base.get(i) ?? []) {
      const x = candidateD(P, s, book);
      if (x.skip) {
        on('skip', null, { signal: s, why: x.skip, pd: x.pd ?? null });
        continue;
      }
      book.open = x.trade;
      book.perDay[dayUtc(x.trade.time)] = (book.perDay[dayUtc(x.trade.time)] ?? 0) + 1;
      on('new', x.trade);
    }
  }
}
