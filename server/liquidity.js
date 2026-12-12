// Order Flow page (2026-12-01): where stops probably sit and when the market
// goes to take them. Estimates only — no broker publishes stop orders.
//
//  * Stop zones: above swing/major highs (buy stops) and below swing/major lows
//    (sell stops). Their size is the real Binance volume (oz) that traded inside
//    the zone around the swing.
//  * Hunts: a candle that trades through a zone. "complete" when price closes
//    back inside within HOLD candles (a sweep), "broke" when it stays beyond,
//    "progress" while it is still undecided.
//  * Setup: after the newest complete hunt, a test rule in the other direction:
//    entry at the close back inside, stop past the sweep, targets 1R and 2R.
//  * Big trades: minutes where trades of 5 oz and more add up to a lot.
//  * CVD: bought minus sold volume, from 00:00 UTC (07:00 Cambodia).
//  * Resting orders: big bids/asks in Binance's order book that stood a minute or more.

const SWING_K = 3;
const MAJOR_K = 12;
const HOLD = 3; // candles a sweep may take to close back inside
const MAX_ZONES = 4; // per side
const DAY = 86400000;
const ACC_N = 20; // candles for the "usual" delta and range
const ACC_DR = 2; // delta at least 2x the usual
const ACC_R = 1.3; // range at least 1.3x the usual
const SIDE_N = 8; // candles in a sideway window
const SIDE_ATR = 1.2; // a window this many ATR tall or less is sideway

export function atr(c, n = 14) {
  const out = new Array(c.length).fill(null);
  let s = 0;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
    if (i <= n) {
      s += tr;
      if (i === n) out[i] = s / n;
    } else out[i] = (out[i - 1] * (n - 1) + tr) / n;
  }
  return out;
}

// Pivot highs and lows with `k` candles on each side.
export function pivots(c, k) {
  const out = [];
  for (let i = k; i < c.length - k; i++) {
    let hi = true, lo = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      // Equal highs: the first one is the pivot.
      if (j < i ? c[j].h >= c[i].h : c[j].h > c[i].h) hi = false;
      if (j < i ? c[j].l <= c[i].l : c[j].l < c[i].l) lo = false;
    }
    if (hi) out.push({ i, side: 'high', level: c[i].h });
    if (lo) out.push({ i, side: 'low', level: c[i].l });
  }
  return out;
}

// Volume (oz) of Binance minutes between two times whose range touches [lo, hi].
// `gap` = chart price − Binance price.
function volumeIn(m1, from, to, lo, hi, gap) {
  if (!m1?.t?.length) return 0;
  let v = 0;
  let i = lowerBound(m1.t, from);
  for (; i < m1.t.length && m1.t[i] < to; i++) {
    const h = m1.h[i] + gap;
    const l = m1.l[i] + gap;
    if (h < lo || l > hi) continue;
    const overlap = Math.min(h, hi) - Math.max(l, lo);
    const span = Math.max(h - l, 1e-9);
    v += m1.v[i] * Math.max(0.15, Math.min(1, overlap / span));
  }
  return Math.round(v);
}

function lowerBound(a, x) {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function candleVolume(m1, from, to) {
  if (!m1?.t?.length) return 0;
  let v = 0;
  for (let i = lowerBound(m1.t, from); i < m1.t.length && m1.t[i] < to; i++) v += m1.v[i];
  return v;
}

// Follows one level forward from candle `from`: the first candle to trade through it,
// and whether price came back inside. `up` = a high (buy stops above).
export function followLevel(c, from, level, up) {
  for (let j = from; j < c.length; j++) {
    const through = up ? c[j].h > level : c[j].l < level;
    if (!through) continue;
    let extreme = up ? c[j].h : c[j].l;
    for (let k = j; k < Math.min(c.length, j + HOLD); k++) {
      extreme = up ? Math.max(extreme, c[k].h) : Math.min(extreme, c[k].l);
      const back = up ? c[k].c < level : c[k].c > level;
      if (back) return { j, k, state: 'complete', extreme };
    }
    if (j + HOLD > c.length) return { j, k: c.length - 1, state: 'progress', extreme };
    return { j, k: j + HOLD - 1, state: 'broke', extreme };
  }
  return null;
}

export function analyze({ candles, tfMs, m1 = null, gap = 0, bigMinutes = [], walls = [], now = Date.now(), minBig = 20 }) {
  if (!candles || candles.length < 40) return { zones: [], hunts: [], setup: null, bigs: [], cvd: [], walls: [], now: null, nearest: null, totals: null };
  const c = candles.map((k) => ({ ...k })); // the market's own candles stay untouched
  const a = atr(c);
  const lastAtr = a[a.length - 1] ?? (c.at(-1).h - c.at(-1).l);
  const last = c[c.length - 1];
  const avgVol = (j) => {
    let s = 0, n = 0;
    for (let i = Math.max(0, j - 20); i < j; i++) { s += c[i].vol ?? 0; n++; }
    return n ? s / n : 0;
  };
  for (const k of c) k.vol = candleVolume(m1, k.t, k.t + tfMs);

  // Majors first; a swing inside a major's zone is the same pool.
  const all = [...pivots(c, MAJOR_K).map((p) => ({ ...p, kind: 'major' })), ...pivots(c, SWING_K).map((p) => ({ ...p, kind: 'swing' }))];
  const seen = [];
  const zones = [];
  const hunts = [];
  for (const p of all) {
    const w = 0.5 * (a[p.i] ?? lastAtr);
    const up = p.side === 'high';
    const lo = up ? p.level : p.level - w;
    const hi = up ? p.level + w : p.level;
    if (seen.some((s) => s.up === up && Math.abs(s.i - p.i) <= MAJOR_K && Math.abs(s.level - p.level) <= w)) continue;
    seen.push({ up, i: p.i, level: p.level });
    const size = volumeIn(m1, c[Math.max(0, p.i - SWING_K)].t, c[Math.min(c.length - 1, p.i + SWING_K)].t + tfMs, lo, hi, gap);
    const z = { side: up ? 'buy' : 'sell', kind: p.kind, level: round(p.level), lo: round(lo), hi: round(hi), t: c[p.i].t, size };
    const f = followLevel(c, p.i + (p.kind === 'major' ? MAJOR_K : SWING_K) + 1, p.level, up);
    if (!f) {
      zones.push(z);
      continue;
    }
    const vol = c[f.j].vol ?? 0;
    const base = avgVol(f.j);
    hunts.push({
      ...z, state: f.state, at: c[f.j].t, back: f.state === 'complete' ? c[f.k].t : null,
      taken: round(Math.abs(f.extreme - p.level)), burst: base ? Math.round((vol / base) * 10) / 10 : null,
      backMin: f.state === 'complete' ? Math.round((c[f.k].t + tfMs - c[f.j].t) / 60000) : null,
      exitClose: f.state === 'complete' ? c[f.k].c : null, k: f.k, extreme: round(f.extreme),
    });
  }
  const above = zones.filter((z) => z.side === 'buy' && z.level > last.c).sort((x, y) => x.level - y.level).slice(0, MAX_ZONES);
  const below = zones.filter((z) => z.side === 'sell' && z.level < last.c).sort((x, y) => y.level - x.level).slice(0, MAX_ZONES);
  hunts.sort((x, y) => y.at - x.at);
  const setup = makeSetup(c, hunts, lastAtr, [...above, ...below]);

  // Big trades: minutes where 5 oz+ trades add up to at least 4x the usual.
  const from = c[0].t;
  const mins = bigMinutes.filter(([t]) => t >= from);
  const tot = mins.map(([, b, s]) => b + s).sort((x, y) => x - y);
  const med = tot.length ? tot[Math.floor(tot.length / 2)] : 0;
  const cut = Math.max(minBig, med * 4);
  const idx = new Map(c.map((k, i) => [Math.floor(k.t / tfMs) * tfMs, i]));
  const bigs = [];
  for (const [t, b, s] of mins) {
    const q = b + s;
    if (q < cut) continue;
    const i = idx.get(Math.floor(t / tfMs) * tfMs);
    if (i == null) continue;
    const mi = m1 ? lowerBound(m1.t, t) : -1;
    const price = mi >= 0 && m1.t[mi] === t ? m1.c[mi] + gap : (c[i].h + c[i].l) / 2;
    bigs.push({ t: c[i].t, p: round(price), q: q >= 100 ? Math.round(q) : Math.round(q * 10) / 10, side: b >= s ? 'buy' : 'sell' });
  }
  bigs.sort((x, y) => y.q - x.q);

  // CVD from 00:00 UTC each day.
  const cvd = [];
  let acc = 0, day = null;
  for (const k of c) {
    const d = Math.floor(k.t / DAY);
    if (d !== day) { acc = 0; day = d; }
    let delta = 0;
    if (m1?.t?.length) for (let i = lowerBound(m1.t, k.t); i < m1.t.length && m1.t[i] < k.t + tfMs; i++) delta += 2 * m1.b[i] - m1.v[i];
    acc += delta;
    cvd.push({ t: k.t, d: Math.round(delta), v: Math.round(acc) });
  }

  const deltas = cvd.map((x) => x.d);
  const accels = m1?.t?.length ? findAccels(c, deltas, tfMs) : [];
  const ds = m1?.t?.length ? zonesFrom(c, accels, a, m1, gap, tfMs) : [];
  const dsAll = m1?.t?.length ? zonesFrom(c, accels, a, null, gap, tfMs, { merge: false }) : []; // every zone, also the overlapped ones
  for (const x of accels) {
    // An older zone (made by an earlier accel, still standing at that time) that holds this accel's low (high); not the zone this accel makes itself.
    const z = dsAll.find((d) => d.side === (x.side === 'bull' ? 'demand' : 'supply') && d.at < x.t - tfMs && (!d.broken || d.broken >= x.t) && (x.side === 'bull' ? x.low <= d.hi && x.low >= d.lo - 0.2 * lastAtr : x.high >= d.lo && x.high <= d.hi + 0.2 * lastAtr));
    if (z) { x.inZone = z.side; x.zone = { lo: z.lo, hi: z.hi, at: z.at }; }
  }
  // Very strong: the delta is at least twice the median accel's (a very big order hit the book).
  const accSizes = accels.map((x) => Math.abs(x.d)).sort((p, q) => p - q);
  const accMed = accSizes[Math.floor(accSizes.length / 2)] ?? 0;
  for (const x of accels) if (accMed && Math.abs(x.d) >= 2 * accMed) x.strong = true;
  const sideways = findSideways(c, a);

  const live = hunts.find((h) => h.state === 'progress') ?? null;
  const recent = hunts[0] ?? null;
  return {
    zones: [...above, ...below],
    hunts: hunts.slice(0, 12).map(({ k, exitClose, ...h }) => h),
    now: live ? { ...strip(live), live: true } : recent && now - recent.at < 6 * 3600000 ? strip(recent) : null,
    nearest: { above: above[0] ?? null, below: below[0] ?? null, price: last.c },
    totals: { above: above.reduce((s, z) => s + z.size, 0), below: below.reduce((s, z) => s + z.size, 0) },
    setup,
    bigs: bigs.slice(0, 40),
    cvd,
    walls: walls.filter((w) => w.to >= from).map((w) => ({ ...w, p: round(w.p + gap) })),
    accels: accels.slice(-80),
    ds: ds.filter((z) => !z.broken).slice(-8),
    sideways: sideways.slice(-10),
  };
}

const strip = ({ k, exitClose, ...h }) => h;
const round = (x) => Math.round(x * 100) / 100;

// A test rule after the newest complete hunt: fade it.
export function makeSetup(c, hunts, lastAtr, zones) {
  // A real poke (at least 0.15 ATR past the level), not a one-tick touch.
  const h = hunts.find((x) => x.state === 'complete' && x.taken >= 0.15 * lastAtr);
  if (!h || h.k == null || c.length - 1 - h.k > 24) return null;
  const sell = h.side === 'buy';
  const entry = h.exitClose;
  // Past the sweep, and never closer than 0.6 ATR.
  const stop = sell ? Math.max(h.extreme + 0.1 * lastAtr, entry + 0.6 * lastAtr) : Math.min(h.extreme - 0.1 * lastAtr, entry - 0.6 * lastAtr);
  const risk = Math.abs(stop - entry);
  if (!(risk > 0)) return null;
  const t1 = sell ? entry - risk : entry + risk;
  const opp = zones.filter((z) => (sell ? z.side === 'sell' && z.level < t1 : z.side === 'buy' && z.level > t1)).sort((x, y) => (sell ? y.level - x.level : x.level - y.level))[0];
  const t2 = opp && Math.abs(opp.level - entry) <= 3 * risk ? opp.level : sell ? entry - 2 * risk : entry + 2 * risk;
  // What happened since.
  let state = 'open', hit = null;
  for (let j = h.k + 1; j < c.length; j++) {
    const k = c[j];
    const sl = sell ? k.h >= stop : k.l <= stop;
    const r1 = sell ? k.l <= t1 : k.h >= t1;
    const r2 = sell ? k.l <= t2 : k.h >= t2;
    if (sl && state === 'open') { state = 'stopped'; hit = k.t; break; }
    if (r2) { state = 't2'; hit = k.t; break; }
    if (r1 && state === 'open') { state = 't1'; hit = k.t; }
  }
  return {
    side: sell ? 'SELL' : 'BUY', at: c[h.k].t, entry: round(entry), stop: round(stop), t1: round(t1), t2: round(t2),
    r2: round(Math.abs(t2 - entry) / risk), state, hit, level: h.level, kind: h.kind, burst: h.burst,
  };
}

// Big resting orders in Binance's book that stood for a minute or more.
export class DepthWatch {
  // heatStep: price step of the heatmap and the live book (finer than the wall step).
  // mult: a wall is at least this many times the median level.
  constructor({ restBase, symbol, everyMs = 10000, minQty = 150, step = 0.5, heatStep = 0.1, mult = 6 }) {
    Object.assign(this, { restBase, symbol, everyMs, minQty, step, heatStep, mult });
    this.open = new Map(); // price -> { p, q, side, from, to }
    this.heat = new Map(); // minute -> Map(bucket -> largest resting size seen in that minute), today only (UTC)
    this.book = null; // the newest snapshot: { t, bids: [[p, q]], asks: [[p, q]] } at heatStep
    this.done = [];
    this.error = null;
  }

  start() {
    const tick = () => this.poll().catch((err) => { this.error = err.message; });
    tick();
    setInterval(tick, this.everyMs).unref?.();
  }

  async poll() {
    const res = await fetch(`${this.restBase}/fapi/v1/depth?symbol=${this.symbol}&limit=1000`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`depth HTTP ${res.status}`);
    const d = await res.json();
    this.ingest(d.bids ?? [], d.asks ?? [], Date.now());
    this.error = null;
  }

  // Levels are merged to `step` dollars. A wall is a level at least minQty and `mult` x the median.
  ingest(bids, asks, now) {
    this.keepHeat(bids, asks, now);
    const lv = new Map();
    for (const [side, rows] of [['bid', bids], ['ask', asks]]) {
      for (const [p, q] of rows) {
        // Same buckets as the live book (round down to the step; the tiny nudge stops 3646.1 / 0.1 = 36460.999…).
        const k = `${side}:${Math.round(Math.floor(+p / this.step + 1e-9) * this.step * 100) / 100}`;
        lv.set(k, (lv.get(k) ?? 0) + +q);
      }
    }
    const qs = [...lv.values()].sort((a, b) => a - b);
    const med = qs.length ? qs[Math.floor(qs.length / 2)] : 0;
    const cut = Math.max(this.minQty, med * this.mult);
    const seen = new Set();
    for (const [k, q] of lv) {
      if (q < cut) continue;
      seen.add(k);
      const [side, p] = k.split(':');
      const w = this.open.get(k);
      const qq = q >= 100 ? Math.round(q) : Math.round(q * 10) / 10;
      // q: its size now (what the book shows); max: the biggest it has been.
      if (w) { w.to = now; w.q = qq; w.max = Math.max(w.max ?? qq, qq); } else this.open.set(k, { p: +p, q: qq, max: qq, side, from: now, to: now });
    }
    for (const [k, w] of this.open) {
      if (seen.has(k)) continue;
      this.open.delete(k);
      if (w.to - w.from >= 60000) this.done.push(w);
    }
    const cut24 = now - DAY;
    this.done = this.done.filter((w) => w.to >= cut24).slice(-400);
  }

  list() {
    // live: standing in the newest snapshot (the page shows only those as walls now).
    return [...this.done.map((w) => ({ ...w, live: false })), ...[...this.open.values()].filter((w) => w.to - w.from >= 60000).map((w) => ({ ...w, live: true }))];
  }

  // Heatmap memory: per minute, the largest size resting at each heatStep bucket; the live book.
  keepHeat(bids, asks, now) {
    const hs = this.heatStep;
    const merge = (rows) => {
      const m = new Map();
      for (const [p, q] of rows) { const b = Math.floor(+p / hs + 1e-9); m.set(b, (m.get(b) ?? 0) + +q); }
      return m;
    };
    const mb = merge(bids), ma = merge(asks);
    const top = (m, desc) => [...m].sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0])).slice(0, 200).map(([b, q]) => [Math.round(b * hs * 100) / 100, Math.round(q * 1000) / 1000]);
    this.book = { t: now, bids: top(mb, true), asks: top(ma, false) };
    const minute = Math.floor(now / 60000) * 60000;
    const cell = this.heat.get(minute) ?? new Map();
    for (const m of [mb, ma]) for (const [b, q] of m) if (q > (cell.get(b) ?? 0)) cell.set(b, q);
    this.heat.set(minute, cell);
    const today = Math.floor(now / DAY) * DAY;
    for (const t of this.heat.keys()) if (t < today) this.heat.delete(t);
  }

  // The heatmap for the newest `last` chart candles: per candle, each bucket's largest size as a
  // level 1..9 (9 = the day's biggest, by the 97th percentile). Buckets below the median are left out.
  // Prices are bucket * step + gap. Also the live book (moved by gap) and each open wall's age.
  heatmap({ candles = [], tfMs = 300000, gap = 0, last = 150 } = {}) {
    const hs = this.heatStep;
    const cols = [];
    const all = [];
    for (const k of candles.slice(-last)) {
      const m = new Map();
      for (let t = Math.floor(k.t / 60000) * 60000; t < k.t + tfMs; t += 60000) {
        const cell = this.heat.get(t);
        if (cell) for (const [b, q] of cell) if (q > (m.get(b) ?? 0)) m.set(b, q);
      }
      if (m.size) { cols.push([k.t, m]); for (const q of m.values()) all.push(q); }
    }
    if (!all.length) return { step: hs, gap, cols: [], book: this.liveBook(gap) };
    all.sort((a, b) => a - b);
    const med = all[Math.floor(all.length / 2)], top = all[Math.floor(all.length * 0.97)] || all.at(-1);
    return {
      step: hs,
      gap,
      cols: cols.map(([t, m]) => [t, [...m].filter(([, q]) => q >= med).map(([b, q]) => [b, Math.max(1, Math.min(9, Math.ceil((9 * q) / top)))])]),
      book: this.liveBook(gap),
    };
  }

  liveBook(gap) {
    if (!this.book) return null;
    const g = (rows) => rows.map(([p, q]) => [Math.round((p + gap) * 100) / 100, q]);
    return { t: this.book.t, bids: g(this.book.bids), asks: g(this.book.asks) };
  }
}

// One-minute Binance futures candles with taker-buy volume, kept for a few days
// in memory (columns like flowdata.js). Used for BTC, which has no flow cache.
export class M1Feed {
  constructor({ restBase, symbol, days = 3 }) {
    Object.assign(this, { restBase, symbol, days });
    this.m1 = { t: [], o: [], h: [], l: [], c: [], v: [], b: [] };
    this.ready = false;
    this.error = null;
  }

  start() {
    const run = () => this.sync().catch((err) => { this.error = err.message; });
    run();
    setInterval(run, 60000).unref?.();
  }

  async page(start) {
    const res = await fetch(`${this.restBase}/fapi/v1/klines?symbol=${this.symbol}&interval=1m&limit=1500&startTime=${start}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`klines HTTP ${res.status}`);
    return res.json();
  }

  async sync() {
    const m = this.m1;
    let from = m.t.length ? m.t[m.t.length - 1] : Date.now() - this.days * DAY;
    for (let i = 0; i < Math.ceil((this.days * 1440) / 1500) + 1; i++) { // all of it on the first run
      const rows = await this.page(from);
      this.add(rows);
      if (rows.length < 1500) break;
      from = rows[rows.length - 1][0] + 60000;
    }
    const cut = Date.now() - this.days * DAY;
    const k = lowerBound(m.t, cut);
    if (k > 0) for (const key of Object.keys(m)) m[key].splice(0, k);
    this.ready = m.t.length > 0;
    this.error = null;
  }

  // Rows are Binance klines; the newest minute is replaced while it is still open.
  add(rows) {
    const m = this.m1;
    for (const r of rows) {
      const t = r[0];
      const n = m.t.length;
      if (n && t < m.t[n - 1]) continue;
      const i = n && t === m.t[n - 1] ? n - 1 : n;
      m.t[i] = t; m.o[i] = +r[1]; m.h[i] = +r[2]; m.l[i] = +r[3]; m.c[i] = +r[4]; m.v[i] = +r[5]; m.b[i] = +r[9];
    }
  }

  // Candles of `tfMs` from the minutes (when the chart has no other source).
  candles(tfMs, count) {
    const m = this.m1;
    const out = [];
    for (let i = 0; i < m.t.length; i++) {
      const t = Math.floor(m.t[i] / tfMs) * tfMs;
      const k = out[out.length - 1];
      if (!k || k.t !== t) out.push({ t, o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i] });
      else { k.h = Math.max(k.h, m.h[i]); k.l = Math.min(k.l, m.l[i]); k.c = m.c[i]; }
    }
    return out.slice(-count);
  }
}

// Candles where the delta jumps (≥ 2x its usual size) with a wide range, in the candle's own direction.
export function findAccels(c, deltas, tfMs) {
  const out = [];
  for (let i = ACC_N; i < c.length; i++) {
    let sd = 0, sr = 0;
    for (let j = i - ACC_N; j < i; j++) { sd += Math.abs(deltas[j] ?? 0); sr += c[j].h - c[j].l; }
    const ad = sd / ACC_N, ar = sr / ACC_N;
    const d = deltas[i] ?? 0;
    if (!ad || !ar) continue;
    const dr = Math.abs(d) / ad, r = (c[i].h - c[i].l) / ar;
    const bull = d > 0 && c[i].c > c[i].o;
    const bear = d < 0 && c[i].c < c[i].o;
    if (dr >= ACC_DR && r >= ACC_R && (bull || bear)) {
      out.push({ t: c[i].t, i, side: bull ? 'bull' : 'bear', d: Math.round(d), r: Math.round(r * 100) / 100, dr: Math.round(dr * 100) / 100, low: c[i].l, high: c[i].h, close: c[i].c });
    }
  }
  return out;
}

// A demand zone is the base under a bull accel: the small candles right before it (pullback or
// consolidation, up to BASE_MAX of them), from their lowest low (and the accel's) up to the accel's open.
// Supply is the same upside down. An accel with no base before it (the candle before is itself a big
// impulse, as in a rally) makes no zone, so no box lands on an FVG candle (user, 2026-12-03, like BTrader).
// It is broken once a candle closes through it.
// Buyers/sellers: Binance volume that traded inside the zone since it formed.
const BASE_MAX = 6, BASE_RANGE = 1.2, BASE_BODY = 0.7;
export function zonesFrom(c, accels, a, m1, gap, tfMs, { merge = true } = {}) {
  const out = [];
  for (const x of accels) {
    const i = x.i;
    const w = a[i] ?? (c[i].h - c[i].l);
    const bull = x.side === 'bull';
    const small = (k) => k && k.h - k.l <= BASE_RANGE * w && Math.abs(k.c - k.o) <= BASE_BODY * w;
    let b0 = i;
    while (b0 - 1 >= 0 && i - (b0 - 1) <= BASE_MAX && small(c[b0 - 1])) b0--;
    if (b0 === i) continue; // no base: the accel comes straight off another big candle
    const base = c.slice(b0, i);
    let lo, hi;
    // Top (bottom) at the accel's open, as before; the other edge at the base's lowest low (highest high).
    if (bull) {
      hi = c[i].o;
      lo = Math.min(c[i].l, ...base.map((k) => k.l));
      if (hi - lo < 0.3 * w) lo = hi - 0.3 * w;
      if (hi - lo > 1.5 * w) lo = hi - 1.5 * w;
    } else {
      lo = c[i].o;
      hi = Math.max(c[i].h, ...base.map((k) => k.h));
      if (hi - lo < 0.3 * w) hi = lo + 0.3 * w;
      if (hi - lo > 1.5 * w) hi = lo + 1.5 * w;
    }
    // The box starts at the candle whose wick made its edge: the lowest low (demand) or highest high
    // (supply) of the base and the accel (user, 2026-12-03).
    let k0 = b0;
    for (let k = b0; k <= i; k++) if (bull ? c[k].l < c[k0].l : c[k].h > c[k0].h) k0 = k;
    let broken = null, touched = null;
    for (let j = i + 1; j < c.length; j++) {
      if (bull ? c[j].c < lo : c[j].c > hi) { broken = c[j].t; break; }
      if (!touched && (bull ? c[j].l <= hi : c[j].h >= lo)) touched = c[j].t;
    }
    let buy = 0, sell = 0;
    if (m1?.t?.length) {
      const from = c[k0].t;
      const to = broken ?? c[c.length - 1].t + tfMs;
      for (let k = lowerBound(m1.t, from); k < m1.t.length && m1.t[k] < to; k++) {
        const h = m1.h[k] + gap, l = m1.l[k] + gap;
        if (h < lo || l > hi) continue;
        const f = Math.max(0.15, Math.min(1, (Math.min(h, hi) - Math.max(l, lo)) / Math.max(h - l, 1e-9)));
        buy += m1.b[k] * f;
        sell += (m1.v[k] - m1.b[k]) * f;
      }
    }
    const tot = buy + sell;
    out.push({
      side: bull ? 'demand' : 'supply', t: c[k0].t, at: x.t, lo: round(lo), hi: round(hi), broken, touched,
      buyers: tot ? Math.round((buy / tot) * 100) : null, est: tot ? Math.round(((buy - sell) / tot) * 100) : null,
    });
  }
  if (!merge) return out;
  // One zone per place: a newer zone that overlaps an older one of the same side replaces it.
  const keep = [];
  for (const z of out) {
    const k = keep.findIndex((o) => o.side === z.side && !o.broken && z.lo <= o.hi && o.lo <= z.hi);
    if (k >= 0) keep.splice(k, 1);
    keep.push(z);
  }
  return keep;
}

// Windows of SIDE_N candles no taller than SIDE_ATR x ATR, merged, and which way price left them.
export function findSideways(c, a) {
  const out = [];
  let cur = null;
  for (let i = SIDE_N - 1; i < c.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - SIDE_N + 1; j <= i; j++) { hi = Math.max(hi, c[j].h); lo = Math.min(lo, c[j].l); }
    const w = a[i];
    if (w && hi - lo <= SIDE_ATR * w) {
      if (cur && i - SIDE_N + 1 <= cur.i1) { cur.i1 = i; cur.hi = Math.max(cur.hi, hi); cur.lo = Math.min(cur.lo, lo); } else { cur = { i0: i - SIDE_N + 1, i1: i, hi, lo }; out.push(cur); }
    }
  }
  return out.map((b) => {
    let dir = null, at = null;
    for (let j = b.i1 + 1; j < c.length; j++) {
      if (c[j].c > b.hi) { dir = 'up'; at = c[j].t; break; }
      if (c[j].c < b.lo) { dir = 'down'; at = c[j].t; break; }
    }
    return { from: c[b.i0].t, to: c[b.i1].t, hi: round(b.hi), lo: round(b.lo), dir, at };
  });
}

// One-minute candles from Binance minute columns, moved onto the chart's prices by `gap`.
export function m1Candles(m1, count, gap = 0) {
  if (!m1?.t?.length) return [];
  const out = [];
  for (let i = Math.max(0, m1.t.length - count); i < m1.t.length; i++) {
    out.push({ t: m1.t[i], o: round(m1.o[i] + gap), h: round(m1.h[i] + gap), l: round(m1.l[i] + gap), c: round(m1.c[i] + gap) });
  }
  return out;
}

// Key levels (UTC days, weeks from Monday): yesterday's high/low/close, today's open, this and
// last week's high/low, today's Asia/London/New York session highs and lows, and today's
// volume profile (POC and the 70% value area). `step` = profile price step.
const SESS = [['asia', 'Asia', 0, 7], ['london', 'London', 7, 12], ['ny', 'New York', 12, 21]];
export function keyLevels(m1, { gap = 0, step = 0.5, now = Date.now() } = {}) {
  if (!m1?.t?.length) return [];
  const H = 3600000;
  const t0 = m1.t[m1.t.length - 1];
  const today = Math.floor(Math.min(now, t0) / DAY) * DAY;
  const range = (from, to) => {
    let hi = -Infinity, lo = Infinity, open = null, close = null;
    for (let i = lowerBound(m1.t, from); i < m1.t.length && m1.t[i] < to; i++) {
      hi = Math.max(hi, m1.h[i]); lo = Math.min(lo, m1.l[i]);
      if (open == null) open = m1.o[i];
      close = m1.c[i];
    }
    return open == null ? null : { hi, lo, open, close };
  };
  // The last day before today that has data (skips weekends).
  let prev = null, pd = today - DAY;
  for (let k = 0; k < 5 && !prev; k++, pd -= DAY) prev = range(pd, pd + DAY);
  const day = range(today, today + DAY);
  const dow = (new Date(today).getUTCDay() + 6) % 7; // Monday = 0
  const week0 = today - dow * DAY;
  const week = range(week0, today + DAY);
  const lastWeek = range(week0 - 7 * DAY, week0);
  const out = [];
  const add = (id, label, p, kind) => { if (Number.isFinite(p)) out.push({ id, label, p: round(p + gap), kind }); };
  if (prev) { add('pdh', 'PDH', prev.hi, 'day'); add('pdl', 'PDL', prev.lo, 'day'); add('pdc', 'PDC', prev.close, 'day'); }
  if (day) add('open', 'Day open', day.open, 'day');
  if (week) { add('wh', 'Week high', week.hi, 'week'); add('wl', 'Week low', week.lo, 'week'); }
  if (lastWeek) { add('pwh', 'PWH', lastWeek.hi, 'week'); add('pwl', 'PWL', lastWeek.lo, 'week'); }
  for (const [id, name, a, b] of SESS) {
    const s = range(today + a * H, today + b * H);
    if (s) { add(`${id}h`, `${name} high`, s.hi, 'session'); add(`${id}l`, `${name} low`, s.lo, 'session'); }
  }
  // Today's volume profile (yesterday's when today has barely started).
  const pf = profile(m1, day && t0 - today >= 2 * H ? today : pd + DAY, t0 + 60000, step);
  if (pf) { add('poc', 'POC', pf.poc, 'volume'); add('vah', 'VAH', pf.vah, 'volume'); add('val', 'VAL', pf.val, 'volume'); }
  return out.sort((a, b) => b.p - a.p);
}

// Volume by price between two times: the busiest price (POC) and the 70% value area around it.
export function profile(m1, from, to, step) {
  const bins = new Map();
  let total = 0;
  for (let i = lowerBound(m1.t, from); i < m1.t.length && m1.t[i] < to; i++) {
    const lo = Math.floor(m1.l[i] / step), hi = Math.floor(m1.h[i] / step);
    const n = hi - lo + 1;
    for (let k = lo; k <= hi; k++) bins.set(k, (bins.get(k) ?? 0) + m1.v[i] / n);
    total += m1.v[i];
  }
  if (!bins.size || !total) return null;
  const keys = [...bins.keys()].sort((a, b) => a - b);
  let pi = 0;
  keys.forEach((k, i) => { if (bins.get(k) > bins.get(keys[pi])) pi = i; });
  let a = pi, b = pi, sum = bins.get(keys[pi]);
  while (sum < 0.7 * total && (a > 0 || b < keys.length - 1)) {
    const up = b < keys.length - 1 ? bins.get(keys[b + 1]) : -1;
    const dn = a > 0 ? bins.get(keys[a - 1]) : -1;
    if (up >= dn) sum += bins.get(keys[++b]);
    else sum += bins.get(keys[--a]);
  }
  return { poc: (keys[pi] + 0.5) * step, vah: (keys[b] + 1) * step, val: keys[a] * step, bins: keys.map((k) => [k * step, bins.get(k)]) };
}

// Today's volume profile for the chart's right edge (yesterday's when today has barely started,
// like keyLevels): bars of `step` price with their volume, and the POC. Prices moved by `gap`.
export function dayProfile(m1, { gap = 0, step = 0.5, now = Date.now() } = {}) {
  if (!m1?.t?.length) return null;
  const H = 3600000;
  const t0 = m1.t[m1.t.length - 1];
  const today = Math.floor(Math.min(now, t0) / DAY) * DAY;
  let from = today;
  if (t0 - today < 2 * H) { // barely started: the last day before it that has data
    for (let k = 1; k <= 5; k++) { const d = today - k * DAY; if (lowerBound(m1.t, d) < lowerBound(m1.t, d + DAY)) { from = d; break; } }
  }
  const pf = profile(m1, from, t0 + 60000, step);
  if (!pf) return null;
  return { from, step, poc: round(pf.poc + gap), bins: pf.bins.map(([p, v]) => [round(p + gap), Math.round(v)]) };
}
