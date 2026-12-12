// MOON SMC course Entry Theory (SMC 2.0 Part IV). Step 4 of SMC Pro 1.0 rebuild.
//
// The signal comes from MTF information + an LTF trigger (2.0 p.46); HTF only grades it:
//   Day Trade: HTF H4 · MTF M15 · LTF M1/M3      Swing: HTF D1 · MTF H4 · LTF M15   (3.0 p.17)
// MTF direction = MTF iBOS trend. LTF trigger = an LTF iBOS break (LTF uses BOS + iBOS).
//
// SC1 Counter Trend (2.0 p.47): MTF moves with strong momentum into an opposite live MTF zone,
//   1. MTF Sweep: candle by candle (a candle takes the previous candle's high/low and closes back)
//      or a wick sweep of a left structure point, inside that MTF zone;
//   2. LTF Change Trend: the LTF iBOS reverses toward the trade.
// SC2 Structure Refine (2.0 p.48-52), with the MTF trend, price pulled back into a live MTF Strong
//   zone of the trade side, then the LTF turns back with the trend:
//   Type 1  MTF iBOS and MTF FT opposite (the pullback shows as MTF FT structure);
//   Type 2  same direction, V-shape pullback (no LTF counter structure): LTF continuation trigger;
//   Type 3  same direction, the pullback made LTF counter structure: LTF reversal trigger.
// SC3 (2.0 p.53-54), with the MTF trend: an MTF iBOS break whose leg had no liquidity sweep from
//   left data and no candle-by-candle sweep; no waiting for a pullback to the MTF S&D; the LTF
//   breaks the same way.
// Entry (2.0 p.47): limit at the LTF zone of the trigger break; Stop Loss covers the zone;
//   Breakeven after a new LTF structure; Take Profit at the MTF zone; Risk:Reward > 5.
// Grade (owner's plan, no EMA, no %): HTF + MTF + LTF all the same way = Strong (❖);
//   MTF + LTF the same way but HTF against = Normal (◆). SC1 trades against the MTF: Normal.
// No repaint: everything is read from candles closed before the LTF candle being processed; a
//   signal appears on the candle that fills the limit and is never removed.

import { courseStructure, moonStructure } from './moonstruct.js';
import { moonZones, zoneBox } from './moonzones.js';

export const ENTRY = {
  zoneType: 'Candle',
  minRR: 5,
  sweepWin: 8, // SC1: MTF sweep within the last 8 MTF candles before the LTF trigger
  tapWin: 8, // SC2: LTF trigger within 8 MTF candles after the tap into the MTF zone
  sc3Win: 4, // SC3: LTF trigger within 4 MTF candles after the MTF break
  wait: 240, // LTF candles a limit may wait for a fill
  sc1: true, // show Counter-Trend SC1
  strongOnly: false, // show only ❖ Strong signals
};

const idxBefore = (A, T, ms) => { // last candle of A closed by time T
  let a = -1, b = A.length - 1;
  while (a < b) { const m = (a + b + 1) >> 1; if (A[m].t + ms <= T) a = m; else b = m - 1; }
  return a;
};

// L / lMs: LTF candles; M / mMs: MTF; H / hMs: HTF; P / pMs: the MTF's parent for Data Transfer (= H).
export function moonEntry({ L, lMs, M, mMs, H, hMs, opt: o = {} }) {
  const opt = { ...ENTRY, ...o };
  const SL = courseStructure(L);
  const SH = H?.length ? courseStructure(H) : null;
  const MS = moonStructure({ candles: M, tfMs: mMs, parent: H, parentMs: hMs });
  const MZ = moonZones({ candles: M, events: MS.events, live: MS.live, levels: ['BOS', 'iBOS', 'FT'], type: opt.zoneType, max: 999 }).all
    .filter((z) => z.strength === 'Strong');
  const msnap = MS.snap; // MTF swing points per MTF candle
  const mState = courseStructure(M).state; // [FT, iBOS, BOS] trend per MTF candle
  const mIBOS = MS.breaks.iBOS; // MTF iBOS breaks (index = MTF candle)
  // MTF sweeps per MTF candle: candle by candle, or wick of a left structure point (aggressive)
  const mSweep = M.map((x, j) => {
    if (j < 1) return [];
    const p = M[j - 1], s = msnap[j - 1], out = [];
    if (x.h > p.h && x.c <= p.h) out.push({ dir: -1, x: x.h });
    if (x.l < p.l && x.c >= p.l) out.push({ dir: 1, x: x.l });
    for (const lv of ['BOS', 'iBOS', 'FT']) {
      const q = s[lv];
      if (q?.hi != null && x.h > q.hi && x.c <= q.hi) out.push({ dir: -1, x: x.h });
      if (q?.lo != null && x.l < q.lo && x.c >= q.lo) out.push({ dir: 1, x: x.l });
    }
    return out;
  });
  // a zone exists once its break candle closed, until the candle that closes through it has closed
  const zAlive = (z, t) => z.at + mMs <= t && (z.endAt == null || z.endAt + mMs > t);
  const sigs = [];
  const usedZone = new Set();
  let pending = null; // newest setup whose limit has not filled yet
  const ltfIB = SL.events.filter((e) => e.level === 'iBOS');
  for (const e of ltfIB) {
    const k = e.at, d = e.dir, T = L[k].t + lMs; // trigger candle closes at T
    const m = idxBefore(M, T, mMs);
    if (m < 2) continue;
    const mdir = mState[m][1];
    const hdir = SH ? (() => { const h = idxBefore(H, T, hMs); return h >= 0 ? SH.state[h][1] : 0; })() : 0;
    const ltfPrev = SL.state[k - 1]?.[1] ?? 0; // LTF iBOS trend before the trigger
    let sc = null, type = null, mz = null;
    const near = MZ.filter((z) => z.at + mMs <= T && (z.endAt == null || z.endAt + mMs > T - (opt.sweepWin + opt.tapWin) * mMs));
    if (d === -mdir && e.reversal) {
      // SC1: MTF sweep inside an opposite live MTF zone, then the LTF changes trend
      for (let j = m; j >= Math.max(1, m - opt.sweepWin + 1) && !sc; j--) {
        if (M[j].t > L[k].t) continue;
        for (const s of mSweep[j]) {
          if (s.dir !== d) continue;
          const tz = M[j].t + mMs;
          const z = near.find((z) => z.kind === (d < 0 ? 'supply' : 'demand') && zAlive(z, tz) && (d < 0 ? s.x >= z.bot : s.x <= z.top));
          if (z) { sc = 'SC1'; mz = z; break; }
        }
      }
    } else if (d === mdir) {
      // SC2: pullback into a live MTF Strong zone of the trade side since the last MTF iBOS break
      const lastBrk = [...mIBOS].reverse().find((b) => b.k <= m && b.dir === d);
      if (lastBrk) {
        const from = M[lastBrk.k].t + mMs;
        for (let i = k; i >= 0 && L[i].t >= from && !sc; i--) {
          const x = L[i];
          const z = near.find((z) => z.kind === (d > 0 ? 'demand' : 'supply') && zAlive(z, x.t + lMs) && (d > 0 ? x.l <= z.top && x.c >= z.bot : x.h >= z.bot && x.c <= z.top));
          if (!z) continue;
          if (T - x.t > opt.tapWin * mMs) break;
          const mi = idxBefore(M, x.t + lMs, mMs);
          const ftAgainst = mi >= 0 && mState[mi][0] === -d;
          sc = 'SC2'; mz = z;
          type = ftAgainst ? 'Type 1' : ltfPrev === -d ? 'Type 3' : 'Type 2';
        }
      }
      // SC3: a clean MTF iBOS break the same way, recent, price not back in its zone
      if (!sc && lastBrk && m - lastBrk.k < opt.sc3Win && L[k].t >= M[lastBrk.k].t) {
        const ev = MS.events.find((x) => x.level === 'iBOS' && x.t1 === M[lastBrk.k].t);
        if (ev) {
          const o0 = Math.max(1, idxBefore(M, ev.org.t + mMs, mMs));
          let clean = true;
          for (let j = o0; j <= lastBrk.k && clean; j++) if (mSweep[j].some((s) => s.dir === d)) clean = false; // a sweep in the leg (left data or candle by candle)
          const z = near.find((z) => z.kind === (d > 0 ? 'demand' : 'supply') && z.t === ev.org.t);
          let back = false;
          if (z) for (let i = k; i >= 0 && L[i].t >= M[lastBrk.k].t; i--) if (d > 0 ? L[i].l <= z.top : L[i].h >= z.bot) back = true;
          if (clean && !back) { sc = 'SC3'; mz = z ?? null; }
        }
      }
    }
    if (!sc) continue;
    if (sc === 'SC1' && !opt.sc1) continue;
    // LTF zone of the trigger break: limit entry at its edge, stop beyond it
    const s0 = e.org.k;
    if (usedZone.has(s0 + ':' + d)) continue;
    const box = zoneBox(L, s0, d, opt.zoneType, k);
    const entry = d > 0 ? box.top : box.bot, sl = d > 0 ? box.bot : box.top;
    const risk = Math.abs(entry - sl);
    if (!(risk > 0)) continue;
    // TP: the nearest live opposite MTF zone beyond the entry
    let tp = null, tz = null;
    for (const z of near) {
      if (z.kind !== (d > 0 ? 'supply' : 'demand') || !zAlive(z, T)) continue;
      const lvl = d > 0 ? z.bot : z.top;
      if (d > 0 ? lvl > entry : lvl < entry) if (tp == null || (d > 0 ? lvl < tp : lvl > tp)) { tp = lvl; tz = z; }
    }
    if (tp == null) continue;
    const rr = Math.abs(tp - entry) / risk;
    if (rr < opt.minRR) continue;
    // wait for the limit fill; expire when the LTF iBOS turns against or the zone is closed through
    let fill = -1, expired = false;
    for (let j = k + 1; j < L.length && j - k <= opt.wait; j++) {
      const x = L[j];
      if (SL.state[j - 1][1] === -d && j - 1 > k) { expired = true; break; }
      if (d > 0 ? x.l <= entry : x.h >= entry) { fill = j; break; }
    }
    const grade = sc !== 'SC1' && hdir === d && mdir === d ? 'strong' : 'normal';
    if (fill < 0) {
      // still waiting for the limit at the last closed candle (dashboard only; never drawn on the chart)
      const live = !expired && L.length - 1 - k < opt.wait && SL.state[L.length - 1]?.[1] !== -d;
      if (live && !(opt.strongOnly && grade !== 'strong')) pending = { t: L[k].t, dir: d, sc, type, grade, counter: sc === 'SC1', entry, sl, tp, rr, status: 'pending' };
      continue;
    }
    usedZone.add(s0 + ':' + d);
    if (opt.strongOnly && grade !== 'strong') continue;
    // outcome: SL / TP / breakeven after a new LTF structure the trade's way
    let res = null, endT = null, be = false;
    for (let j = fill; j < L.length; j++) {
      const x = L[j], stop = be ? entry : sl;
      if (d > 0 ? x.l <= stop : x.h >= stop) { res = be ? 0 : -1; endT = x.t; break; }
      if (j > fill && (d > 0 ? x.h >= tp : x.l <= tp)) { res = rr; endT = x.t; break; }
      if (!be && ltfIB.some((b) => b.at === j && b.dir === d && j > fill)) be = true;
    }
    sigs.push({
      t: L[fill].t, dir: d, sc, type, grade, counter: sc === 'SC1', entry, sl, tp, rr, risk,
      setup: L[k].t, htf: hdir, mtf: mdir,
      zone: { top: box.top, bot: box.bot, t: L[box.i0].t },
      mzone: mz ? { top: mz.top, bot: mz.bot, t: mz.t, kind: mz.kind } : null,
      tzone: tz ? { top: tz.top, bot: tz.bot, t: tz.t } : null,
      brk: { p: e.p, t0: L[e.from].t, t1: L[k].t },
      result: res, endT, be,
    });
  }
  sigs.sort((a, b) => a.t - b.t);
  sigs.pending = pending && !sigs.some((x) => x.t > pending.t) ? pending : null;
  return sigs;
}
