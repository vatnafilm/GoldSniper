// MOON SMC course Supply & Demand (SMC 3.0 Part II · SMC 2.0 Part II). Step 2 of SMC Pro 1.0 rebuild.
//
// Every break (BOS, iBOS, FT) creates a zone at the point that created it (3.0 p.21):
//   up break  -> Demand at the origin low     down break -> Supply at the origin high.
// Zone types (3.0 p.22-25), drawn from the base the impulse left from:
//   Range   lowest candle to highest candle of the base (the overlapping candles before the impulse)
//   Pivot   the extreme candle joined with its Inside Bar (2 candles)
//   Candle  the extreme candle only (high to low)
//   Fractal the extreme candle's wick only (body to wick end)
// Strong / Weak (3.0 p.26): a zone that created a break is Strong; the zone at the live Weak point
//   (the high of an uptrend / the low of a downtrend, not broken yet) is Weak.
// LDD = Last Defender (3.0 p.27): the Strong zone of the latest break that is still alive, in the
//   current trend direction of the highest internal level shown.
// Mitigation (3.0 p.28-29): price comes back into the zone (fills orders) = mitigated; before that
//   it is Fresh. A candle CLOSE through the far side ends the zone.
// No repaint: a zone exists from its break candle on; taps and ends are found forward in time only.

const RANK = { FT: 1, iBOS: 2, BOS: 3 };

function idxOf(c, t) {
  let a = 0, b = c.length - 1;
  while (a < b) { const m = (a + b + 1) >> 1; if (c[m].t <= t) a = m; else b = m - 1; }
  return a;
}

// d = +1 demand, -1 supply; s = index of the extreme candle; lim = last index allowed (the break candle)
export function zoneBox(c, s, d, type, lim = c.length - 1) {
  const x = c[s];
  if (type === 'Fractal') return d > 0 ? { top: Math.min(x.o, x.c), bot: x.l, i0: s } : { top: x.h, bot: Math.max(x.o, x.c), i0: s };
  if (type === 'Pivot') {
    const ins = (y) => y && y.h <= x.h && y.l >= x.l; // inside bar of the extreme candle
    const nb = ins(c[s + 1]) && s + 1 <= lim ? c[s + 1] : ins(c[s - 1]) ? c[s - 1] : null;
    if (!nb) return { top: x.h, bot: x.l, i0: s };
    return d > 0 ? { top: Math.max(x.h, nb.h), bot: x.l, i0: Math.min(s, c.indexOf(nb)) } : { top: x.h, bot: Math.min(x.l, nb.l), i0: Math.min(s, c.indexOf(nb)) };
  }
  if (type === 'Range') {
    // impulse = first candle after the extreme that closes beyond the base; base = overlapping candles
    let top = x.h, bot = x.l, i0 = s, j = s + 1;
    for (; j <= Math.min(lim, s + 5); j++) { const y = c[j]; if (d > 0 ? y.c > top : y.c < bot) break; top = Math.max(top, y.h); bot = Math.min(bot, y.l); }
    for (let i = s - 1; i >= Math.max(0, s - 6); i--) { const y = c[i]; if (y.h < bot || y.l > top) break; if (d > 0 ? y.l < x.l : y.h > x.h) break; top = Math.max(top, y.h); bot = Math.min(bot, y.l); i0 = i; }
    return { top, bot, i0 };
  }
  return { top: x.h, bot: x.l, i0: s };
}

// c: chart candles; events/live from moonStructure; levels: which levels make zones on this chart.
export function moonZones({ candles: c, events, live, levels, type = 'Candle', max = 6, hideMitigated = false }) {
  const zones = [];
  for (const e of events) {
    if (!levels.includes(e.level) || !e.org || e.org.t == null) continue;
    if (e.t1 < c[0].t) continue;
    const s = idxOf(c, e.org.t), at = idxOf(c, e.t1);
    if (s > at) continue;
    const box = zoneBox(c, s, e.dir, type, at);
    if (!(box.top > box.bot)) continue;
    zones.push({ kind: e.dir > 0 ? 'demand' : 'supply', strength: 'Strong', level: e.level, s, at, i0: box.i0, top: box.top, bot: box.bot, tap: -1, end: -1 });
  }
  // one zone per origin candle: keep the highest level
  zones.sort((a, b) => a.at - b.at || RANK[b.level] - RANK[a.level]);
  const uniq = [];
  for (const z of zones) {
    const u = uniq.find((v) => v.s === z.s && v.kind === z.kind);
    if (!u) uniq.push(z); else if (RANK[z.level] > RANK[u.level]) u.level = z.level;
  }
  // mitigation and end, forward in time only
  for (const z of uniq) {
    for (let j = z.at + 1; j < c.length; j++) {
      const x = c[j];
      if (z.kind === 'demand' ? x.c < z.bot : x.c > z.top) { z.end = j; break; }
      if (z.tap < 0 && (z.kind === 'demand' ? x.l <= z.top : x.h >= z.bot)) z.tap = j;
    }
  }
  const alive = uniq.filter((z) => z.end < 0);
  // LDD: newest alive Strong zone in the direction of the highest internal level shown
  const top = ['iBOS', 'FT'].find((l) => levels.includes(l) && live[l]);
  const tdir = top ? live[top].dir : 0;
  const ldd = [...alive].reverse().find((z) => (tdir > 0 ? z.kind === 'demand' : z.kind === 'supply') && RANK[z.level] >= RANK[top ?? 'FT']);
  // Weak zones at the live weak points (BOS and the top internal level)
  const weak = [];
  for (const l of ['BOS', top]) {
    const L = l && live[l];
    if (!L || !L.weak || L.weak.t == null || L.weak.t < c[0].t) continue;
    const s = idxOf(c, L.weak.t), d = L.dir > 0 ? -1 : 1; // weak high -> supply, weak low -> demand
    const box = zoneBox(c, s, d, type, c.length - 1);
    if (!(box.top > box.bot) || weak.some((w) => w.s === s)) continue;
    const z = { kind: d > 0 ? 'demand' : 'supply', strength: 'Weak', level: l, s, at: s, i0: box.i0, top: box.top, bot: box.bot, tap: -1, end: -1 };
    weak.push(z);
  }
  const last = c.at(-1).c;
  const dist = (z) => (last > z.top ? last - z.top : last < z.bot ? z.bot - last : 0);
  let show = alive.filter((z) => !(hideMitigated && z.tap >= 0));
  // keep the closest `max` zones (LDD always kept)
  show = show.sort((a, b) => dist(a) - dist(b)).slice(0, max);
  if (ldd && !show.includes(ldd)) show.push(ldd);
  const T = (k) => c[k].t;
  const view = (z) => ({ kind: z.kind, strength: z.strength, level: z.level, t: T(z.i0), at: T(z.at), top: z.top, bot: z.bot, fresh: z.tap < 0, tapAt: z.tap >= 0 ? T(z.tap) : null, ldd: z === ldd });
  return { zones: [...show.sort((a, b) => a.at - b.at).map(view), ...weak.map(view)], all: uniq.map((z) => ({ ...view(z), endAt: z.end >= 0 ? T(z.end) : null })) };
}
