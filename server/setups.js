// Strategy 2 setups for the Review page: what the engine saw, on the same
// one-minute prices the trader looks at, plus the trader's own verdict on each.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { store } from './store.js';
import { aggregate } from '../shared/orderflow.js';
import { dayAnchor, firstAt, openMinutes, structure } from '../shared/smc.js';
import { BIG_TREND_NAME, S2, bigTrend, liquidityLevels, simulate2 } from '../shared/sweep.js';

const MIN = 60000;
const HOUR = 60 * MIN;
const WARMUP_DAYS = 30; // extra history so the 4h trend average has settled
const FILE = path.join(config.dataDir, 'exness-1m.json');
const KEYS = ['t', 'o', 'h', 'l', 'c', 'v', 'b'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const REVIEW_REASONS = ['trend', 'sweep', 'weak', 'time', 'level', 'room', 'other'];

export class Setups {
  constructor(market, flow) {
    this.market = market;
    this.flow = flow;
    this.ex = null; // Exness one-minute candles, as columns
    this.cache = null;
    this.syncing = false;
    this.savedAt = Date.now();
  }

  start() {
    try {
      const cols = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (Array.isArray(cols.t)) this.ex = cols;
    } catch { /* not downloaded yet */ }
    setInterval(() => this.syncExness(), 60000);
    setTimeout(() => this.syncExness(), 15000);
  }

  // Keep the Exness minutes current, through the live feed's own API client.
  async syncExness() {
    const client = this.market.source === 'exness' && this.market.ready() ? this.market.feed?.client : null;
    if (this.syncing || !client?.accessPoint) return;
    this.syncing = true;
    try {
      if (!this.ex || this.ex.symbol !== client.instrument) this.ex = { symbol: client.instrument, venue: 'Exness', t: [], o: [], h: [], l: [], c: [], v: [], b: [] };
      const cols = this.ex;
      const lastT = cols.t.length ? cols.t[cols.t.length - 1] : Date.now() - 45 * 1440 * MIN;
      let need = Math.min(Math.ceil((Date.now() - lastT) / MIN) + 3, 45 * 1440);
      let from = Date.now();
      const got = new Map();
      while (need > 0) {
        const n = Math.min(1000, need);
        const batch = await client.candles('M1', n, from);
        if (!batch.length) break;
        for (const c of batch) got.set(c.t, c);
        need -= n;
        if (batch[0].t <= lastT || batch[0].t >= from) break;
        from = batch[0].t;
        if (need > 0) await sleep(1500);
      }
      // The newest stored minute may have been unfinished: replace it.
      if (cols.t.length) for (const k of KEYS) cols[k].pop();
      const after = cols.t.length ? cols.t[cols.t.length - 1] : -Infinity;
      for (const c of [...got.values()].sort((a, b) => a.t - b.t)) {
        if (c.t <= after) continue;
        cols.t.push(c.t); cols.o.push(c.o); cols.h.push(c.h); cols.l.push(c.l); cols.c.push(c.c); cols.v.push(c.v); cols.b.push(0);
      }
      this.cache = null;
      if (Date.now() - this.savedAt > 15 * 60000) {
        fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(cols));
        fs.renameSync(`${FILE}.tmp`, FILE);
        this.savedAt = Date.now();
      }
    } catch (err) {
      console.warn('[setups] could not update Exness minutes:', err.message);
    } finally {
      this.syncing = false;
    }
  }

  // The one-minute candles that match the site's price source.
  minutes() {
    if (this.market.source === 'exness' && this.ex?.t.length) return { cols: this.ex, venue: `Exness ${this.ex.symbol}` };
    if (this.market.source !== 'exness' && this.flow.ready) return { cols: this.flow.m1, venue: `Binance ${config.symbol}` };
    return null;
  }

  compute(days = 30) {
    const src = this.minutes();
    if (!src) return null;
    const n = src.cols.t.length;
    const key = `${src.venue}:${n}:${src.cols.t[n - 1]}:${src.cols.c[n - 1]}`;
    if (this.cache?.key === key || (this.cache && Date.now() - this.cache.at < 30000 && this.cache.venue === src.venue)) return this.cache;
    const start = firstAtColumn(src.cols.t, Date.now() - (days + WARMUP_DAYS) * 1440 * MIN);
    const slice = {};
    for (const k of KEYS) slice[k] = src.cols[k].slice(start);
    const m1 = openMinutes(slice);
    const c1 = aggregate(m1, MIN);
    const levels = [15, 30].flatMap((m) => {
      const tf = aggregate(m1, m * MIN);
      return liquidityLevels(tf, m * MIN, structure(tf, S2.swing), S2.swing, `${m}m`);
    }).sort((a, b) => a.knownAt - b.knownAt);
    // overlap: every setup is listed, even if an earlier trade was still open.
    // The big trend the setups must follow: 1h and 4h pointing the same way.
    const trend = bigTrend(aggregate(m1, HOUR), aggregate(m1, 4 * HOUR, dayAnchor));
    const trades = simulate2(c1, levels, structure(c1, S2.swing), { ...S2, trend, overlap: true });
    const since = Date.now() - days * 1440 * MIN;
    // Ids carry the rule version ("2": candle close inside the FVG or OB), so
    // verdicts given under the earlier rule never attach to these setups.
    const setups = trades.filter((t) => t.time >= since).map((t) => {
      const byMss = t.trigger !== 'cisd';
      return {
        id: `${t.dir > 0 ? 'B' : 'S'}2-${t.levelTime}-${t.sweepTime}-${t.confirmTime}`,
        dir: t.dir, tf: t.tf, level: t.level, levelTime: t.levelTime,
        sweepTime: t.sweepTime, extreme: t.extreme, extremeTime: t.extremeTime,
        confirmTime: t.confirmTime, trigger: byMss ? 'mss' : 'cisd',
        confirmLevel: byMss ? t.mssLevel : t.cisdLevel, confirmLevelTime: byMss ? t.mssTime : t.cisdTime,
        kind: t.kind, zone: t.zone, entry: t.entry, entryTime: t.time - MIN, sl: t.sl, tp: t.tp,
        res: t.res, exitTime: t.exitTime ?? null, r: t.done ? t.r : null,
      };
    }).reverse();
    this.cache = { key, at: Date.now(), venue: src.venue, c1, setups };
    return this.cache;
  }

  list() {
    const data = this.compute();
    if (!data) return null;
    const reviews = store.reviews();
    const setups = data.setups.map((s) => ({ ...s, review: reviews[s.id] ?? null }));
    const group = (vote) => {
      const g = setups.filter((s) => (s.review?.vote ?? null) === vote);
      const closed = g.filter((s) => s.r !== null);
      return { n: g.length, closed: closed.length, wins: closed.filter((s) => s.res === 'tp').length, netR: closed.reduce((a, s) => a + s.r, 0) };
    };
    const reasons = {};
    for (const s of setups) for (const r of s.review?.reasons ?? []) reasons[r] = (reasons[r] ?? 0) + 1;
    return { venue: data.venue, rules: { stop: S2.stop, target: S2.stop * S2.target, trend: BIG_TREND_NAME }, setups, summary: { up: group('up'), down: group('down'), open: group(null), reasons } };
  }

  // One-minute candles between two times, for drawing a setup.
  candles(from, to) {
    const data = this.compute();
    if (!data) return null;
    const a = firstAt(data.c1, from);
    const b = Math.min(firstAt(data.c1, to + 1), a + 900);
    return data.c1.slice(a, b).map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c }));
  }
}

function firstAtColumn(t, time) {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
