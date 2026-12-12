// Order flow from one-minute candles that carry real volume and the share of it
// that was aggressive buying (`b`). Pure functions, shared by server and tests.
//
//   delta  = buy volume - sell volume = 2b - v
//   CVD    = running sum of delta
//   POC    = price where the most volume traded in a session
//   value area (VAL..VAH) = the band around the POC holding 70% of the volume

export const FLOW = {
  bin: 0.5, // price step of the volume profile, in dollars
  sessionStartHour: 22, // a trading day starts at 22:00 UTC (05:00 in Cambodia)
  valueArea: 0.7,
  cvdBars: 10,
  volBars: 20,
  volMult: 1.2,
};

const DAY = 86400000;
export const sessionOf = (t, opt = FLOW) => Math.floor((t - opt.sessionStartHour * 3600000) / DAY);

// Value area: grow outward from the POC, always taking the heavier side next.
function valueArea(bins, pocBin, opt) {
  let total = 0;
  for (const v of bins.values()) total += v;
  let lo = pocBin;
  let hi = pocBin;
  let acc = bins.get(pocBin) ?? 0;
  while (acc < total * opt.valueArea) {
    const up = bins.get(hi + 1);
    const down = bins.get(lo - 1);
    if (up === undefined && down === undefined) break;
    if (down === undefined || (up !== undefined && up >= down)) acc += bins.get(++hi);
    else acc += bins.get(--lo);
  }
  return { val: lo * opt.bin, vah: (hi + 1) * opt.bin, total };
}

// Walk the minutes once and record, for every minute: the developing POC of the
// session so far, and the finished levels of the session before it. Nothing
// here looks ahead, so a backtest can use these values as they were known.
export function sessionLevels(m1, opt = FLOW) {
  const n = m1.t.length;
  const devPoc = new Float64Array(n);
  const prevPoc = new Float64Array(n).fill(NaN);
  const prevVah = new Float64Array(n).fill(NaN);
  const prevVal = new Float64Array(n).fill(NaN);
  const sessions = [];
  let sid = null;
  let bins = new Map();
  let pocBin = 0;
  let pocVol = 0;
  let start = 0;
  let prev = null;
  const finish = (end) => {
    const va = valueArea(bins, pocBin, opt);
    prev = { id: sid, start: m1.t[start], end: m1.t[end], poc: (pocBin + 0.5) * opt.bin, vah: va.vah, val: va.val, volume: va.total };
    sessions.push(prev);
  };
  for (let i = 0; i < n; i++) {
    const s = sessionOf(m1.t[i], opt);
    if (s !== sid) {
      if (sid !== null) finish(i - 1);
      sid = s;
      bins = new Map();
      pocVol = 0;
      start = i;
    }
    const lo = Math.floor(m1.l[i] / opt.bin);
    const hi = Math.floor(m1.h[i] / opt.bin);
    const share = m1.v[i] / (hi - lo + 1);
    for (let b = lo; b <= hi; b++) {
      const v = (bins.get(b) ?? 0) + share;
      bins.set(b, v);
      if (v > pocVol) {
        pocVol = v;
        pocBin = b;
      }
    }
    devPoc[i] = (pocBin + 0.5) * opt.bin;
    if (prev) {
      prevPoc[i] = prev.poc;
      prevVah[i] = prev.vah;
      prevVal[i] = prev.val;
    }
  }
  // The session still in progress: its profile, for drawing.
  const va = n ? valueArea(bins, pocBin, opt) : { val: NaN, vah: NaN, total: 0 };
  const profile = [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([b, v]) => ({ price: b * opt.bin, volume: v }));
  const current = n ? { id: sid, start: m1.t[start], poc: (pocBin + 0.5) * opt.bin, vah: va.vah, val: va.val, volume: va.total, profile } : null;
  return { devPoc, prevPoc, prevVah, prevVal, sessions, current };
}

// Build candles of a longer timeframe from the minutes. Candles are aligned to
// UTC unless `anchor(t)` gives another starting offset in milliseconds.
export function aggregate(m1, tfMs, anchor = null) {
  const out = [];
  let cur = null;
  for (let i = 0; i < m1.t.length; i++) {
    const off = anchor ? anchor(m1.t[i]) : 0;
    const t = Math.floor((m1.t[i] - off) / tfMs) * tfMs + off;
    if (!cur || cur.t !== t) {
      cur = { t, o: m1.o[i], h: m1.h[i], l: m1.l[i], c: m1.c[i], v: 0, b: 0 };
      out.push(cur);
    }
    cur.h = Math.max(cur.h, m1.h[i]);
    cur.l = Math.min(cur.l, m1.l[i]);
    cur.c = m1.c[i];
    cur.v += m1.v[i];
    cur.b += m1.b[i];
  }
  return out;
}

// Line the order flow up with a list of price candles (from any source) by
// time. When the price candles come from another venue, set `shift` and the
// levels are moved by the running price gap between the two venues.
export function flowFor(candles, tfMs, m1, levels, { shift = false } = {}) {
  const n = candles.length;
  const f = {
    delta: new Float64Array(n), volume: new Float64Array(n), cvd: new Float64Array(n),
    devPoc: new Float64Array(n).fill(NaN), prevPoc: new Float64Array(n).fill(NaN),
    prevVah: new Float64Array(n).fill(NaN), prevVal: new Float64Array(n).fill(NaN),
    covered: new Uint8Array(n), // 1 when minutes exist for this candle
  };
  let j = 0;
  let cvd = 0;
  let gap = null;
  const M = m1.t.length;
  for (let k = 0; k < n; k++) {
    const from = candles[k].t;
    const to = from + tfMs;
    while (j < M && m1.t[j] < from) j++;
    let d = 0;
    let v = 0;
    let seen = 0;
    while (j < M && m1.t[j] < to) {
      d += 2 * m1.b[j] - m1.v[j];
      v += m1.v[j];
      seen++;
      j++;
    }
    f.delta[k] = d;
    f.volume[k] = v;
    cvd += d;
    f.cvd[k] = cvd;
    if (!seen) continue;
    f.covered[k] = 1;
    // The last minute inside this candle (or the newest one the levels cover).
    const i = Math.min(j - 1, levels.devPoc.length - 1);
    let off = 0;
    if (shift) {
      const now = candles[k].c - m1.c[i];
      gap = gap === null ? now : gap + (now - gap) * 0.1; // smoothed
      off = gap;
    }
    f.devPoc[k] = levels.devPoc[i] + off;
    f.prevPoc[k] = levels.prevPoc[i] + off;
    f.prevVah[k] = levels.prevVah[i] + off;
    f.prevVal[k] = levels.prevVal[i] + off;
  }
  f.gap = gap ?? 0;
  return f;
}

// Confirmation rules. Each answers: does order flow support a trade in
// direction `dir` (+1 buy, -1 sell) at candle k? Missing data means "no".
export const RULES = {
  // The signal candle itself closed with aggressive volume on our side.
  delta: (f, c, k, dir) => dir * f.delta[k] > 0,
  // Net aggressive volume over the last few candles is on our side.
  cvd: (f, c, k, dir, x, opt) => k >= opt.cvdBars && dir * (f.cvd[k] - f.cvd[k - opt.cvdBars]) > 0,
  // Price is on the right side of today's developing POC.
  poc: (f, c, k, dir) => dir * (c[k].c - f.devPoc[k]) > 0,
  // Price is on the right side of yesterday's POC.
  ppoc: (f, c, k, dir) => dir * (c[k].c - f.prevPoc[k]) > 0,
  // Price has left yesterday's value area in our direction.
  va: (f, c, k, dir) => (dir > 0 ? c[k].c > f.prevVah[k] : c[k].c < f.prevVal[k]),
  // The signal candle traded clearly more than usual.
  vol: (f, c, k, dir, x, opt) => {
    if (k < opt.volBars) return false;
    let sum = 0;
    for (let i = k - opt.volBars; i < k; i++) sum += f.volume[i];
    return f.volume[k] > (sum / opt.volBars) * opt.volMult;
  },
  // No POC stands between the entry and the first target.
  room: (f, c, k, dir, x) => [f.devPoc[k], f.prevPoc[k]].every((p) => !(dir * (p - x.entry) > 0 && dir * (x.tp1 - p) > 0)),
};

export function makeConfirm(names, flow, candles, opt = FLOW) {
  if (!names?.length) return null;
  return (k, dir, x) => flow.covered[k] === 1 && names.every((name) => RULES[name](flow, candles, k, dir, x, opt) === true);
}
