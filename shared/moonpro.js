// SMC Pro 1.0 — MOON SMC 2.0 & 3.0, rebuilt step by step with the owner (2026-12-09):
//   1 Market Structure (moonstruct.js) · 2 Supply & Demand (moonzones.js) · 3 Liquidity (moonliq.js)
//   4 Entry Theory (moonentry.js) · 5 Dashboard (this file).
// Everything is read from closed candles only, left to right, so a replay equals live.
//
// Frames (3.0 p.17): Day Trade HTF H4 · MTF M15 · LTF M1/M3;  Swing HTF D1 · MTF H4 · LTF M15.
// Chart BOS = iBOS of the parent timeframe (Data Transfer, 3.0 p.18).

import { courseStructure, moonStructure } from './moonstruct.js';
import { moonZones } from './moonzones.js';
import { moonLiquidity } from './moonliq.js';
import { moonEntry } from './moonentry.js';

const MTF_LEVELS = ['BOS', 'iBOS', 'FT']; // MTF marks BOS + iBOS + FT; HTF and LTF mark BOS + iBOS

// L / lMs: chart candles; P / pMs: the chart's parent (for its BOS); M / H: MTF / HTF of the entry model.
// isMtf: the chart timeframe is an MTF of the course (M15 or H4), so FT is part of its structure.
export function moonPro({ L, lMs, P, pMs, M, mMs, H, hMs, isMtf = false, signals = false, opt = {} }) {
  const out = { events: [], live: null, zones: [], sweeps: [], marks: [], signals: [], dashboard: null };
  if (!L?.length || L.length < 30) return out;
  const levels = isMtf ? MTF_LEVELS : ['BOS', 'iBOS'];
  const st = moonStructure({ candles: L, tfMs: lMs, parent: P, parentMs: pMs });
  out.events = st.events.map((e) => ({ level: e.level, dir: e.dir, reversal: Boolean(e.reversal), fe: Boolean(e.fe), p: e.p, t0: e.t0, t1: e.t1 }));
  out.live = st.live;
  out.zones = moonZones({ candles: L, events: st.events, live: st.live, levels, type: opt.zoneType, max: opt.maxZones ?? 6 }).zones;
  const lq = moonLiquidity({ candles: L, snap: st.snap, breaks: st.breaks, levels });
  out.sweeps = lq.sweeps;
  out.marks = lq.marks;

  let sigs = [];
  if (signals && M?.length >= 60) {
    sigs = moonEntry({ L, lMs, M, mMs, H, hMs, opt: { zoneType: opt.zoneType, sc1: opt.sc1 !== false, strongOnly: Boolean(opt.strongOnly) } });
    out.signals = sigs.map((s) => ({ ...s, status: s.result == null ? 'open' : s.result > 0 ? 'tp' : s.result === 0 ? 'be' : 'sl' }));
  }

  // ---- dashboard (step 5 mockup, approved 2026-12-09) ----
  const dirOf = (x) => x?.iBOS?.dir ?? 0;
  const hdir = H?.length ? courseStructure(H).state.at(-1)?.[1] ?? 0 : 0;
  let mdir = 0, liq = null, mark = null, ldd = null;
  if (M?.length >= 30) {
    const ms = moonStructure({ candles: M, tfMs: mMs, parent: H, parentMs: hMs });
    mdir = dirOf(ms.live);
    const ml = moonLiquidity({ candles: M, snap: ms.snap, breaks: ms.breaks, levels: MTF_LEVELS });
    const s = ml.sweeps.at(-1), m = ml.marks.at(-1);
    if (s) liq = { level: s.level, dir: s.dir, p: s.p, t: s.t, at: s.at, safe: s.level === 'FT' };
    if (m) mark = { kind: m.kind, level: m.level, p: m.p, t: m.t };
    const z = moonZones({ candles: M, events: ms.events, live: ms.live, levels: MTF_LEVELS, type: opt.zoneType, max: 99 }).zones.find((x) => x.ldd);
    if (z) ldd = { kind: z.kind, level: z.level, top: z.top, bot: z.bot, fresh: z.fresh };
  }
  const ldir = dirOf(st.live);
  const last = sigs.pending ?? (out.signals.at(-1) ?? null);
  out.dashboard = { htf: hdir, mtf: mdir, ltf: ldir, liq, mark, ldd, last: last ? { ...last, status: last.status ?? 'open' } : null };
  return out;
}
