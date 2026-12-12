import { smcStructure } from './smcpro.js';
import { smcSignals, SMC_SIG } from './smcsignal.js';

// The entry model exactly as the course: CHoCH-type LTF breaks only (no loosening), one setup per zone, RR >= 5.
const COURSE_ENTRY = { anyBreak: false, perZone: 1, minRR: 5, market: false, flipExpire: true };
// MOON SMC 2.0 & 3.0 — structure, zones, liquidity and entry models (SC1/SC2/SC3) for the Terminal.
// Spec: the user's brief of 2026-12-09, minus the BUY/SELL %, EMA 50 and signal filters (user: remove them).
// Pure and deterministic: every result is known at the close of the candle it is stamped with
// (`at`), so `moonSmc(candles.slice(0, n))` gives the same past as the full run (bar replay safe).
//
// Structure exactly as the course (SMC 3.0 Part I): three nested levels, the structure approved on the
// chart 2026-12-08 (shared/smcpro.js): FTS = Fractal High/Low, IBOS = pullback of BOS made from FTS
// (Internal StopHunt), BOS = Swing High/Low (External StopHunt). Every break is called BOS / IBOS / FTS:
// the course has no CHoCH; a break against the trend is a "Swing Reversal", with the trend a
// "Swing Continuation". Up trend: Low = Strong Low (LDD, last defender), High = Weak High.

export const MOON = {
  showBos: true, showIbos: true, showFts: false,
  zoneType: 'Candle', // Candle | Fractal | Pivot | Range
  rangeBars: 4, maxZones: 6, hideMitigated: false,
  confirmWin: 20, // candles a wick sweep has to be confirmed by the level below shifting
  showRisk: false, // Entry / SL / TP lines of each signal (off by default)
};

function pivots(c, len) {
  const out = [];
  for (let i = len; i < c.length - len; i++) {
    let hi = true, lo = true;
    for (let j = i - len; j <= i + len; j++) {
      if (j === i) continue;
      if (c[j].h >= c[i].h) hi = false;
      if (c[j].l <= c[i].l) lo = false;
    }
    if (hi) out.push({ i, at: i + len, type: 'H', p: c[i].h });
    if (lo) out.push({ i, at: i + len, type: 'L', p: c[i].l });
  }
  return out.sort((a, b) => a.at - b.at || a.i - b.i);
}

// A level of smcpro.js in the shape used below (`reversal`: the break turned the trend).
function wrap(lv, pts, name) {
  return {
    name, pts, trend: lv.trend,
    breaks: lv.breaks.map((b) => ({ ...b, level: name, reversal: b.flip, origin: b.strong })),
    strongP: lv.strongAt.map((i, k) => (i >= 0 ? { i, p: lv.trend[k] > 0 ? null : null } : null)),
  };
}
function course(c) {
  const S = smcStructure(c);
  const st = (lv) => lv.strongAt.map((i, k) => (i >= 0 ? { i, p: lv.trend[k] > 0 ? c[i].l : c[i].h } : null));
  const BOS = { ...wrap(S.bos, S.ibos.points, 'BOS'), strongP: st(S.bos) };
  const IBOS = { ...wrap(S.ibos, S.ft.points, 'IBOS'), strongP: st(S.ibos) };
  const FTS = { ...wrap(S.ft, pivots(c, 2), 'FTS'), strongP: st(S.ft) };
  return { BOS, IBOS, FTS };
}
// Independent-pivot level (kept for reference; not used: the course nests the levels).
function level(c, len, name) {
  const pts = pivots(c, len);
  const breaks = [], trend = new Array(c.length).fill(0), strongP = new Array(c.length).fill(null);
  const swings = { H: null, L: null }; // latest unbroken swing high / low
  let dir = 0, strong = null, pi = 0;
  const lowest = (a, b) => { let s = a; for (let j = a; j <= b; j++) if (c[j].l < c[s].l) s = j; return s; };
  const highest = (a, b) => { let s = a; for (let j = a; j <= b; j++) if (c[j].h > c[s].h) s = j; return s; };
  for (let k = 0; k < c.length; k++) {
    while (pi < pts.length && pts[pi].at <= k) { const p = pts[pi++]; swings[p.type] = { ...p, broken: false }; }
    const x = c[k];
    const H = swings.H, Lw = swings.L;
    if (H && !H.broken && x.c > H.p) {
      H.broken = true;
      const s = lowest(H.i, k);
      breaks.push({ k, from: H.i, p: H.p, dir: 1, level: name, reversal: dir < 0, origin: s });
      dir = 1; strong = { i: s, p: c[s].l };
    } else if (Lw && !Lw.broken && x.c < Lw.p) {
      Lw.broken = true;
      const s = highest(Lw.i, k);
      breaks.push({ k, from: Lw.i, p: Lw.p, dir: -1, level: name, reversal: dir > 0, origin: s });
      dir = -1; strong = { i: s, p: c[s].h };
    }
    trend[k] = dir;
    strongP[k] = strong;
  }
  return { name, pts, breaks, trend, strongP, swings };
}

const atr14 = (c) => {
  const out = new Array(c.length).fill(0);
  let a = 0;
  for (let i = 0; i < c.length; i++) {
    const tr = i ? Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c)) : c[i].h - c[i].l;
    a = i < 14 ? (a * i + tr) / (i + 1) : (a * 13 + tr) / 14;
    out[i] = a;
  }
  return out;
};

// Zone box of the origin candle `s` of a move in direction d (+1 demand, -1 supply).
function zoneBox(c, s, d, opt) {
  const x = c[s];
  if (opt.zoneType === 'Fractal') return d > 0 ? { top: Math.min(x.o, x.c), bot: x.l } : { top: x.h, bot: Math.max(x.o, x.c) };
  if (opt.zoneType === 'Pivot') {
    let top = x.h, bot = x.l;
    const prev = c[s - 1], next = c[s + 1];
    if (next && next.h <= x.h && next.l >= x.l) { /* inside bar after: zone is the mother candle */ }
    else if (prev && x.h <= prev.h && x.l >= prev.l) { top = prev.h; bot = prev.l; }
    return { top, bot };
  }
  if (opt.zoneType === 'Range') {
    let top = -Infinity, bot = Infinity;
    for (let j = Math.max(0, s - opt.rangeBars + 1); j <= s; j++) { top = Math.max(top, c[j].h); bot = Math.min(bot, c[j].l); }
    return { top, bot };
  }
  return { top: x.h, bot: x.l };
}

// Higher-timeframe view for each chart candle: the last HTF candle closed by the chart candle's close.
function frameView(F, fMs, c, cMs) {
  if (!F?.length || F.length < 30) return null;
  const lv = course(F).IBOS;
  const sweeps = [];
  // wick sweeps of the frame's swing points (wick beyond, close back inside)
  let last = { H: null, L: null }, pi = 0;
  for (let k = 0; k < F.length; k++) {
    const x = F[k];
    if (last.H && x.h > last.H.p && x.c < last.H.p) sweeps.push({ k, t: x.t, dir: -1, p: last.H.p, hi: x.h });
    if (last.L && x.l < last.L.p && x.c > last.L.p) sweeps.push({ k, t: x.t, dir: 1, p: last.L.p, lo: x.l });
    while (pi < lv.pts.length && lv.pts[pi].at <= k) { const p = lv.pts[pi++]; last[p.type] = p; }
    if (last.H && x.c > last.H.p) last.H = null;
    if (last.L && x.c < last.L.p) last.L = null;
  }
  const idx = new Array(c.length).fill(-1);
  let j = -1;
  for (let i = 0; i < c.length; i++) {
    const end = c[i].t + cMs;
    while (j + 1 < F.length && F[j + 1].t + fMs <= end) j++;
    idx[i] = j;
  }
  return { lv, sweeps, idx, fMs };
}

export function moonSmc({ candles: c, tfMs, mtf, mtfMs, htf, htfMs, opt: o = {} }) {
  const opt = { ...MOON, ...o };
  const out = { structures: [], zones: [], sweeps: [], signals: [], dashboard: null };
  if (!c?.length || c.length < 30) return out;
  const A = atr14(c);
  const { BOS, IBOS, FTS } = course(c);
  const M = frameView(mtf, mtfMs, c, tfMs);
  const Hh = frameView(htf, htfMs, c, tfMs);
  const tAt = (V, i) => (V && V.idx[i] >= 0 ? V.lv.trend[V.idx[i]] : 0);

  // ---- structure lines ----
  for (const lv of [BOS, IBOS, FTS]) for (const b of lv.breaks) out.structures.push({ level: lv.name, dir: b.dir, reversal: b.reversal, p: b.p, t0: c[b.from].t, t1: c[b.k].t, at: c[b.k].t });

  // ---- zones from BOS / IBOS breaks, with mitigation ----
  const zones = [];
  for (const lv of [BOS, IBOS]) for (const b of lv.breaks) {
    const box = zoneBox(c, b.origin, b.dir, opt);
    if (!(box.top > box.bot)) continue;
    zones.push({ kind: b.dir > 0 ? 'demand' : 'supply', level: lv.name, i: b.origin, k: b.k, t: c[b.origin].t, at: c[b.k].t, top: box.top, bot: box.bot, tap: -1, dead: -1 });
  }
  zones.sort((a, b) => a.k - b.k);
  // one zone per origin candle (BOS and IBOS can share it)
  const uniq = [];
  for (const z of zones) if (!uniq.some((u) => u.i === z.i && u.kind === z.kind)) uniq.push(z);
  for (const z of uniq) {
    for (let j = z.k + 1; j < c.length; j++) {
      const x = c[j];
      if (z.kind === 'demand' ? x.c < z.bot : x.c > z.top) { z.dead = j; break; }
      if (z.tap < 0 && (z.kind === 'demand' ? x.l <= z.top : x.h >= z.bot)) z.tap = j;
    }
  }
  // ---- chart sweeps ----
  const sweeps = [];
  const pending = [];
  for (const [lv, below] of [[BOS, IBOS], [IBOS, FTS]]) {
    let last = { H: null, L: null }, pi = 0;
    for (let k = 0; k < c.length; k++) {
      const x = c[k];
      if (last.H && x.h > last.H.p && x.c < last.H.p) { pending.push({ k, dir: -1, p: last.H.p, x: x.h, level: lv.name, below, kind: 'wick' }); last.H = null; }
      if (last.L && x.l < last.L.p && x.c > last.L.p) { pending.push({ k, dir: 1, p: last.L.p, x: x.l, level: lv.name, below, kind: 'wick' }); last.L = null; }
      while (pi < lv.pts.length && lv.pts[pi].at <= k) { const p = lv.pts[pi++]; last[p.type] = p; }
      if (last.H && x.c > last.H.p) last.H = null;
      if (last.L && x.c < last.L.p) last.L = null;
    }
  }
  // confirmation: the level below shifts the sweep's way within confirmWin candles
  for (const s of pending) {
    const conf = s.below.breaks.find((b) => b.k > s.k && b.k <= s.k + opt.confirmWin && b.dir === s.dir && b.reversal);
    if (conf) sweeps.push({ ...s, conf: conf.k });
  }
  // BCC (body candle closed) sweep, BIO: a level breaks with a close, then the same level turns back
  for (const lv of [BOS, IBOS]) {
    for (let n = 1; n < lv.breaks.length; n++) {
      const a = lv.breaks[n - 1], b = lv.breaks[n];
      if (b.reversal && b.dir === -a.dir && b.k - a.k <= opt.confirmWin) sweeps.push({ k: a.k, dir: b.dir, p: a.p, x: a.dir > 0 ? c[a.k].h : c[a.k].l, level: lv.name, kind: 'bcc', conf: b.k });
    }
  }
  sweeps.sort((a, b) => a.conf - b.conf);
  for (const s of sweeps) out.sweeps.push({ t: c[s.k].t, at: c[s.conf].t, dir: s.dir, p: s.p, x: s.x, level: s.level, kind: s.kind });

  // MTF sweeps mapped onto chart candles (known once the MTF candle closed)
  const mSweepAt = [];
  if (M) for (const s of M.sweeps) {
    const i = M.idx.findIndex((v) => v >= s.k);
    if (i >= 0) mSweepAt.push({ i, dir: s.dir, p: s.p });
  }

  // ---- entry models: the course's Entry Theory (SMC 2.0 Part IV), shared/smcsignal.js ----
  // LTF-BOS at the LTF's IBOS (course p.17: LTF marks BOS + IBOS, not FTS), entry = limit at the LTF
  // zone; the BUY / SELL mark sits on the candle where price comes back and fills it. SL covers the
  // zone, breakeven after new LTF structure, TP at the MTF zone, RR at least 5 (p.47 "RR > 5").
  if (mtf?.length >= 60) {
    const list = smcSignals({ H: htf ?? [], M: mtf, L: c, hMs: htfMs, mMs: mtfMs, lMs: tfMs, opt: { ...SMC_SIG, ...COURSE_ENTRY } });
    for (const s of list) {
      if (!s.fill) continue;
      out.signals.push({ t: s.fill, at: s.fill, setup: s.t - tfMs, dir: s.dir, sc: s.sc, type: s.type, entry: s.entry, sl: s.sl, tp: s.tp, rr: s.rr, status: s.status, zone: s.zone, mzone: s.mzone, brk: s.brk });
    }
  }

  // ---- zones to show: fresh (and mitigated, unless hidden), newest first, capped ----
  const last = c.length - 1;
  out.zones = uniq.filter((z) => z.dead < 0).filter((z) => !(opt.hideMitigated && z.tap >= 0)).slice(-opt.maxZones)
    .map((z) => ({ kind: z.kind, level: z.level, t: z.t, at: z.at, top: z.top, bot: z.bot, mitigated: z.tap >= 0, tapAt: z.tap >= 0 ? c[z.tap].t : null }));

  // ---- dashboard ----
  const tw = (v) => (v > 0 ? 'Bullish' : v < 0 ? 'Bearish' : '—');
  const lastM = M?.sweeps.filter((s) => M.idx[last] - s.k <= 30 && s.k <= M.idx[last]).at(-1); // recent (30 MTF candles)
  const sig = out.signals.at(-1);
  out.dashboard = {
    htf: tw(tAt(Hh, last)), mtf: tw(tAt(M, last)), chart: tw(BOS.trend[last]),
    mtfLiquidity: lastM ? { dir: lastM.dir, p: lastM.p, t: lastM.t } : null,
    lastEntry: sig ? { dir: sig.dir, sc: sig.sc, t: sig.t, entry: sig.entry } : null,
    ldd: BOS.strongP[last] ? { p: BOS.strongP[last].p, t: c[BOS.strongP[last].i].t } : null,
  };
  return out;
}
