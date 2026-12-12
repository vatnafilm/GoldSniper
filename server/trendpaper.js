// Paper test of the trend strategy (shared/trend.js) on live Exness prices.
//
// Nothing here places an order. It keeps the 15-minute candle history current,
// runs the strategy over it each time a candle closes, and reports what a
// trader following the rules would have done: enter, move the stop, exit.
// Trades whose signal came after `since` (the moment this test was switched
// on) are the forward test; everything earlier is the backtest.

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { T1, runTrend, stats } from '../shared/trend.js';

const MIN = 60000;
const TF = T1.tf;
const CHECK_DAYS = 365; // the backtest's held-back year, counted from the day the rules were chosen
const CHOSEN = Date.parse('2026-11-25T00:00:00Z');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class TrendPaper extends EventEmitter {
  constructor(market, { dir = config.dataDir } = {}) {
    super();
    this.market = market;
    this.file = path.join(dir, 'exness-15m.json');
    this.stateFile = path.join(dir, 'trend-paper.json');
    this.c = []; // closed 15m candles
    this.symbol = '';
    this.result = null;
    this.state = { since: 0, entered: [], exited: [], stopSent: {} };
    this.stopped = null; // the open trade hit its stop inside the candle now forming
    this.syncing = false;
    this.error = null;
  }

  start() {
    try {
      const cols = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.symbol = cols.symbol ?? '';
      this.c = cols.t.map((t, i) => ({ t, o: cols.o[i], h: cols.h[i], l: cols.l[i], c: cols.c[i], v: cols.v?.[i] ?? 0 }));
    } catch { /* downloaded on the first sync */ }
    try {
      this.state = { ...this.state, ...JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) };
    } catch { /* first run */ }
    if (!this.state.since) {
      this.state.since = Date.now();
      this.saveState();
    }
    this.compute(false);
    setInterval(() => this.sync(), 20000);
    setTimeout(() => this.sync(), 8000);
  }

  saveState() {
    this.state.entered = this.state.entered.slice(-200);
    this.state.exited = this.state.exited.slice(-200);
    fs.writeFileSync(`${this.stateFile}.tmp`, JSON.stringify(this.state, null, 2));
    fs.renameSync(`${this.stateFile}.tmp`, this.stateFile);
  }

  // Bring the 15m history up to the last closed candle, through the live feed's API client (read-only).
  async sync() {
    const client = this.market.source === 'exness' && this.market.ready() ? this.market.feed?.client : null;
    if (this.syncing || !client?.accessPoint) return;
    const now = Date.now();
    if (this.symbol && this.symbol !== client.instrument) this.c = [];
    const lastT = this.c.length ? this.c[this.c.length - 1].t : now - 220 * 1440 * MIN;
    if (now < lastT + 2 * TF + 3000) return; // the candle after the last stored one is still forming
    this.syncing = true;
    try {
      let need = Math.min(Math.ceil((now - lastT) / TF) + 3, 22000);
      let from = now;
      const got = new Map();
      while (need > 0) {
        const count = Math.min(1000, need);
        const batch = await client.candles('15m', count, from);
        if (!batch.length) break;
        for (const x of batch) got.set(x.t, x);
        need -= count;
        if (batch[0].t <= lastT || batch[0].t >= from) break;
        from = batch[0].t;
        if (need > 0) await sleep(1500);
      }
      const fresh = [...got.values()].filter((x) => x.t > lastT && x.t + TF + 3000 <= Date.now()).sort((a, b) => a.t - b.t);
      if (!fresh.length) return;
      for (const x of fresh) this.c.push({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v ?? 0 });
      this.symbol = client.instrument;
      this.error = null;
      this.saveCandles();
      this.compute(true);
    } catch (err) {
      this.error = err.message;
      console.warn('[trend] could not update the 15m candles:', err.message);
    } finally {
      this.syncing = false;
    }
  }

  saveCandles() {
    const cols = { symbol: this.symbol, venue: 'Exness', tf: '15m', t: [], o: [], h: [], l: [], c: [], v: [] };
    for (const x of this.c) {
      cols.t.push(x.t); cols.o.push(x.o); cols.h.push(x.h); cols.l.push(x.l); cols.c.push(x.c); cols.v.push(x.v);
    }
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(cols));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  compute(announce) {
    if (this.c.length < T1.warmup + 1000) return;
    this.result = runTrend(this.c);
    this.stopped = null;
    if (announce) this.announce();
  }

  usable() {
    return this.market.source === 'exness' && Boolean(this.result);
  }

  isPaper(t) {
    return t.signalTime >= this.state.since;
  }

  // The trade running now: entered already, or signalled on the last closed
  // candle and entered at the open of the one forming.
  position() {
    const r = this.result;
    if (!r) return null;
    let p = null;
    if (r.open) p = { ...r.open };
    else if (r.pending) {
      const live = this.market.get('15m')?.at(-1);
      const entry = live && live.t === r.pending.time ? live.o : r.pending.ref;
      const risk = r.pending.dir * (entry - r.pending.stop);
      if (risk > T1.minRisk * r.pending.atr) p = { dir: r.pending.dir, signalTime: r.pending.signalTime, time: r.pending.time, entry, stop0: r.pending.stop, stop: r.pending.stop, risk, best: entry };
    }
    if (!p) return null;
    const hit = this.stopped?.signalTime === p.signalTime ? this.stopped : null;
    return { ...p, paper: this.isPaper(p), stoppedAt: hit?.price ?? null };
  }

  // Tell listeners about anything new since the last closed candle.
  announce() {
    const r = this.result;
    const s = this.state;
    let changed = false;
    for (const t of r.trades.slice(-20)) {
      if (!this.isPaper(t) || s.exited.includes(t.signalTime)) continue;
      s.exited.push(t.signalTime);
      delete s.stopSent[t.signalTime];
      changed = true;
      this.emit('event', { type: 'exit', trade: this.tradeView(t) });
    }
    const p = this.position();
    if (p?.paper) {
      if (!s.entered.includes(p.signalTime)) {
        s.entered.push(p.signalTime);
        s.stopSent[p.signalTime] = p.stop;
        changed = true;
        this.emit('event', { type: 'enter', trade: this.tradeView(p) });
      } else if (p.dir * (p.stop - (s.stopSent[p.signalTime] ?? p.stop0)) >= Math.max(1, 0.25 * r.now.atr)) {
        s.stopSent[p.signalTime] = p.stop;
        changed = true;
        this.emit('event', { type: 'stop', trade: this.tradeView(p) });
      }
    }
    if (changed) this.saveState();
  }

  // The candle now forming: has the running trade's stop been touched?
  onTick(candle) {
    const p = this.position();
    if (!p || p.stoppedAt !== null || !this.c.length || candle.t <= this.c[this.c.length - 1].t || candle.t < p.time) return;
    if (!(p.dir > 0 ? candle.l <= p.stop : candle.h >= p.stop)) return;
    const price = p.dir > 0 ? Math.min(candle.o, p.stop) : Math.max(candle.o, p.stop);
    this.stopped = { signalTime: p.signalTime, price };
    if (!p.paper || this.state.exited.includes(p.signalTime)) return;
    this.state.exited.push(p.signalTime);
    delete this.state.stopSent[p.signalTime];
    this.saveState();
    const r = (p.dir * (price - p.entry)) / p.risk - T1.cost / p.risk;
    this.emit('event', { type: 'exit', trade: this.tradeView({ ...p, exit: price, exitTime: candle.t, r }) });
  }

  tradeView(t) {
    const done = t.exit !== undefined;
    return {
      id: t.signalTime, dir: t.dir, time: t.time, entry: t.entry, stop0: t.stop0, stop: t.stop, risk: t.risk,
      exit: done ? t.exit : null, exitTime: done ? t.exitTime + TF : null, r: done ? t.r : null,
      // Dollars for 0.01 lot (1 ounce), after the assumed cost.
      usd: done ? t.dir * (t.exit - t.entry) - T1.cost : null,
      paper: this.isPaper(t),
    };
  }

  view() {
    const base = { rules: { breakoutHours: (T1.breakout * TF) / 3600000, stopAtr: T1.stopAtr, trailAtr: T1.trailAtr, cost: T1.cost }, since: this.state.since };
    if (this.market.source !== 'exness') return { ...base, available: false, reason: 'needs_exness' };
    if (!this.result) return { ...base, available: false, reason: 'loading' };
    const r = this.result;
    const paper = r.trades.filter((t) => this.isPaper(t));
    const back = r.trades.filter((t) => !this.isPaper(t));
    const checkFrom = CHOSEN - CHECK_DAYS * 86400000;
    let sum = 0;
    const curve = r.trades.map((t) => [Math.floor((t.exitTime + TF) / 1000), +(sum += t.r).toFixed(2)]);
    const p = this.position();
    return {
      ...base,
      available: true,
      symbol: this.symbol,
      lastCandle: this.c[this.c.length - 1].t + TF,
      now: r.now,
      position: p ? { ...this.tradeView(p), stoppedAt: p.stoppedAt } : null,
      paper: { stats: stats(paper), trades: paper.slice(-100).reverse().map((t) => this.tradeView(t)) },
      backtest: {
        from: this.c[0].t,
        checkFrom,
        design: stats(back.filter((t) => t.time < checkFrom)),
        check: stats(back.filter((t) => t.time >= checkFrom)),
        all: stats(back),
        recent: back.slice(-12).reverse().map((t) => this.tradeView(t)),
      },
      curve,
    };
  }
}
