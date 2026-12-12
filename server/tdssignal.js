// Top-down Sweep signals for Chart & Signal: gold, 5m, fixed settings.
//
// Separate from the chart's own signals (server/signals.js): it never changes
// them, never places an order, and its settings live here, not on the site.
// It reads the same closed one-minute Exness candles as the AI Bot, finds the
// rule's entries (shared/topdown.js) and follows each one with three targets:
//   TP1 hit -> stop to the entry, TP2 hit -> stop to TP1, TP3 hit -> done.
// Flat before the daily break, like the backtest. One signal at a time.

import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { TDS, prepareTds, scanTds, targetsTds, inSessionTds } from '../shared/topdown.js';
import { minutesToBreak } from '../shared/breakout5m.js';

const MIN = 60000;
const M5 = 5 * MIN;

// The settings the owner chose (30 Nov 2026): gold only, SL $10 to $15.
export const TDS_SIGNAL = { ...TDS, maxSl: 15 };

const KEEP = 200; // signals kept in the file
const FRESH = 10 * MIN; // a signal older than this when first seen is history, not news

export class TdsSignals extends EventEmitter {
  // `history()`: closed one-minute candles, newest last. `file`: where the signals are kept.
  constructor({ history, file, opt = TDS_SIGNAL, clock = Date.now }) {
    super();
    this.history = history;
    this.file = file;
    this.opt = opt;
    this.clock = clock;
    this.now = null; // what the rule saw on the last closed 5m candle
    this.lastMinute = 0;
    this.s = { trades: [], seen: [] };
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(d.trades)) this.s.trades = d.trades;
      if (Array.isArray(d.seen)) this.s.seen = d.seen;
    } catch { /* first start */ }
    this.primed = this.s.seen.length > 0;
  }

  save() {
    this.s.trades = this.s.trades.slice(-KEEP);
    this.s.seen = this.s.seen.slice(-KEEP * 3);
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      console.warn('[tds] save:', err.message);
    }
  }

  active() {
    return this.s.trades.find((t) => !t.done) ?? null;
  }

  // Called often: does the work once per new closed minute.
  check() {
    const c = this.history();
    if (c.length < 4000) return [];
    const last = c[c.length - 1].t;
    if (last === this.lastMinute) return [];
    this.lastMinute = last;
    const events = [];
    const open = this.active();
    if (open) this.follow(open, c, events);
    this.scan(c, events);
    if (events.length) this.save();
    for (const e of events) this.emit('event', e);
    return events;
  }

  // New entries on the 5m candles that closed lately.
  scan(c, events) {
    if (this.enabled === false) return; // switched off in the admin: open trades are still followed
    const p = prepareTds(c, this.opt);
    const { signals, last } = scanTds(p, this.opt, Math.max(0, p.c5.length - 600));
    this.now = last;
    const seen = new Set(this.s.seen);
    const now = this.clock();
    for (const s of signals) {
      if (seen.has(s.time)) continue;
      this.s.seen.push(s.time);
      seen.add(s.time);
      const closeAt = s.time + M5;
      // On the first run every signal already there is history.
      if (!this.primed || now - closeAt > FRESH) continue;
      if (this.active()) continue; // one at a time, as in the backtest
      if (minutesToBreak(closeAt) <= 30) continue; // too close to the daily break
      if (this.skip?.(closeAt)) continue; // outside the kill zones allowed in the admin
      const entry = p.c5[s.k].c;
      const risk = s.dir * (entry - s.stop);
      if (!(risk >= this.opt.minSl) || risk > this.opt.maxSl) continue;
      const tps = targetsTds(s.dir, entry, risk, this.opt);
      const t = {
        id: `tds-${s.time}`, strategy: 'tds', interval: '5m', time: closeAt, candle: s.time, side: s.dir > 0 ? 'BUY' : 'SELL', dir: s.dir,
        entry, sl: s.stop, stop: s.stop, risk, tp1: tps[0].tp, tp2: tps[1].tp, tp3: tps[2].tp,
        swept: s.zone, sweptAt: s.sweptAt, level: s.level, trend: s.dir,
        hits: [], legs: [null, null, null], done: false, res: null, r: null, exit: null, exitTime: null, checked: closeAt,
      };
      this.s.trades.push(t);
      events.push({ type: 'new', trade: { ...t } });
    }
    if (!this.primed) {
      this.primed = true;
      this.save();
    }
  }

  // Walk the minutes since the last look: stop first when a minute touches both.
  follow(t, c, events) {
    const d = t.dir;
    for (const b of c) {
      if (b.t < t.checked) continue;
      if (d > 0 ? b.l <= t.stop : b.h >= t.stop) {
        const res = t.hits.length === 0 ? 'sl' : t.hits.length === 1 ? 'be' : 'lock';
        this.finish(t, res, t.stop, b.t + MIN, events);
        return;
      }
      for (const k of [1, 2, 3]) {
        if (t.hits.includes(k)) continue;
        const tp = t[`tp${k}`];
        if (d > 0 ? b.h < tp : b.l > tp) break;
        t.hits.push(k);
        t.legs[k - 1] = tp;
        if (k === 1) t.stop = t.entry;
        if (k === 2) t.stop = t.tp1;
        if (k === 3) {
          t.checked = b.t + MIN;
          this.finish(t, 'tp3', tp, b.t + MIN, events);
          return;
        }
        events.push({ type: `tp${k}`, trade: { ...t, hits: [...t.hits], legs: [...t.legs] } });
      }
      t.checked = b.t + MIN;
      // Exness stops quoting a couple of minutes before the break: close a little earlier, like the AI Bot.
      if (minutesToBreak(b.t + MIN) <= 3) {
        this.finish(t, 'close', b.c, b.t + MIN, events);
        return;
      }
    }
  }

  finish(t, res, px, at, events) {
    for (let q = 0; q < 3; q++) if (t.legs[q] == null) t.legs[q] = px;
    t.done = true;
    t.res = res;
    t.exit = px;
    t.exitTime = at;
    t.r = t.legs.reduce((a, x) => a + t.dir * (x - t.entry), 0) / 3 / t.risk;
    events.push({ type: res, trade: { ...t, hits: [...t.hits], legs: [...t.legs] } });
  }

  // For the chart page.
  view() {
    const done = this.s.trades.filter((t) => t.done);
    const won = done.filter((t) => t.r > 0).length;
    const n = this.now;
    return {
      settings: { sweep: this.opt.sweep, session: this.opt.session, minSl: this.opt.minSl, maxSl: this.opt.maxSl, tp: [this.opt.tp1, this.opt.tp2, this.opt.tp3] },
      now: n ? { time: n.time, trend: n.trend, zone: n.zone, mssHigh: n.mssHigh, mssLow: n.mssLow, session: inSessionTds(this.opt.session, n.time + M5), armed: n.armed } : null,
      active: this.active(),
      trades: this.s.trades.slice(-40),
      stats: { n: done.length, won, netR: done.reduce((a, t) => a + t.r, 0) },
    };
  }
}
