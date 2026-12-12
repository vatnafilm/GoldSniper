// Strategy D, live: the 100-trade test (always running, paper only) and, when the owner picks it in
// the admin (Signal Strategy), the gold 5m and 15m signals of Chart & Signal, Telegram and Auto trade.
//
// Reads the same closed one-minute Exness candles as the AI Bot, once per new minute, and walks the
// rules of shared/strategyd.js over the minutes it has not seen yet. Never places an order itself.
// It also keeps the old rules' closed 5m and 15m signals from the same start, to compare.

import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { D_RULES, dayUtc, prepareD, rangeAt, stepD } from '../shared/strategyd.js';

const MIN = 60000;
const WINDOW = 20000; // minutes read each time (two weeks: same signals as the full history)
const FRESH = 10 * MIN; // a trade older than this when first seen (catch-up after a restart) is not announced
const COST = 0.3; // dollars per trade (spread and commission), taken off each R
export const D_TEST = { n: 100, passR: 3, passPf: 1.08, passDd: 12, failDd: 14, failAt: 60, failR: -8 };

export class DSignals extends EventEmitter {
  // `history()`: closed one-minute candles, oldest first. `kz()`: the admin's kill zones.
  // `oldTrades()`: the old rules' 5m and 15m signals (engine trades) for the comparison.
  constructor({ history, file, kz = () => null, oldTrades = () => [], clock = Date.now }) {
    super();
    this.history = history;
    this.file = file;
    this.kz = kz;
    this.oldTrades = oldTrades;
    this.clock = clock;
    this.lastMinute = 0;
    this.price = null;
    this.s = { start: null, lastT: null, book: { open: null, lastExit: null, perDay: {} }, trades: [], skips: [], old: {} };
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d && typeof d === 'object') this.s = { ...this.s, ...d, book: { ...this.s.book, ...(d.book ?? {}) } };
    } catch { /* first start */ }
  }

  save() {
    this.s.trades = this.s.trades.slice(-2000);
    this.s.skips = this.s.skips.slice(-60);
    const keep = dayUtc(this.clock()) - 3;
    for (const k of Object.keys(this.s.book.perDay)) if (Number(k) < keep) delete this.s.book.perDay[k];
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      console.warn('[strategy d] save:', err.message);
    }
  }

  // Called often: works once per new closed minute. Returns the events (also emitted).
  check() {
    const c = this.history();
    if (c.length < 8000) return [];
    const last = c[c.length - 1].t;
    this.price = c[c.length - 1].c;
    this.recordOld();
    if (last === this.lastMinute) return [];
    this.lastMinute = last;
    const now = this.clock();
    if (!this.s.lastT) { // first start: the test begins with the next minute
      this.s.start = now;
      this.s.lastT = last;
      this.save();
      console.log('[strategy d] test started');
      return [];
    }
    if (last <= this.s.lastT) return [];
    const P = prepareD(c.slice(-WINDOW), { kz: this.kz() });
    this.P = P;
    let from = P.M.n;
    for (let i = P.M.n - 1; i >= 0 && P.M.t[i] > this.s.lastT; i--) from = i;
    if (this.s.lastT < P.M.t[0]) { // away longer than the window: start again from now, keep the open trade's rules
      console.warn('[strategy d] minutes missing since the last check: skipped');
      from = P.M.n;
    }
    const events = [];
    stepD(P, this.s.book, from, P.M.n - 1, (type, t, x) => {
      if (type === 'skip') {
        this.s.skips.push({ id: x.signal.id, tf: x.signal.tf, time: x.signal.time, dir: x.signal.dir, why: x.why, pd: x.pd });
        return;
      }
      if (type === 'new') {
        t.late = now - t.time > FRESH;
        events.push({ type, trade: t });
        return;
      }
      this.s.trades.push(t);
      events.push({ type, trade: t });
    });
    this.s.lastT = last;
    this.save();
    for (const e of events) {
      const t = e.trade;
      console.log(`[strategy d] ${e.type} ${t.side} ${t.interval} @ ${t.entry.toFixed(2)}${t.done ? ` -> ${t.exit.toFixed(2)} (${t.r.toFixed(2)}R)` : ` sl ${t.sl.toFixed(2)} tp ${t.tp2.toFixed(2)}`}`);
      this.emit('event', e);
    }
    return events;
  }

  // The old rules' closed 5m and 15m signals since the test began.
  recordOld() {
    if (!this.s.start) return;
    let n = 0;
    for (const t of this.oldTrades()) {
      if (!t.done || t.time < this.s.start || this.s.old[t.id] || !(t.risk > 0)) continue;
      const r = t.res === 'tp2' ? (t.tp1R + t.tp2R) / 2 : t.res === 'be' ? t.tp1R / 2 : t.res === 'sl' ? -1 : 0;
      this.s.old[t.id] = { tf: t.interval, time: t.time, dir: t.dir, r, risk: t.risk };
      n++;
    }
    if (n) this.save();
  }

  // Trades in the engine's shape, for the chart's signals when D is chosen (newest last).
  trades(tf) {
    const out = this.s.trades.filter((t) => t.interval === tf && !t.late).slice(-150);
    const o = this.s.book.open;
    if (o && o.interval === tf && !o.late) out.push(o);
    return out.map((t) => ({ ...t, stop: t.stop ?? t.sl }));
  }

  // The admin's test card.
  summary() {
    const closed = this.s.trades;
    const net = (t) => t.r - COST / t.risk;
    const run = (list) => {
      let eq = 0;
      let pk = 0;
      let dd = 0;
      let gp = 0;
      let gl = 0;
      const curve = [];
      for (const r of list) {
        eq += r;
        pk = Math.max(pk, eq);
        dd = Math.max(dd, pk - eq);
        if (r > 0) gp += r;
        else gl -= r;
        curve.push(+eq.toFixed(2));
      }
      return { n: list.length, win: list.filter((r) => r > 0).length, r: +eq.toFixed(2), dd: +dd.toFixed(2), pf: gl ? +(gp / gl).toFixed(2) : null, curve };
    };
    const d = run(closed.map(net));
    const oldList = Object.values(this.s.old).sort((a, b) => a.time - b.time);
    const old = run(oldList.map((t) => t.r - COST / t.risk));
    delete old.curve;
    const T = D_TEST;
    const verdict = d.dd > T.failDd || (d.n >= T.failAt && d.r <= T.failR) ? 'fail'
      : d.n >= T.n ? (d.r > T.passR && (d.pf ?? 0) >= T.passPf && d.dd <= T.passDd ? 'pass' : 'fail') : 'running';
    const o = this.s.book.open;
    let open = null;
    if (o) {
      const px = this.price ?? o.entry;
      const r = this.P ? rangeAt(this.P, this.clock()) : null;
      open = { ...o, now: px, rNow: +((o.dir * (px - o.entry)) / o.risk).toFixed(2), left: Math.max(0, Math.round((o.until - this.clock()) / MIN)), rangeNow: r };
    }
    return {
      start: this.s.start, rules: D_RULES, test: T, verdict, open,
      ...d, recent: closed.slice(-30).reverse().map((t) => ({ id: t.id, tf: t.interval, side: t.side, time: t.time, entry: t.entry, sl: t.sl, tp: t.tp2, pd: t.pd, res: t.res, exit: t.exit, exitTime: t.exitTime, r: +net(t).toFixed(2), late: Boolean(t.late) })),
      old, skips: this.s.skips.slice(-10).reverse(),
    };
  }
}
