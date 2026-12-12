// SMC Pro 1.0 · Signal: the three Entry Theory scenarios of the user's MOON SMC course (p.46-54),
// on three timeframes at once (course p.17 of SMC 3.0):
//   Day Trade  HTF H4 · MTF M15 · LTF M1 or M3        Swing Trade  HTF D1 · MTF H4 · LTF M15
// Plan approved by the user 2026-12-09. Display only: the trader decides.
//
// MTF tells where (zones, trend, sweeps, clean breaks); LTF tells when (an LTF-BOS at IBOS level).
//   SC1 counter-trend: price ran into a live MTF zone against the MTF trend (a sweep of the zone /
//       liquidity), then the LTF changes trend (IBOS flip) → trade back toward the MTF zone behind.
//   SC2 pullback: MTF trend holds, price pulled back into a live MTF strong zone of the same side,
//       then the LTF turns back with the trend. Type 1: MTF FT still against the trend (pullback
//       structure), Type 2: V-shape (no FT structure in the pullback), Type 3: the FT pullback
//       structure already turned back with the trend.
//   SC3 with the break: an MTF break (IBOS/BOS) with no liquidity sweep (the leg's start did not
//       sweep a swing point on the left; no candle took the previous candle's low/high), price has
//       not come back to the MTF zone, and the LTF breaks the same way.
// Entry model (same for all three, p.47/p.54): limit at the LTF zone that made the LTF-BOS, stop
// loss covering the zone, breakeven after the next LTF structure (a new LTF break the same way),
// take profit at the MTF zone on the other side (else the MTF weak high / low).

import { smcStructure } from './smcpro.js';
import { atr as ATR } from './indicators.js';

export const SMC_SIG = {
  win: 8, // MTF candles a sweep / touch / clean break stays valid for an LTF trigger
  wait: 60, // LTF candles a limit order waits to be filled
  minRR: 1.5, // skip setups whose MTF target is closer than this
  buffer: 0.1, // stop beyond the zone by this many LTF ATRs
  zoneAtr: 1, // zone height cap (ATRs), as SMC Pro zones
  maxImpulseBack: 0, // SC3: candles in the break leg allowed to take the previous candle's low (high)
  market: false, // true: enter at the close of the LTF-BOS candle instead of a limit at the LTF zone
  flipExpire: true, // false: an unfilled limit does not die when the LTF trend flips (only after `wait`)
  anyBreak: false, // true: any LTF IBOS break, not only a trend change (course: trend change only)
  perZone: 1, // signals per MTF zone / break (course: 1)
};

export const SMC_MODES = {
  day: { htf: 4 * 3600000, mtf: 900000, name: 'Day Trade', tfs: ['1m', '3m'] },
  swing: { htf: 86400000, mtf: 4 * 3600000, name: 'Swing Trade', tfs: ['15m'] },
};

const atrOf = (c) => ATR(c.map((x) => x.h), c.map((x) => x.l), c.map((x) => x.c), 14);

// Zones of the MTF from IBOS and FT breaks, each with the candle it appears and the candle a close
// went through it (Infinity while it lives).
function mtfZones(M, S, A) {
  const out = [];
  for (const lv of [S.ibos, S.ft]) for (const b of lv.breaks) {
    const s = M[b.strong];
    const cap = (A[b.strong] || s.h - s.l) * SMC_SIG.zoneAtr;
    const z = b.dir > 0
      ? { kind: 'demand', top: Math.min(s.h, s.l + cap), bot: s.l }
      : { kind: 'supply', top: s.h, bot: Math.max(s.l, s.h - cap) };
    z.level = b.level; z.from = b.strong; z.at = b.k; z.dead = Infinity;
    for (let j = b.k + 1; j < M.length; j++) if (z.kind === 'demand' ? M[j].c < z.bot : M[j].c > z.top) { z.dead = j; break; }
    out.push(z);
  }
  return out;
}

// SC3 cleanliness of an MTF break: the leg start did not sweep the swing point before it, and no
// candle of the leg took the previous candle's low (up) / high (down).
function cleanBreak(M, S, b) {
  const pts = S.ft.points.filter((p) => p.at < b.strong && p.type === (b.dir > 0 ? 'L' : 'H'));
  const prev = pts[pts.length - 1];
  const s = M[b.strong];
  if (prev && (b.dir > 0 ? s.l < prev.p : s.h > prev.p)) return false;
  let back = 0;
  for (let j = b.strong + 1; j <= b.k; j++) if (b.dir > 0 ? M[j].l < M[j - 1].l : M[j].h > M[j - 1].h) back++;
  return back <= SMC_SIG.maxImpulseBack;
}

// H, M, L: candles { t, o, h, l, c } of the three timeframes (oldest first); ms: their lengths.
// Returns every setup found, oldest first, with its outcome so far (status).
export function smcSignals({ H, M, L, hMs, mMs, lMs, spread = 0, opt = SMC_SIG }) {
  if (M.length < 60 || L.length < 60) return [];
  const SH = H?.length >= 30 ? smcStructure(H) : null;
  const SM = smcStructure(M);
  const SL = smcStructure(L);
  const AM = atrOf(M), AL = atrOf(L);
  const zones = mtfZones(M, SM, AM);
  // MTF clean breaks for SC3 (IBOS and BOS levels).
  const clean = [];
  for (const lv of [SM.ibos, SM.bos]) for (const b of lv.breaks) if (cleanBreak(M, SM, b)) clean.push(b);
  // For each LTF candle: the last MTF / HTF candle closed by the end of it.
  const mAt = new Array(L.length), hAt = new Array(L.length);
  let mi = -1, hi = -1;
  for (let k = 0; k < L.length; k++) {
    const end = L[k].t + lMs;
    while (mi + 1 < M.length && M[mi + 1].t + mMs <= end) mi++;
    while (SH && hi + 1 < H.length && H[hi + 1].t + hMs <= end) hi++;
    mAt[k] = mi; hAt[k] = hi;
  }
  const live = (z, m) => z.at <= m && z.dead > m;
  const ltfBreak = new Map(SL[opt.ltf ?? "ibos"].breaks.map((y) => [y.k, y.dir]));
  const out = [];
  const used = new Map(); // one setup per MTF zone / break and direction
  for (const b of SL[opt.ltf ?? "ibos"].breaks) {
    const k = b.k, m = mAt[k];
    if (m < 20) continue;
    const d = b.dir;
    const mt = SM.ibos.trend[m], ft = SM.ft.trend[m];
    const w0 = Math.max(0, m - opt.win + 1);
    let lo = Infinity, hi2 = -Infinity;
    for (let j = w0; j <= m; j++) { lo = Math.min(lo, M[j].l); hi2 = Math.max(hi2, M[j].h); }
    // live part of the current MTF candle up to this LTF candle
    for (let j = k; j >= 0 && L[j].t >= (M[m]?.t ?? 0) + mMs; j--) { lo = Math.min(lo, L[j].l); hi2 = Math.max(hi2, L[j].h); }
    let sc = null, key = null, type = null, zoneHit = null;
    // SC1: against the MTF trend after running into a live opposite MTF zone; LTF changes trend.
    if ((b.flip || opt.anyBreak) && mt === -d) {
      zoneHit = zones.find((z) => live(z, m) && (d < 0 ? z.kind === 'supply' && hi2 >= z.bot : z.kind === 'demand' && lo <= z.top));
      if (zoneHit) { sc = 'SC1'; key = `1:${zoneHit.from}:${d}`; }
    }
    // SC2: with the MTF trend after a pullback into a live MTF strong zone of the same side.
    if (!sc && (b.flip || opt.anyBreak) && mt === d) {
      zoneHit = zones.find((z) => live(z, m) && (d > 0 ? z.kind === 'demand' && lo <= z.top : z.kind === 'supply' && hi2 >= z.bot));
      if (zoneHit) {
        sc = 'SC2'; key = `2:${zoneHit.from}:${d}`;
        let against = false;
        for (let j = w0; j <= m; j++) if (SM.ft.trend[j] === -d) against = true;
        type = ft === -d ? 1 : against ? 3 : 2;
      }
    }
    // SC3: a clean MTF break the same way, price not back in its zone, LTF breaks the same way.
    if (!sc && mt === d) {
      const cb = clean.filter((x) => x.dir === d && x.k <= m && x.k >= w0).pop();
      if (cb) {
        const s = M[cb.strong];
        const zTop = d > 0 ? Math.min(s.h, s.l + (AM[cb.strong] || 0)) : null;
        const zBot = d < 0 ? Math.max(s.l, s.h - (AM[cb.strong] || 0)) : null;
        const back = d > 0 ? lo <= zTop : hi2 >= zBot;
        if (!back) { sc = 'SC3'; key = `3:${cb.k}:${d}`; }
      }
    }
    if (!sc || (used.get(key) ?? 0) >= (opt.perZone ?? 1)) continue;
    // LTF zone of this LTF-BOS: the strong candle of the break.
    const s = L[b.strong], a = AL[b.strong] || s.h - s.l;
    const top = d > 0 ? Math.min(s.h, s.l + a) : s.h;
    const bot = d > 0 ? s.l : Math.max(s.l, s.h - a);
    const entry = opt.market ? L[k].c : d > 0 ? top : bot;
    const sl = d > 0 ? bot - opt.buffer * (AL[k] || 0) : top + opt.buffer * (AL[k] || 0);
    const risk = Math.abs(entry - sl);
    if (!(risk > 0) || (d > 0 ? entry <= sl : entry >= sl)) continue;
    // TP: the nearest live MTF zone on the other side, else the MTF IBOS weak point.
    const ahead = zones.filter((z) => live(z, m) && (d > 0 ? z.kind === 'supply' && z.bot > entry : z.kind === 'demand' && z.top < entry))
      .sort((x, y) => (d > 0 ? x.bot - y.bot : y.top - x.top));
    let tp = ahead.length ? (d > 0 ? ahead[0].bot : ahead[0].top) : null;
    if (tp == null) { const tg = SM.ibos.target; tp = tg && (d > 0 ? tg.p > entry : tg.p < entry) ? tg.p : null; }
    if (tp == null) continue;
    const rr = Math.abs(tp - entry) / risk;
    if (rr < opt.minRR) continue;
    used.set(key, (used.get(key) ?? 0) + 1);
    const htf = SH && hAt[k] >= 0 ? SH.ibos.trend[hAt[k]] : 0;
    const sig = { sc, type, dir: d, t: L[k].t + lMs, k, entry, sl, tp, rr, risk, zone: { top, bot, t: s.t }, mzone: zoneHit ? { top: zoneHit.top, bot: zoneHit.bot, kind: zoneHit.kind, t: M[zoneHit.from].t } : null, htf, brk: { p: b.p, t0: L[b.from].t, flip: b.flip }, status: 'pending', r: null };
    // Outcome on the LTF candles that follow.
    let filled = -1, stop = sl;
    if (opt.market) { filled = k; sig.status = 'open'; sig.fill = L[k].t; }
    for (let j = k + 1; j < L.length; j++) {
      const x = L[j];
      if (filled < 0) {
        if (d > 0 ? x.h >= tp : x.l <= tp) { sig.status = 'missed'; sig.end = x.t; break; }
        if (j - k > opt.wait || (opt.flipExpire && SL[opt.ltf ?? "ibos"].trend[j] === -d)) { sig.status = 'expired'; sig.end = x.t; break; }
        if (d > 0 ? x.l <= entry : x.h >= entry) { filled = j; sig.status = 'open'; sig.fill = x.t; }
        else continue;
      }
      const hitSl = d > 0 ? x.l <= stop : x.h >= stop;
      const hitTp = d > 0 ? x.h >= tp : x.l <= tp;
      if (hitSl) { sig.status = stop === entry ? 'be' : 'sl'; sig.r = stop === entry ? 0 : -1; sig.end = x.t; break; }
      if (hitTp && j > filled) { sig.status = 'tp'; sig.r = rr; sig.end = x.t; break; }
      // breakeven after a new LTF structure the same way
      if (stop !== entry && ltfBreak.get(j) === d) { stop = entry; sig.be = x.t; }
    }
    if (sig.r != null) sig.r -= spread / risk;
    out.push(sig);
  }
  return out;
}
