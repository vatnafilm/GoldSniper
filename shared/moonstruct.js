// MOON SMC course market structure (SMC 3.0 Part I · SMC 2.0 Part I). Step 1 of SMC Pro 1.0 rebuild.
//
// Three nested levels, each the pullback of the one above it (3.0 p.10-14):
//   FT   = Fractal High/Low   — smallest; a pullback is one valid pullback candle.
//   iBOS = Internal High/Low  — a pullback is the FT structure turning against it.
//   BOS  = Swing High/Low     — a pullback is the iBOS structure turning against it.
// Uptrend: Low = Strong Low, High = Weak High; downtrend: High = Strong High, Low = Weak Low (3.0 p.9).
// A break is a candle CLOSE beyond the point (a wick only is a sweep, handled in step 3).
//   with the trend  -> Swing Continuation   (close beyond the Weak point after a pullback)
//   against it      -> Swing Reversal       (close beyond the Strong point)          (3.0 p.8)
// Valid pullback (FT level): a candle that takes the low (uptrend) / high (downtrend) of the last
// reference candle. Inside bars never count and never become the reference.
// Fractal Effect (3.0 p.15): an iBOS Swing Reversal reached through FT structure (FT already made a
// continuation break in the new direction before the internal strong point broke).
// Data Transfer (3.0 p.18): the chart's BOS is the iBOS of the next higher timeframe (parent).
//
// No repaint: one pass, left to right, closed candles only. Every event carries `at` (the candle
// that confirmed it); nothing before `at` is ever changed later. Running the engine on the first n
// candles gives exactly the events with at < n of a full run.

const LEVELS = ['FT', 'iBOS', 'BOS'];

function makeLevel(name) {
  return { name, dir: 0, strong: null, weak: null, pull: false, events: [], lastContDir: 0, lastContAt: -1, flips: [] };
}

// The point that "created" a break in direction d at candle k (3.0 p.9): the extreme of the latest run
// of the level below that went against d (from its flip to -d up to k). Without that history: from `from`.
function origin(c, k, d, below, from) {
  let g = from;
  if (below?.flips?.length) {
    let i = below.flips.length - 1;
    while (i >= 0 && below.flips[i].dir !== -d) i--;
    if (i >= 0) g = below.flips[i].k;
  }
  let best = Infinity, bk = k;
  for (let j = Math.max(0, g); j <= k; j++) { const v = d > 0 ? c[j].l : -c[j].h; if (v < best) { best = v; bk = j; } }
  return { p: d > 0 ? best : -best, k: bk };
}

// One candle for one level. `pullNow`: the level below says "pullback against dir" on this candle.
function step(L, c, k, pullNow, below) {
  const x = c[k];
  if (L.dir === 0) {
    // start: the first candle sets the range, the first close outside it picks the direction
    if (!L.weak) { L.hiP = { p: x.h, k }; L.loP = { p: x.l, k }; L.weak = L.hiP; L.strong = L.loP; return; }
    if (x.h > L.hiP.p) L.hiP = { p: x.h, k };
    if (x.l < L.loP.p) L.loP = { p: x.l, k };
    if (x.c > L.weak.p) { L.dir = 1; L.strong = L.loP; L.weak = L.hiP; L.flips.push({ k, dir: 1 }); }
    else if (x.c < L.strong.p) { L.dir = -1; L.strong = L.hiP; L.weak = L.loP; L.flips.push({ k, dir: -1 }); }
    return;
  }
  const d = L.dir;
  const P = (v) => (d > 0 ? v : -v); // price in trend space: bigger = further with the trend
  const hi = (y) => P(d > 0 ? y.h : y.l), lo = (y) => P(d > 0 ? y.l : y.h), U = (v) => (d > 0 ? v : -v);
  // 1) Swing Reversal: close beyond the strong point
  if (P(x.c) < P(L.strong.p)) {
    const fe = !!below && below.lastContDir === -d && below.lastContAt > L.strong.k;
    const o = origin(c, k, -d, below, L.weak.k);
    L.events.push({ level: L.name, dir: -d, reversal: true, p: L.strong.p, from: L.strong.k, at: k, fe, org: o });
    let wb = -Infinity, wk = k; // new weak point: furthest price in the new direction since the origin
    for (let j = o.k; j <= k; j++) { const v = d > 0 ? -c[j].l : c[j].h; if (v > wb) { wb = v; wk = j; } }
    L.dir = -d;
    L.strong = o;
    L.weak = { p: d > 0 ? -wb : wb, k: wk };
    L.pull = false; L.lastContDir = 0;
    L.flips.push({ k, dir: -d });
    return;
  }
  // 2) Swing Continuation: after a confirmed pullback, close beyond the weak point
  if (L.pull && P(x.c) > P(L.weak.p)) {
    L.strong = origin(c, k, d, below, L.weak.k + 1); // the pullback extreme becomes the new strong point
    L.events.push({ level: L.name, dir: d, reversal: false, p: L.weak.p, from: L.weak.k, at: k, fe: false, org: L.strong });
    L.lastContDir = d; L.lastContAt = k;
    L.weak = { p: U(hi(x)), k };
    L.pull = false;
    return;
  }
  // 3) no pullback yet: the leg extends; a pullback signal from below arms the continuation
  if (!L.pull && hi(x) > P(L.weak.p)) L.weak = { p: U(hi(x)), k };
  if (pullNow) L.pull = true;
}

// FT (the smallest level) uses every fractal point: a fractal high is confirmed when a valid pullback
// candle (takes the reference candle's low; inside bars excluded) follows the leg high; a close above
// the latest unbroken fractal high is an FT break up (continuation if FT was up, reversal if down).
function stepFT(F, c, k, pullUp, pullDn) {
  const x = c[k];
  if (!F.leg) { F.leg = 1; F.ext = { p: x.h, k }; return; }
  if (F.leg > 0) {
    if (x.h > F.ext.p) F.ext = { p: x.h, k };
    if (pullUp) { F.hi = { ...F.ext, broken: false }; F.leg = -1; F.ext = { p: x.l, k }; }
  } else {
    if (x.l < F.ext.p) F.ext = { p: x.l, k };
    if (pullDn) { F.lo = { ...F.ext, broken: false }; F.leg = 1; F.ext = { p: x.h, k }; }
  }
  const brk = (pt, d) => {
    const reversal = F.dir === -d;
    F.events.push({ level: 'FT', dir: d, reversal, p: pt.p, from: pt.k, at: k, fe: false, org: origin(c, k, d, null, pt.k) });
    pt.broken = true;
    if (reversal) F.lastContDir = 0; else if (F.dir === d) { F.lastContDir = d; F.lastContAt = k; }
    if (F.dir !== d) F.flips.push({ k, dir: d });
    F.dir = d;
  };
  if (F.hi && !F.hi.broken && x.c > F.hi.p) brk(F.hi, 1);
  else if (F.lo && !F.lo.broken && x.c < F.lo.p) brk(F.lo, -1);
  if (F.dir > 0) { F.strong = F.lo ?? F.ext; F.weak = F.leg > 0 ? F.ext : F.hi; }
  else if (F.dir < 0) { F.strong = F.hi ?? F.ext; F.weak = F.leg < 0 ? F.ext : F.lo; }
}

// A level's swing points as swept liquidity: the strong point, and the weak point once a pullback
// confirmed it as a swing point (before that it is just the running extreme of the leg).
function lvSnap(L) {
  if (!L.dir) return { dir: 0, hi: null, lo: null };
  const w = L.pull ? L.weak.p : null, st = L.strong.p;
  return L.dir > 0 ? { dir: 1, hi: w, lo: st } : { dir: -1, hi: st, lo: w };
}

// c: closed candles {t,o,h,l,c} oldest first.
export function courseStructure(c) {
  const ft = makeLevel('FT'), ib = makeLevel('iBOS'), bs = makeLevel('BOS');
  let ref = null; // last non-inside candle
  const state = []; // per candle: trend of each level (for later steps: MTF/HTF reads)
  const snap = [];
  for (let k = 0; k < c.length; k++) {
    const x = c[k];
    // valid pullback candle for FT, inside bars excluded
    let pullUp = false, pullDn = false; // pullUp: candle pulls back in an uptrend (takes ref low)
    if (ref) {
      const inside = x.h <= ref.h && x.l >= ref.l;
      if (!inside) { pullUp = x.l < ref.l; pullDn = x.h > ref.h; ref = x; }
    } else ref = x;
    stepFT(ft, c, k, pullUp, pullDn);
    step(ib, c, k, ft.dir !== 0 && ft.dir === -ib.dir, ft);
    step(bs, c, k, ib.dir !== 0 && ib.dir === -bs.dir, ib);
    state.push([ft.dir, ib.dir, bs.dir]);
    // swing points known after candle k (later steps read snap[k - 1] for candle k: no look-ahead)
    snap.push({
      FT: { dir: ft.dir, hi: ft.hi && !ft.hi.broken ? ft.hi.p : null, lo: ft.lo && !ft.lo.broken ? ft.lo.p : null },
      iBOS: lvSnap(ib), BOS: lvSnap(bs),
    });
  }
  const live = (L) => (L.dir && L.strong && L.weak ? { dir: L.dir, strong: { p: L.strong.p, k: L.strong.k }, weak: { p: L.weak.p, k: L.weak.k } } : null);
  return {
    events: [...ft.events, ...ib.events, ...bs.events].sort((a, b) => a.at - b.at),
    live: { FT: live(ft), iBOS: live(ib), BOS: live(bs) },
    state, snap,
  };
}

// Chart structure with Data Transfer: BOS on the chart = iBOS of the parent timeframe (3.0 p.18).
// c / tfMs: chart candles; p / pMs: parent candles (closed only). Times in ms, candle t = open time.
export function moonStructure({ candles: c, tfMs, parent: p, parentMs }) {
  const own = courseStructure(c);
  const T = (k) => c[k]?.t;
  const out = own.events.filter((e) => e.level !== 'BOS').map((e) => ({ ...e, t0: T(e.from), t1: T(e.at), org: { p: e.org.p, t: T(e.org.k) } }));
  let live = { FT: own.live.FT, iBOS: own.live.iBOS, BOS: own.live.BOS };
  let bosSnap = own.snap.map((x) => x.BOS); // BOS points per chart candle (parent iBOS when known)
  let bosEvents = own.events.filter((e) => e.level === 'BOS').map((e) => ({ dir: e.dir, reversal: e.reversal, k: e.at, p: e.p }));
  if (p?.length && parentMs > tfMs) {
    const par = courseStructure(p);
    bosSnap = []; bosEvents = [];
    for (let k = 0, j = -1; k < c.length; k++) {
      while (j + 1 < p.length && p[j + 1].t + parentMs <= c[k].t + tfMs) j++;
      bosSnap.push(j >= 0 ? par.snap[j].iBOS : { dir: 0, hi: null, lo: null });
    }
    const chartStart = c[0].t, chartEnd = c.at(-1).t + tfMs;
    // chart candle inside parent candle j that holds price v (the high or low of that parent candle)
    const locate = (j, v, isHigh) => {
      const a = p[j].t, b = a + parentMs;
      let best = null;
      for (let i = lowerBound(c, a); i < c.length && c[i].t < b; i++) if ((isHigh ? c[i].h : c[i].l) === v) { best = i; break; }
      if (best == null) for (let i = lowerBound(c, a); i < c.length && c[i].t < b; i++) if (best == null || (isHigh ? c[i].h > c[best].h : c[i].l < c[best].l)) best = i;
      return best == null ? p[j].t : c[best].t;
    };
    for (const e of par.events) {
      if (e.level !== 'iBOS') continue;
      const closeT = p[e.at].t + parentMs; // confirmed when the parent candle closed
      if (closeT > chartEnd || closeT <= chartStart) continue;
      out.push({ level: 'BOS', dir: e.dir, reversal: e.reversal, p: e.p, t0: locate(e.from, e.p, e.dir > 0), t1: closeT - tfMs, fe: false, src: 'HTF iBOS', org: { p: e.org.p, t: locate(e.org.k, e.org.p, e.dir < 0) } });
      bosEvents.push({ dir: e.dir, reversal: e.reversal, k: lowerBound(c, closeT - tfMs), p: e.p });
    }
    const pl = par.live.iBOS;
    if (pl) live.BOS = { dir: pl.dir, strong: { p: pl.strong.p, t: locate(pl.strong.k, pl.strong.p, pl.dir < 0) }, weak: { p: pl.weak.p, t: locate(pl.weak.k, pl.weak.p, pl.dir > 0) }, src: 'HTF iBOS' };
  }
  const liveT = (L) => (L && !L.src ? { dir: L.dir, strong: { p: L.strong.p, t: T(L.strong.k) }, weak: { p: L.weak.p, t: T(L.weak.k) } } : L);
  return {
    events: out.sort((a, b) => a.t1 - b.t1),
    live: { FT: liveT(live.FT), iBOS: liveT(live.iBOS), BOS: liveT(live.BOS) },
    // for the liquidity step: per-candle swing points and per-level break lists (candle indices)
    snap: own.snap.map((x, k) => ({ FT: x.FT, iBOS: x.iBOS, BOS: bosSnap[k] })),
    breaks: {
      FT: own.events.filter((e) => e.level === 'FT').map((e) => ({ dir: e.dir, reversal: e.reversal, k: e.at, p: e.p })),
      iBOS: own.events.filter((e) => e.level === 'iBOS').map((e) => ({ dir: e.dir, reversal: e.reversal, k: e.at, p: e.p })),
      BOS: bosEvents.sort((a, b) => a.k - b.k),
    },
  };
}

function lowerBound(c, t) {
  let a = 0, b = c.length;
  while (a < b) { const m = (a + b) >> 1; if (c[m].t < t) a = m + 1; else b = m; }
  return a;
}

export { LEVELS };
