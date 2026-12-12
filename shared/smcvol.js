// SMC Pro 1.0 + Volume (display only, approved mockup v2 2026-12-09). Supply/Demand zones of the
// SMC Pro structure that left with heavy volume; a zone stays while the market respects it and is
// dropped once a candle closes through it. A touch that turns with a big delta colours that candle.
// Never a signal: the trader reads it and decides.

import { smcStructure, zonesOf } from './smcpro.js';
import { atr as ATR } from './indicators.js';

export const SMC_VOL = {
  pushX: 1.8, // departure volume (zone candle + 2) vs the median candle volume of the last 200
  reactQ: 0.95, // a reaction candle's delta beats 95% of the last 480 candles
  maxSide: 2, // zones shown on each side of the price
  away: 0.6, // ATRs the price must move away from the zone to count as respected
  win: 6, // candles after a touch to look for that move
};

const q = (a, p) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor((s.length - 1) * p)];
};

// candles: [{ t, o, h, l, c, b, s, d, dShow }] (b/s: buy and sell volume; d: the delta the rules use,
// dShow: the delta to print, e.g. several exchanges together). show: candles on screen.
export function smcVolume(candles, { show = 480, opt = SMC_VOL } = {}) {
  const all = candles;
  const N = all.length;
  if (N < 60) return { zones: [], reacts: [], breaks: [] };
  for (const c of all) c.v = (c.b || 0) + (c.s || 0);
  const S = smcStructure(all);
  const A = ATR(all.map((x) => x.h), all.map((x) => x.l), all.map((x) => x.c), 14);
  const MED = [], BIG = [];
  for (let i = 0; i < N; i += 20) {
    MED[i / 20] = q(all.slice(Math.max(0, i - 200), i).map((x) => x.v), 0.5) || Infinity;
    BIG[i / 20] = q(all.slice(Math.max(0, i - 480), i).map((x) => Math.abs(x.d)), opt.reactQ) || Infinity;
  }
  const med = (i) => MED[Math.floor(i / 20)];
  const big = (i) => BIG[Math.floor(i / 20)];

  const seen = new Set();
  const cand = [...zonesOf(all, S.bos, A), ...zonesOf(all, S.ibos, A), ...zonesOf(all, S.ft, A)].filter((z) => {
    const key = z.i + z.kind;
    if (seen.has(key)) return false;
    seen.add(key);
    let v = 0, d = 0;
    for (let j = z.i; j <= Math.min(N - 1, z.i + 2); j++) { v += all[j].v; d += all[j].d; }
    z.pushX = v / 3 / med(z.i);
    return z.pushX >= opt.pushX && (z.kind === 'demand' ? d > 0 : d < 0);
  });

  const reacts = [];
  for (const z of cand) {
    const dem = z.kind === 'demand';
    const through = (c) => (dem ? c.c < z.bot : c.c > z.top);
    z.end = N - 1; z.dead = false; z.hits = 0;
    let j = z.k + 1;
    while (j < N) {
      const c = all[j];
      if (through(c)) { z.end = j; z.dead = true; break; }
      if (!(c.l <= z.top && c.h >= z.bot)) { j++; continue; }
      let ok = false, broke = -1, rc = null;
      for (let m = j; m < Math.min(N, j + opt.win); m++) {
        const x = all[m];
        if (through(x)) { broke = m; break; }
        if (rc == null && (dem ? x.d : -x.d) >= big(m)) rc = m;
        if (dem ? x.c > z.top + opt.away * A[m] : x.c < z.bot - opt.away * A[m]) { ok = true; j = m + 1; break; }
      }
      if (broke >= 0) { j = broke; continue; }
      if (ok) {
        z.hits++;
        if (rc != null) reacts.push({ t: all[rc].t, dir: dem ? 1 : -1, d: Math.round(all[rc].dShow ?? all[rc].d) });
        continue;
      }
      j++;
      while (j < N && all[j].l <= z.top && all[j].h >= z.bot && !through(all[j])) j++;
    }
    let b = 0, s = 0;
    for (let m = z.i; m <= z.end; m++) { const c = all[m]; if (c.l <= z.top && c.h >= z.bot) { b += c.b; s += c.s; } }
    z.bp = b + s ? Math.round((b / (b + s)) * 100) : 50;
    z.dp = b + s ? Math.round(((b - s) / (b + s)) * 100) : 0;
  }

  const from = Math.max(0, N - show);
  const last = all[N - 1];
  const vis = all.slice(from);
  const vHi = Math.max(...vis.map((x) => x.h)), vLo = Math.min(...vis.map((x) => x.l));
  const a = A[N - 1] || 0;
  const live = cand.filter((z) => !z.dead && z.bot < vHi + a && z.top > vLo - a);
  const mid = (z) => (z.top + z.bot) / 2;
  const pick = (k) => live
    .filter((z) => z.kind === k && (k === 'demand' ? z.top < last.c + a : z.bot > last.c - a))
    .sort((x, y) => Math.abs(mid(x) - last.c) - Math.abs(mid(y) - last.c))
    .slice(0, opt.maxSide);
  const r2 = (x) => Math.round(x * 100) / 100;
  const zones = [...pick('supply'), ...pick('demand')].map((z) => ({
    kind: z.kind, level: z.level, t: all[z.i].t, top: r2(z.top), bot: r2(z.bot), bp: z.bp, dp: z.dp, hits: z.hits,
  }));
  const breaks = [];
  for (const lv of [S.ibos, S.bos]) for (const b of lv.breaks) {
    if (b.k < from) continue;
    breaks.push({ level: b.level, flip: Boolean(b.flip), dir: b.dir, p: r2(b.p), t0: all[Math.max(b.from, from)].t, t1: all[b.k].t });
  }
  return { zones, reacts: reacts.filter((x) => x.t >= all[from].t), breaks, trend: { bos: S.bos.dir, ibos: S.ibos.dir } };
}
