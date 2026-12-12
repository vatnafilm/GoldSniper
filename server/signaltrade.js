// Auto trade for the Chart & Signal page: when the indicator engine opens a
// signal on a timeframe the trader picked, open it on the Exness account of the
// site's one API key (the AI Bot's too), or on paper.
//
// Like the AI Bot, real orders go only to an account Exness reports as a demo
// (checked before starting and before every order), every order carries its
// stop and target at the broker, and the results are kept apart from the bot's
// (each side follows only its own position ids).
//
// Exits: either the signal's own (SL, TP1, TP2 from the chart) or the trader's
// numbers in dollars from the entry. One or two positions per signal: TP1, or
// TP1 + TP2. Optionally, once TP1 is reached the stop of the second moves to the
// entry plus a little. One open trade per timeframe; no new entry once the day's
// losses reach the limit.

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { ExnessError } from './exness.js';
import { dayKey } from './bot.js';
import { cleanKz, defaultKz, kzAllows } from './killzone.js';

const MIN = 60000;
// Dollars that 1.00 standard lot makes per 1.00 of price: gold 100 oz, BTC 1 coin, USTEC 1.
const PER_LOT = { XAUUSD: 100, BTCUSD: 1, NAS100: 1 };
// 'tds' = the Top-down Sweep signals (gold 5m only).
export const SIG_TFS = ['5m', '15m', '1h', '4h', 'tds'];
// Each pair's own first settings: its prices move in very different steps.
export const PAIR_DEFAULTS = {
  XAUUSD: {},
  BTCUSD: { tfs: ['15m', '1h'], sl: 300, tp1: 300, tp2: 600, beUsd: 300, beLock: 20, maxSpread: 40, maxDayLoss: 20, realMaxDayLoss: 20 },
  NAS100: { tfs: ['15m', '1h'], volume: 0.05, sl: 40, tp1: 40, tp2: 80, beUsd: 40, beLock: 3, maxSpread: 5, maxDayLoss: 20, realMaxDayLoss: 20, realMaxLot: 0.1 },
};

export const SIG_DEFAULTS = {
  tfs: ['5m', '15m'], // timeframes whose signals are traded
  volume: 0.01, // lots per position
  legs: 2, // 1 = TP1 only, 2 = half at TP1 and half at TP2
  exits: 'signal', // 'signal' = the chart's SL/TP1/TP2, 'own' = the numbers below
  sl: 5, // dollars from the entry ('own' only)
  tp1: 5,
  tp2: 10,
  be: true, // auto break-even: the stop moves to the entry + beLock
  beMode: 'tp1', // when: 'tp1' = TP1 reached, 'r' = beR x the stop distance in profit, 'usd' = beUsd dollars of price in profit
  beR: 1,
  beUsd: 10,
  beLock: 0.5,
  maxDayLoss: 100, // dollars: no new entry once the day has lost this much
  realMaxLot: 0.05, // real money only: no position above this volume
  realMaxDayLoss: 50, // real money only: no new entry once the day has lost this much
  maxSpread: 0.5, // dollars
  maxQuoteAge: 5000, // ms
  // Gold only (user, 2026-12-03): when the bot may enter. mode 'all' = any time, 'kz' = only in the kill zones and
  // timeframes switched on (New York hours, like the admin's Kill zone page). days: Cambodia weekdays (0 = Sunday).
  schedule: { mode: 'all', zones: defaultKz().zones, days: [1, 2, 3, 4, 5] },
};

export class SignalTrader extends EventEmitter {
  // symbol: the pair. paperOnly: no orders to the broker (NAS100: Exness gives no
  // USTEC prices to the API, so its stop and targets could not be placed right).
  constructor({ market, broker, dir = config.dataDir, clock = Date.now, symbol = 'XAUUSD', file = null, paperOnly = false }) {
    super();
    this.symbol = symbol;
    this.perLot = PER_LOT[symbol] ?? 100;
    this.paperOnly = paperOnly;
    this.defaults = { ...SIG_DEFAULTS, ...(PAIR_DEFAULTS[symbol] ?? {}) };
    this.market = market;
    this.broker = broker;
    this.clock = clock;
    this.file = path.join(dir, file ?? 'signaltrade.json');
    this.s = { running: false, mode: 'paper', cent: null, settings: { ...this.defaults }, positions: [], trades: [], log: [] };
    this.q = null;
    this.account = null;
    this.error = null;
    this.busy = false;
    this.resuming = false;
  }

  start() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.s = { ...this.s, ...saved, settings: { ...this.defaults, ...(saved.settings ?? {}) } };
      for (const p of this.s.positions) delete p.beBusy;
    } catch { /* first run */ }
    // Demo orders continue after a restart only once the account is checked again.
    this.broker.want = this.s.mode === 'real' ? 'real' : 'demo';
    this.broker.maxLot = this.s.settings.realMaxLot;
    if (this.s.running && this.s.mode !== 'paper') {
      this.s.running = false;
      this.resuming = true;
      setTimeout(() => this.resume(), 15000);
    }
    this.market.on('quote', (q) => this.onQuote(q));
    this.timer = setInterval(() => this.poll().catch((err) => console.warn('[auto]', err.message)), 4000);
  }

  save() {
    this.s.trades = this.s.trades.slice(-1000);
    this.s.log = this.s.log.slice(-300);
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  note(type, code = '', data = null) {
    this.s.log.push({ t: this.clock(), type, code, ...(data ? { data } : {}) });
  }

  async resume() {
    if (!this.resuming) return;
    try {
      this.broker.want = this.s.mode === 'real' ? 'real' : 'demo';
      this.account = { ...(await this.broker.check(true)) };
      this.s.cent = Boolean(this.account.cent);
      this.resuming = false;
      this.s.running = true;
      this.note('start', 'resume');
      this.save();
      this.emit('event', { type: 'resume' });
    } catch (err) {
      if (['no_client', 'network', 'rate_limit'].includes(err.code)) setTimeout(() => this.resume(), 60000);
      else {
        this.resuming = false;
        this.fail(err);
      }
    }
  }

  fail(err) {
    this.error = { code: err.code ?? 'error', message: err.message };
    this.s.running = false;
    this.note('error', this.error.code, { message: err.message });
    this.save();
    this.emit('event', { type: 'error', error: this.error });
  }

  today(mode = this.s.mode) {
    const key = dayKey(this.clock());
    return this.s.trades.filter((t) => t.mode === mode && dayKey(t.exitTime) === key);
  }

  // Why a new signal may not be traded now, or null.
  blocked() {
    const set = this.s.settings;
    if (!this.q || this.clock() - this.q.t > set.maxQuoteAge) return 'no_quote';
    if (this.q.ask - this.q.bid > set.maxSpread) return 'spread';
    const lost = this.today().reduce((a, t) => a + t.usd, 0);
    if (lost <= -set.maxDayLoss) return 'daily_loss';
    if (this.s.mode === 'real' && lost <= -set.realMaxDayLoss) return 'real_loss';
    return null;
  }

  skip(code, data = null) {
    this.note('skip', code, data);
    this.save();
  }

  // A signal event from the chart engine.
  async onSignal(event) {
    if (event.type === 'time' || event.type === 'flip') return this.closeSignal(event.trade.id, event.type);
    if (event.type !== 'new' || !this.s.running || this.resuming) return;
    const sig = event.trade;
    const set = this.s.settings;
    if (!set.tfs.includes(sig.interval)) return;
    const off = this.offSchedule(sig.interval);
    if (off) return this.skip(off, { interval: sig.interval });
    if (this.s.positions.some((p) => p.interval === sig.interval)) return this.skip('busy_tf', { interval: sig.interval });
    if (this.s.positions.some((p) => p.signalId === sig.id) || this.s.trades.some((t) => t.signalId === sig.id)) return;
    const block = this.blocked();
    if (block) return this.skip(block, { interval: sig.interval });
    await this.enter(sig);
  }

  // Strategy D closes its trade at market after 90 minutes or on an opposite signal: so do we.
  async closeSignal(signalId, reason) {
    for (const p of this.s.positions.filter((x) => x.signalId === signalId)) {
      p.closeReason = reason;
      if (p.mode === 'paper') {
        const price = this.q ? (p.dir > 0 ? this.q.bid : this.q.ask) : null;
        if (price == null) continue;
        for (const leg of p.legs.filter((l) => l.open)) this.finishLeg(p, leg, price, reason, this.clock());
        continue;
      }
      for (const leg of p.legs.filter((l) => l.open && l.id)) {
        try {
          await this.broker.close(leg.id); // the next poll() records the result with this reason
        } catch (err) {
          console.warn(`[auto] could not close ${leg.id}:`, err.message);
        }
      }
    }
  }

  // Gold's schedule: 'off_day' or 'off_zone' when the bot may not enter a `tf` signal now, else null.
  offSchedule(tf) {
    const sc = this.symbol === 'XAUUSD' ? this.s.settings.schedule : null;
    if (!sc) return null;
    const now = this.clock();
    if (Array.isArray(sc.days) && !sc.days.includes(new Date(now + 7 * 3600000).getUTCDay())) return 'off_day';
    if (sc.mode === 'kz' && !kzAllows({ mode: 'only', zones: sc.zones }, tf, now)) return 'off_zone';
    return null;
  }

  // Where the stop and targets go for a fill at `fill`.
  levels(sig, fill) {
    const set = this.s.settings;
    const d = sig.dir ?? (sig.side === 'BUY' ? 1 : -1);
    const own = set.exits === 'own';
    const stop = own ? fill - d * set.sl : sig.sl;
    const tps = (own ? [fill + d * set.tp1, fill + d * set.tp2] : [sig.tp1, sig.tp2]).slice(0, set.legs === 1 ? 1 : 2);
    return { d, stop, tps };
  }

  async enter(sig) {
    const set = this.s.settings;
    const d0 = sig.dir ?? (sig.side === 'BUY' ? 1 : -1);
    const fill = d0 > 0 ? this.q.ask : this.q.bid;
    const { d, stop, tps } = this.levels(sig, fill);
    // The price has already run past the first target or back through the stop: too late.
    if (!(d * (fill - stop) > 0) || !(d * (tps[0] - fill) > 0)) return this.skip('moved', { interval: sig.interval });
    // Four decimals: a cent account's 0.05 (MT5) lot is 0.0005 standard lots, which toFixed(2) made 0.00.
    const volume = String(+set.volume.toFixed(4));
    const base = { signalId: sig.id, interval: sig.interval, dir: d, stop, risk: d * (fill - stop), volume, be: false, opt: { be: set.be, beLock: set.beLock, beMode: set.beMode ?? 'tp1', beR: set.beR, beUsd: set.beUsd } };
    if (this.s.mode === 'paper') {
      const legs = tps.map((tp, i) => ({ k: i + 1, id: `P${sig.id}-${i + 1}`, tp, entry: fill, open: true }));
      return this.open({ ...base, mode: 'paper', time: this.clock(), entry: fill, legs });
    }
    this.busy = true;
    const legs = [];
    let first = null;
    let problem = null;
    const tag = String(sig.id).replace(/[^\w-]/g, '').slice(-40);
    try {
      for (let i = 0; i < tps.length; i++) {
        const r = await this.broker.open({ dir: d, stop, tp: tps[i], volume, key: `gs-sig-${tag}-${i + 1}`, ref: fill });
        first ??= r;
        // shift: the broker's price minus the chart's (NAS100 as USTEC); levels stay in the chart's prices.
        legs.push({ k: i + 1, id: r.positionId, tp: tps[i], entry: r.shift != null ? fill : r.entry ?? fill, shift: r.shift ?? 0, open: true });
      }
    } catch (err) {
      problem = err;
    }
    if (legs.length) this.open({ ...base, mode: this.s.mode, time: first.time ?? first.sentAt, entry: legs[0].entry, risk: d * (legs[0].entry - stop), legs });
    this.busy = false;
    if (problem) this.fail(problem);
  }

  open(p) {
    this.s.positions.push(p);
    this.note('enter', p.dir > 0 ? 'buy' : 'sell', { interval: p.interval, entry: p.entry, stop: p.stop, tps: p.legs.map((l) => l.tp), mode: p.mode });
    this.save();
    this.emit('event', { type: 'enter', trade: p });
  }

  finishLeg(p, leg, exit, reason, time, usd = null) {
    leg.open = false;
    leg.reason = reason;
    const dollars = usd ?? p.dir * (exit - leg.entry) * Number(p.volume) * this.perLot;
    const trade = {
      mode: p.mode, signalId: p.signalId, interval: p.interval, dir: p.dir, time: p.time, entry: leg.entry, stop: p.stop, tp: leg.tp,
      volume: p.volume, leg: leg.k, exit, exitTime: time, reason, usd: dollars,
    };
    this.s.trades.push(trade);
    if (!p.legs.some((l) => l.open)) this.s.positions = this.s.positions.filter((x) => x !== p);
    this.note('exit', reason, { interval: p.interval, leg: leg.k, exit, usd: dollars, mode: p.mode });
    this.save();
    this.emit('event', { type: 'exit', trade, position: p });
  }

  // Paper fills on the live price; for every open trade, break-even once TP1 is in.
  onQuote(q) {
    this.q = q;
    for (const p of [...this.s.positions]) {
      const price = p.dir > 0 ? q.bid : q.ask;
      if (p.mode === 'paper') {
        if (p.dir * (price - p.stop) <= 0) {
          for (const leg of p.legs.filter((l) => l.open)) this.finishLeg(p, leg, price, p.be ? 'be' : 'sl', q.t);
          continue;
        }
        for (const leg of p.legs) if (leg.open && p.dir * (price - leg.tp) >= 0) this.finishLeg(p, leg, leg.tp, 'tp', q.t);
      }
      if (this.s.positions.includes(p)) this.breakEven(p, price);
    }
  }

  breakEven(p, price) {
    if (!p.opt?.be || p.be || p.beBusy || !p.legs.some((l) => l.open)) return;
    const mode = p.opt.beMode ?? 'tp1';
    const gain = p.dir * (price - p.entry);
    if (mode === 'r') {
      if (!(gain >= p.opt.beR * p.risk - 1e-6)) return;
    } else if (mode === 'usd') {
      if (!(gain >= p.opt.beUsd - 1e-6)) return;
    } else {
      const first = p.legs.find((l) => l.k === 1);
      if (!first || first.open || first.reason !== 'tp') return;
    }
    const stop = p.entry + p.dir * p.opt.beLock;
    const done = () => {
      p.stop = stop;
      p.be = true;
      p.beBusy = false;
      this.note('be', p.mode, { interval: p.interval, stop });
      this.save();
      this.emit('event', { type: 'be', trade: p });
    };
    if (p.mode === 'paper') return done();
    p.beBusy = true;
    (async () => {
      for (const leg of p.legs.filter((l) => l.open && l.id)) await this.broker.moveStop(leg.id, stop + (leg.shift ?? 0), leg.tp + (leg.shift ?? 0));
    })().then(done, (err) => {
      p.beBusy = false;
      p.beTries = (p.beTries ?? 0) + 1;
      if (p.beTries >= 5) p.be = true; // the broker keeps refusing: the original stop stays
      console.warn('[auto] stop not moved:', err.message);
    });
  }

  // Demo: the broker holds the stops and targets; watch for positions to disappear.
  async poll() {
    if (this.busy) return;
    const open = this.s.positions.filter((p) => p.mode !== 'paper');
    if (!open.length) return;
    this.busy = true;
    try {
      const st = await this.broker.state();
      this.account = { ...(this.account ?? {}), balance: st.balance, equity: st.equity };
      for (const p of open) {
        for (const leg of p.legs.filter((l) => l.open)) {
          if (leg.id && st.positions.includes(leg.id)) continue;
          const res = await this.broker.closed(leg.id, p.time);
          if (!res) continue;
          res.exit -= leg.shift ?? 0;
          const near = (level, side) => side * p.dir * (res.exit - level) >= -0.4;
          const reason = p.closeReason ?? (near(leg.tp, 1) ? 'tp' : near(p.stop, -1) ? (p.be ? 'be' : 'sl') : 'manual');
          this.finishLeg(p, leg, res.exit, reason, res.time, res.profit);
        }
      }
    } catch (err) {
      if (!['network', 'rate_limit', 'no_client'].includes(err.code)) console.warn('[auto]', err.message);
    } finally {
      this.busy = false;
    }
  }

  async startTrading(mode, confirm = '') {
    if (!['paper', 'demo', 'real'].includes(mode)) throw new ExnessError('bad_mode', 'Unknown mode');
    if (mode !== 'paper' && this.paperOnly) throw new ExnessError('paper_only', `${this.symbol} trades on Paper only for now`);
    const set = this.s.settings;
    if (mode === 'real') {
      if (String(confirm).trim() !== 'REAL') throw new ExnessError('real_confirm', 'Type REAL to start with real money');
      if (!(set.volume <= set.realMaxLot + 1e-9)) throw new ExnessError('real_lot', `The lot ${set.volume} is above the real cap ${set.realMaxLot}`);
    }
    if (mode !== 'paper') {
      this.broker.want = mode;
      this.broker.maxLot = set.realMaxLot;
      this.broker.info = null;
    }
    if (this.s.positions.some((p) => p.mode !== mode)) throw new ExnessError('position_open', 'A trade of the other mode is still open');
    if (mode !== 'paper') {
      this.account = { ...(await this.broker.check(true)) };
      this.s.cent = Boolean(this.account.cent); // throws unless the account is the kind the mode asks for
      // Exness lists some instruments it will not trade on this account (stock indices on a Cent account).
      if (this.account.tradeMode === 'trading_disabled') throw new ExnessError('instrument_off', `Exness does not allow trading ${this.account.instrument} on this account`);
      try {
        const st = await this.broker.state();
        Object.assign(this.account, { balance: st.balance, equity: st.equity });
      } catch { /* shown later */ }
    }
    this.resuming = false;
    this.error = null;
    this.s.mode = mode;
    this.s.running = true;
    this.note('start', mode);
    this.save();
    return this.view();
  }

  async stopTrading({ close = false } = {}) {
    this.resuming = false;
    this.s.running = false;
    this.note('stop', close ? 'close' : 'user');
    if (close) {
      for (const p of [...this.s.positions]) {
        if (p.mode === 'paper') {
          if (this.q) for (const leg of p.legs.filter((l) => l.open)) this.finishLeg(p, leg, p.dir > 0 ? this.q.bid : this.q.ask, 'manual', this.clock());
        } else {
          p.closeReason = 'manual';
          for (const leg of p.legs) if (leg.open && leg.id) await this.broker.close(leg.id);
        }
      }
    }
    this.save();
    return this.view();
  }

  // Settings from the page. They apply from the next signal on.
  setSettings(input) {
    const next = {};
    const num = (key, lo, hi) => {
      if (input?.[key] === undefined) return;
      const v = Number(input[key]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_auto', `${key} must be between ${lo} and ${hi}`);
      next[key] = Math.round(v * 100) / 100;
    };
    num('volume', 0.0001, 1);
    if (next.volume !== undefined) next.volume = Math.round(Number(input.volume) * 10000) / 10000;
    // Price distances scale with the pair: BTC moves ~50x more dollars than gold, NAS100 ~10x.
    const k = { BTCUSD: 50, NAS100: 10 }[this.symbol] ?? 1;
    num('sl', 0.5, 200 * k);
    num('tp1', 0.3, 200 * k);
    num('tp2', 0.3, 400 * k);
    num('beLock', 0, 50 * k);
    num('beR', 0.1, 10);
    num('beUsd', 0.5, 200 * k);
    if (input?.beMode !== undefined) {
      if (!['tp1', 'r', 'usd'].includes(input.beMode)) throw new ExnessError('bad_auto', 'beMode must be tp1, r or usd');
      next.beMode = input.beMode;
    }
    num('maxDayLoss', 5, 100000);
    const raising = this.s.mode === 'real' && (this.s.running || this.resuming);
    for (const key of ['realMaxLot', 'realMaxDayLoss']) {
      if (input?.[key] === undefined) continue;
      const v = Number(input[key]);
      const [lo, hi] = key === 'realMaxLot' ? [0.0001, 1] : [5, 100000];
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_auto', `${key} must be between ${lo} and ${hi}`);
      if (raising && v > this.s.settings[key]) throw new ExnessError('real_raise', 'Stop real trading before raising its limits');
      next[key] = (key === 'realMaxLot' ? Math.round(v * 10000) / 10000 : Math.round(v * 100) / 100);
    }
    if (input?.legs !== undefined) {
      if (input.legs !== 1 && input.legs !== 2) throw new ExnessError('bad_auto', 'legs must be 1 or 2');
      next.legs = input.legs;
    }
    if (input?.exits !== undefined) {
      if (!['signal', 'own'].includes(input.exits)) throw new ExnessError('bad_auto', 'exits must be signal or own');
      next.exits = input.exits;
    }
    if (input?.tfs !== undefined) {
      if (!Array.isArray(input.tfs) || input.tfs.some((x) => !SIG_TFS.includes(x))) throw new ExnessError('bad_auto', `tfs must be some of ${SIG_TFS.join(', ')}`);
      next.tfs = SIG_TFS.filter((x) => input.tfs.includes(x));
      if (this.symbol !== 'XAUUSD' && next.tfs.includes('tds')) throw new ExnessError('bad_auto', 'Top-down is for XAUUSD only');
    }
    if (input?.schedule !== undefined) {
      const sc = input.schedule;
      if (this.symbol !== 'XAUUSD') throw new ExnessError('bad_auto', 'The schedule is for XAUUSD only');
      if (!sc || !['all', 'kz'].includes(sc.mode)) throw new ExnessError('bad_auto', 'schedule.mode must be all or kz');
      const days = [0, 1, 2, 3, 4, 5, 6].filter((d) => Array.isArray(sc.days) && sc.days.includes(d));
      if (!days.length) throw new ExnessError('bad_auto', 'Pick at least one day');
      let zones;
      try { zones = cleanKz({ mode: 'only', zones: sc.zones ?? this.s.settings.schedule?.zones }).zones; } catch (err) { throw new ExnessError('bad_auto', err.message); }
      next.schedule = { mode: sc.mode, zones, days };
    }
    if (typeof input?.be === 'boolean') next.be = input.be;
    const o = { ...this.s.settings, ...next };
    if (o.exits === 'own' && o.legs === 2 && o.tp2 < o.tp1) throw new ExnessError('tp_order', 'TP2 must be at least as far as TP1');
    const beAt = o.beMode === 'usd' ? o.beUsd : o.beMode === 'tp1' && o.exits === 'own' ? o.tp1 : Infinity;
    if (o.be && o.beLock >= beAt) throw new ExnessError('be_order', 'The locked profit must be smaller than the profit that triggers it');
    Object.assign(this.s.settings, next);
    this.broker.maxLot = this.s.settings.realMaxLot;
    this.note('settings', '', next);
    this.save();
    return this.view();
  }

  // The signals auto trade took, by signal id: their dollars and whether a position is still open.
  bySignal() {
    const out = {};
    for (const t of this.s.trades.slice(-400)) {
      const a = (out[t.signalId] ??= { usd: 0, mode: t.mode, open: false });
      a.usd += t.usd;
    }
    for (const p of this.s.positions) (out[p.signalId] ??= { usd: 0, mode: p.mode, open: true }).open = true;
    return out;
  }

  // What the page shows. Never a key.
  view() {
    const of = (mode) => {
      const list = this.s.trades.filter((t) => t.mode === mode);
      return { n: new Set(list.map((t) => t.signalId)).size, usd: list.reduce((a, t) => a + t.usd, 0) };
    };
    const today = this.today();
    return {
      symbol: this.symbol,
      paperOnly: this.paperOnly,
      cent: this.s.cent,
      running: this.s.running,
      mode: this.s.mode,
      state: this.resuming ? 'resuming' : this.s.running ? 'running' : 'stopped',
      error: this.error,
      settings: { ...this.s.settings },
      positions: this.s.positions,
      today: { n: new Set(today.map((t) => t.signalId)).size, usd: today.reduce((a, t) => a + t.usd, 0) },
      totals: { paper: of('paper'), demo: of('demo'), real: of('real') },
      trades: this.s.trades.slice(-80).reverse(),
      log: this.s.log.slice(-30).reverse(),
      account: this.account,
    };
  }
}
