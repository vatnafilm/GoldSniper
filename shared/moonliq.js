// MOON SMC course Liquidity (SMC 2.0 Part III). Step 3 of SMC Pro 1.0 rebuild.
//
// Sweep (2.0 p.30): price reaches a high/low of the left data and leaves only a WICK beyond it
//   (the candle closes back inside). It is called a Liquidity Sweep only after a break confirms it:
// Confirmation (2.0 p.31):
//   (1) sweep of a BOS high/low  -> wait until iBOS changes trend
//   (2) sweep of an iBOS high/low -> wait until FT changes trend
//   (3) sweep of an FT high/low   -> Safe Mode: FT makes one more swing (an FT break) the new way
//       (Aggressive Mode = LTF changes structure after an MTF sweep: used by the entry step)
//   A close beyond the swept point cancels it.
// Sweep by Body Candle Closed (2.0 p.33, BIO): a CLOSE beyond a point that the same level then
//   reverses — BOS confirmed by BOS, iBOS by iBOS, FT by FT.
// Liquidity RUN (2.0 p.35): a close beyond a point and the same level keeps breaking the same way.
// No repaint: every item carries `at`, the candle that confirmed it; nothing is added before `at`
// and nothing confirmed is ever removed.

const RANK = { FT: 1, iBOS: 2, BOS: 3 };
const BELOW = { BOS: 'iBOS', iBOS: 'FT' };

// c: chart candles; snap / breaks: from moonStructure; levels: the levels shown on this chart.
export function moonLiquidity({ candles: c, snap, breaks, levels }) {
  const sweeps = [];
  const seen = new Set();
  for (let k = 1; k < c.length; k++) {
    const x = c[k], prev = snap[k - 1];
    const cand = [];
    for (const lv of levels) {
      const s = prev[lv];
      if (!s) continue;
      if (s.hi != null && x.h > s.hi && x.c <= s.hi) cand.push({ level: lv, dir: -1, p: s.hi, x: x.h });
      if (s.lo != null && x.l < s.lo && x.c >= s.lo) cand.push({ level: lv, dir: 1, p: s.lo, x: x.l });
    }
    // the same price on two levels: keep the higher level
    for (const s of cand) {
      if (cand.some((o) => o !== s && o.p === s.p && RANK[o.level] > RANK[s.level])) continue;
      const key = `${s.level}:${s.p}:${s.dir}`;
      if (seen.has(key)) continue; // one sweep per point
      seen.add(key);
      const j = confirm(c, k, s, prev, breaks);
      if (j >= 0) sweeps.push({ kind: 'wick', level: s.level, dir: s.dir, p: s.p, x: s.x, t: x.t, at: c[j].t });
    }
  }
  // BCC and RUN: the next break of the same level decides what a break was
  const marks = [];
  for (const lv of levels) {
    const B = breaks[lv] ?? [];
    for (let i = 0; i + 1 < B.length; i++) {
      const a = B[i], b = B[i + 1];
      marks.push({ kind: b.dir === -a.dir ? 'bcc' : 'run', level: lv, dir: a.dir, p: a.p, t: c[a.k].t, at: c[b.k].t });
    }
  }
  return { sweeps, marks };
}

// index of the confirming candle, or -1 (cancelled / not yet)
function confirm(c, k, s, prev, breaks) {
  const d = s.dir; // expected move after the sweep
  const lv = s.level === 'FT' ? 'FT' : BELOW[s.level];
  const B = (breaks[lv] ?? []).filter((b) => b.k >= k);
  // cancelled when a later candle closes beyond the swept point before confirmation
  const beyond = (j) => (d < 0 ? c[j].c > s.p : c[j].c < s.p);
  let need = s.level === 'FT' && prev.FT.dir !== d ? 2 : 1, got = 0, bi = 0;
  for (let j = k; j < c.length; j++) {
    if (j > k && beyond(j)) return -1;
    while (bi < B.length && B[bi].k === j) {
      const b = B[bi++];
      // a break the other way below the swept point is noise for BOS/iBOS sweeps; for the FT Safe
      // Mode it restarts the count ("one more FT swing" must be uninterrupted)
      if (b.dir !== d) { if (s.level === 'FT') got = 0; continue; }
      got++;
      if (got >= need) return j;
    }
  }
  return -1;
}
