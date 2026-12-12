// SMC Pro 1.0 — market structure indicator, built from the user's course "Smart Money Concepts 2.0 / 3.0" (MOON), 2026-12-08.
// Three nested levels: FT (fractal, smallest) → IBOS (internal) → BOS (swing).
//   FT swing points are small pivots on the candles.
//   A level's trend: up while price holds its Strong Low; a CLOSE above the current swing high is a
//   break in the trend's direction (continuation), a CLOSE below the Strong Low flips the trend.
//   When a level flips, the extreme of the leg that just ended becomes a swing point of the level
//   above it: FT flips make IBOS highs/lows, IBOS flips make BOS highs/lows (the course: "IBOS is
//   the pullback of BOS, FT is the pullback of IBOS").
//   Strong / weak: in an up trend the low that started the break is Strong, the high is Weak
//   (mirrored in a down trend). Zones are drawn on the candle at the Strong and Weak points.
// Uses closed candles only. A first version for the user to check on the chart, not a signal.

export const SMC_PRO = { ftLeft: 2, ftRight: 2, zoneAtr: 1 };

// Small pivots: a high higher than `l` candles on the left and `r` on the right (known r candles later).
function pivots(c, l, r) {
  const out = [];
  for (let i = l; i < c.length - r; i++) {
    let hi = true, lo = true;
    for (let j = i - l; j <= i + r; j++) {
      if (j === i) continue;
      if (c[j].h >= c[i].h) hi = false;
      if (c[j].l <= c[i].l) lo = false;
    }
    if (hi) out.push({ i, at: i + r, type: 'H', p: c[i].h });
    if (lo) out.push({ i, at: i + r, type: 'L', p: c[i].l });
  }
  return out.sort((a, b) => a.at - b.at || a.i - b.i);
}

// One level. `points`: swing points of this level, each known from candle `at` (no look-ahead).
// Up trend: the newest swing high after the last break is the level to break (close above = break,
// the lowest low since that high becomes the Strong Low). A close below the Strong Low flips the
// trend down (mirrored). Each flip hands the extreme of the finished leg to the level above.
function level(c, points, name) {
  const breaks = [];
  const up = [];
  const trend = new Array(c.length).fill(0);
  const strongAt = new Array(c.length).fill(-1); // index of the Strong point after candle k closed
  let dir = 0, target = null, strong = null, lastBreak = -1, legFrom = 0;
  const latest = { H: null, L: null };
  let pi = 0;
  const lowest = (a, b) => { let s = a; for (let j = a; j <= b; j++) if (c[j].l < c[s].l) s = j; return s; };
  const highest = (a, b) => { let s = a; for (let j = a; j <= b; j++) if (c[j].h > c[s].h) s = j; return s; };
  const emit = (was, k) => {
    const e = was > 0 ? highest(legFrom, k) : lowest(legFrom, k);
    up.push({ i: e, at: k, type: was > 0 ? 'H' : 'L', p: was > 0 ? c[e].h : c[e].l });
    legFrom = e;
  };
  for (let k = 0; k < c.length; k++) {
    while (pi < points.length && points[pi].at <= k) {
      const p = points[pi++];
      latest[p.type] = p;
      if (dir > 0 && p.type === 'H' && p.i > lastBreak) target = p;
      if (dir < 0 && p.type === 'L' && p.i > lastBreak) target = p;
    }
    const x = c[k];
    if (dir === 0) {
      if (latest.H && x.c > latest.H.p) { dir = 1; const s = lowest(latest.H.i, k); strong = { i: s, p: c[s].l }; lastBreak = k; breaks.push({ k, from: latest.H.i, p: latest.H.p, dir: 1, level: name, flip: true, strong: s }); }
      else if (latest.L && x.c < latest.L.p) { dir = -1; const s = highest(latest.L.i, k); strong = { i: s, p: c[s].h }; lastBreak = k; breaks.push({ k, from: latest.L.i, p: latest.L.p, dir: -1, level: name, flip: true, strong: s }); }
    } else if (dir > 0) {
      if (target && x.c > target.p) {
        const s = lowest(target.i, k);
        breaks.push({ k, from: target.i, p: target.p, dir: 1, level: name, flip: false, strong: s });
        strong = { i: s, p: c[s].l }; target = null; lastBreak = k;
      } else if (x.c < strong.p) {
        const s = highest(strong.i, k);
        breaks.push({ k, from: strong.i, p: strong.p, dir: -1, level: name, flip: true, strong: s });
        emit(1, k);
        dir = -1; strong = { i: s, p: c[s].h }; target = null; lastBreak = k;
      }
    } else if (target && x.c < target.p) {
      const s = highest(target.i, k);
      breaks.push({ k, from: target.i, p: target.p, dir: -1, level: name, flip: false, strong: s });
      strong = { i: s, p: c[s].h }; target = null; lastBreak = k;
    } else if (x.c > strong.p) {
      const s = lowest(strong.i, k);
      breaks.push({ k, from: strong.i, p: strong.p, dir: 1, level: name, flip: true, strong: s });
      emit(-1, k);
      dir = 1; strong = { i: s, p: c[s].l }; target = null; lastBreak = k;
    }
    trend[k] = dir;
    strongAt[k] = strong ? strong.i : -1;
  }
  return { breaks, trend, strongAt, points: up, strong, target, dir };
}

export function smcStructure(c, opt = SMC_PRO) {
  const ft = level(c, pivots(c, opt.ftLeft, opt.ftRight), 'FT');
  const ibos = level(c, ft.points, 'IBOS');
  const bos = level(c, ibos.points, 'BOS');
  return { ft, ibos, bos };
}

// Strong / weak zones of one level after its last break (candle type, capped at zoneAtr x ATR).
export function zonesOf(c, lv, atr, opt = SMC_PRO) {
  const out = [];
  for (const b of lv.breaks) {
    const s = c[b.strong];
    const cap = (atr[b.strong] || (s.h - s.l)) * opt.zoneAtr;
    if (b.dir > 0) out.push({ kind: 'demand', strong: true, i: b.strong, k: b.k, top: Math.min(s.h, s.l + cap), bot: s.l, level: lv.breaks === undefined ? '' : b.level });
    else out.push({ kind: 'supply', strong: true, i: b.strong, k: b.k, top: s.h, bot: Math.max(s.l, s.h - cap), level: b.level });
  }
  return out;
}
