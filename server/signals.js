// Runs the engine over live candles, detects new signals and status changes,
// and builds the dashboard state for each timeframe.

import { kzAllows } from './killzone.js';
import { condAt, condSeries } from './labwhy.js';
import { EventEmitter } from 'node:events';
import { HTF, INTERVALS, INTERVAL_MS, evaluate, resultR, simulate, snapshot, stats } from '../shared/engine.js';
import { SD, simulateSD } from '../shared/supplydemand.js';

const CACHE_MS = 1500;
const LIVE = new Set(['open', 'tp1']);

const statusOf = (t) => (t.done ? t.res : t.tp1Hit ? 'tp1' : 'open');

function plain(t) {
  return {
    id: t.id, interval: t.interval, time: t.time, side: t.side, dir: t.dir,
    entry: t.entry, sl: t.sl, tp1: t.tp1, tp2: t.tp2, risk: t.risk,
    confidence: t.confidence, score: t.score, htfTrend: t.htfTrend,
    tp1Hit: t.tp1Hit, done: t.done, res: t.res, exit: t.exit ?? null, exitTime: t.exitTime ?? null,
    tp1R: t.tp1R, tp2R: t.tp2R,
    status: statusOf(t), r: t.done ? resultR(t) : null,
    ...(t.rule ? { rule: t.rule, pd: t.pd ?? null, until: t.until ?? null } : {}),
    ...(t.strategy ? { strategy: t.strategy, zone: t.zone, zoneTime: t.zoneTime, confirm: t.confirm ?? null } : {}),
  };
}

// A Supply/Demand zone as the page and Telegram see it (a limit order waiting, or its history).
export function plainZone(z) {
  return {
    id: z.id, interval: z.interval, time: z.time, side: z.side, dir: z.dir, strategy: 'sd',
    entry: z.entry, sl: z.sl, tp1: z.tp1, tp2: z.tp2, risk: z.risk, top: z.top, bot: z.bot,
    base: z.base, impulseAtr: +z.impulseAtr.toFixed(2), state: z.state, expiresAt: z.expiresAt,
    ready: z.ready ?? null, busy: z.busy ?? null, watching: z.watching ?? false,
  };
}
const EMPTY_SIM = (interval) => ({ interval, strategy: 'sd', trades: [], zones: [], pending: [], open: null, off: true });

// Is `t` inside the quiet hours (Cambodia time)? from 6 to 10 = 06:00 up to 09:59.
export function inQuiet(t, { from, to }) {
  const h = new Date(t + 7 * 3600000).getUTCHours();
  return from <= to ? h >= from && h < to : h >= from || h < to;
}

// A Signal Lab time rule: weekdays (0 = Monday) and sessions (00-06, 06-14, 14-19, 19-24), Cambodia time.
const SESSION_FROM = [0, 6, 14, 19, 24];
// Does a Signal Lab rule block a new signal at entry time `t`? Time rules need only the time;
// rules by direction or market condition also need the trade ({ dir }) and `cond()`, the
// market conditions at entry (null when unknown: such a rule then blocks nothing).
export function blockedAt(rule, t, trade = null, cond = null) {
  const d = new Date(t + 7 * 3600000);
  const wd = (d.getUTCDay() + 6) % 7;
  const h = d.getUTCHours();
  const sess = SESSION_FROM.findIndex((x, i) => h >= x && h < SESSION_FROM[i + 1]);
  if (rule.days?.length && !rule.days.includes(wd)) return false;
  if (rule.sessions?.length && !rule.sessions.includes(sess)) return false;
  if (rule.dir) {
    if (!trade || trade.dir !== rule.dir) return false;
  }
  if (rule.conds?.length) {
    const c = trade && cond ? cond() : null;
    if (!c || !rule.conds.every((k) => c[k])) return false;
  }
  return Boolean(rule.days?.length || rule.sessions?.length || rule.dir || rule.conds?.length);
}

export class SignalService extends EventEmitter {
  // `minRisk`: smallest stop per timeframe, in price ({ '5m': 8 } for gold).
  // `quiet`: { from, to, tfs } hours, Cambodia time (UTC+7), with no new signal on those timeframes (null = off).
  // `sd`: Supply/Demand instead of the indicator engine, by timeframe ({ '15m': { trend: true } });
  // the other timeframes then give no signals.
  constructor(market, { minRisk = {}, quiet = null, tp = {}, sd = null } = {}) {
    super();
    this.sd = sd;
    this.zoneSeen = new Map(); // Supply/Demand zone id -> alerted while waiting
    this.tp = tp; // targets per timeframe ({ '5m': { tp1R, tp2R } }); others use the engine's
    this.quiet = quiet;
    this.off = new Set(); // timeframes switched off in the admin (no new signals)
    this.blocks = []; // Signal Lab time rules: { tfs, days, sessions } with no new signals
    this.kz = null; // kill zones from the admin: in 'only' mode a signal must fall in an allowed zone
    this.market = market;
    this.minRisk = minRisk;
    this.cache = new Map();
    this.known = new Map(); // trade id -> last seen status
    this.primed = new Set(); // timeframes whose existing trades are already recorded
    // Another rule's trades for some timeframes (Strategy D on gold 5m and 15m, chosen in the admin):
    // { tfs: ['5m', '15m'], trades(tf) }. The engine still runs for the chart's reading of the market.
    this.alt = null;
  }

  // What the site shows for a timeframe: the engine's run, with the chosen rule's trades.
  view(interval) {
    const sim = this.sim(interval);
    if (!this.alt || this.sd || !this.alt.tfs.includes(interval)) return sim;
    const candles = this.market.get(interval);
    const at = new Map(candles.map((c, k) => [c.t, k]));
    const trades = this.alt.trades(interval).map((t) => {
      const k = at.get(t.candle) ?? sim.lastClosed;
      // The engine's confidence on the signal candle, as the old signals show it.
      const ev = k >= 1 && candles[k] ? evaluate(sim.ind, candles, k, sim.htf[k]) : { score: 0 };
      const confidence = Math.min(93, 45 + Math.abs(ev.score) * 8 + Math.round(Math.abs((sim.ind.rsi[k] ?? 50) - 50) / 3));
      return { ...t, k, score: ev.score, htfTrend: sim.htf[k] ?? 'flat', confidence };
    });
    return { ...sim, trades };
  }

  // The candles came from somewhere else now: forget everything derived from them.
  reset() {
    this.cache.clear();
    this.known.clear();
    this.primed.clear();
    this.zoneSeen.clear();
  }

  sim(interval, fresh = false) {
    const hit = this.cache.get(interval);
    if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.sim;
    if (this.sd) {
      const opt = this.sd[interval];
      const sim = opt && !this.off?.has(interval)
        ? simulateSD({ interval, candles: this.market.get(interval), closedCount: this.market.closedCount(interval), trend: Boolean(opt.trend), confirm: opt.confirm ?? null })
        : EMPTY_SIM(interval);
      this.cache.set(interval, { sim, at: Date.now() });
      return sim;
    }
    const sim = simulate({
      interval,
      candles: this.market.get(interval),
      htfCandles: this.market.get(HTF[interval]),
      closedCount: this.market.closedCount(interval),
      minRisk: this.minRisk[interval] ?? 0,
      skip: this.skipFor(interval),
      tp: this.tp?.[interval] ?? null,
    });
    this.cache.set(interval, { sim, at: Date.now() });
    return sim;
  }

  // When a new signal of this timeframe is not allowed: switched off, quiet hours, or a Signal Lab rule.
  skipFor(interval) {
    if (this.off?.has(interval)) return () => true;
    const quiet = this.quiet && (!this.quiet.tfs || this.quiet.tfs.includes(interval)) ? this.quiet : null;
    const blocks = (this.blocks ?? []).filter((b) => !b.tfs?.length || b.tfs.includes(interval));
    const kz = this.kz?.mode === 'only' ? this.kz : null;
    if (!quiet && !blocks.length && !kz) return null;
    // Market conditions for rules that need them, from this market's candles (built once per run).
    let S;
    const condFor = (t, trade) => () => {
      if (S === undefined) {
        try {
          const bars = Object.fromEntries(['5m', '15m', '1h', '4h'].map((tf) => [tf, this.market.get(tf)]));
          S = bars['5m'].length ? condSeries({ bars }) : null;
        } catch {
          S = null;
        }
      }
      return S ? condAt(S, t, trade) : null;
    };
    return (t, trade) => (quiet && inQuiet(t, quiet)) || blocks.some((b) => blockedAt(b, t, trade, condFor(t, trade))) || (kz && !kzAllows(kz, interval, t));
  }

  // Compare the engine's trades with what we have already seen and emit events.
  check(interval) {
    this.sim(interval, true);
    const sim = this.view(interval);
    const recent = Date.now() - 2 * INTERVAL_MS[interval];
    const events = [];
    for (const t of sim.trades) {
      const status = statusOf(t);
      const prev = this.known.get(t.id);
      if (prev === undefined) {
        // Only a trade that opened on the candle that just closed is news. Older
        // ones are history recomputed from a sliding window of candles.
        if (this.primed.has(interval) && t.time >= recent) {
          events.push({ type: 'new', trade: plain(t) });
          // It already moved on within its first candle (a fast market): say so now, or nobody ever hears.
          if (status !== 'open') events.push({ type: status, trade: plain(t) });
        }
      } else if (prev !== status && LIVE.has(prev)) {
        events.push({ type: status, trade: plain(t) });
      }
      this.known.set(t.id, status);
    }
    if (sim.strategy === 'sd' && !sim.confirm) events.push(...this.zoneEvents(sim, this.primed.has(interval)));
    this.primed.add(interval);
    for (const e of events) {
      e.at = Date.now();
      this.emit('event', e);
    }
    return events;
  }

  // Supply/Demand: a limit order to place ('pending'), and the end of one that never filled
  // ('expired': not touched in time; 'cancel': touched against the trend or while a trade was open).
  zoneEvents(sim, primed) {
    const out = [];
    for (const z of sim.pending) {
      if (!z.ready || this.zoneSeen.has(z.id)) continue;
      this.zoneSeen.set(z.id, true);
      if (primed) out.push({ type: 'pending', trade: plainZone(z) });
    }
    if (!this.zoneSeen.size) return out;
    const byId = new Map(sim.zones.map((z) => [z.id, z]));
    const mine = `${sim.interval}:`;
    for (const id of [...this.zoneSeen.keys()]) {
      if (!id.startsWith(mine)) continue; // another timeframe's zone: its own check handles it
      const z = byId.get(id);
      if (!z) {
        this.zoneSeen.delete(id); // slid out of the candle window
        continue;
      }
      const end = z.state === 'expired' ? 'expired' : z.state === 'against' || z.state === 'busy' ? 'cancel' : z.state === 'traded' ? 'done' : null;
      if (!end) continue;
      this.zoneSeen.delete(id);
      if (primed && end !== 'done') out.push({ type: end, trade: plainZone(z) });
    }
    return out;
  }

  checkAll() {
    for (const interval of INTERVALS) this.check(interval);
  }

  marketStats() {
    const m5 = this.market.get('5m');
    if (!m5.length) return null;
    const day = m5.slice(-288);
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    for (const c of day) {
      high = Math.max(high, c.h);
      low = Math.min(low, c.l);
      volume += c.v;
    }
    const price = m5[m5.length - 1].c;
    const open = day[0].o;
    return { price, high, low, volume, change: price - open, changePct: ((price - open) / open) * 100 };
  }

  // Every trade the engine sees now, all timeframes.
  allTrades() {
    return INTERVALS.flatMap((tf) => this.view(tf).trades);
  }

  // Every timeframe at once, for the Signals page.
  overview() {
    const running = [];
    const closed = [];
    const byInterval = {};
    const all = [];
    for (const tf of INTERVALS) {
      const sim = this.view(tf);
      byInterval[tf] = { ...stats(sim.trades), candles: this.market.get(tf).length, since: this.market.get(tf)[0]?.t ?? null };
      for (const t of sim.trades) {
        all.push(t);
        (t.done ? closed : running).push(plain(t));
      }
    }
    running.sort((a, b) => b.time - a.time);
    closed.sort((a, b) => (b.exitTime ?? b.time) - (a.exitTime ?? a.time));
    return { running, history: closed, stats: { all: stats(all), ...byInterval }, market: this.marketStats(), connected: this.market.connected };
  }

  state(interval) {
    if (this.sd) return this.sdState(interval);
    const sim = this.view(interval);
    const candles = this.market.get(interval);
    const snap = snapshot(sim, candles);
    const history = [];
    const mtf = [];
    for (const tf of INTERVALS) {
      const s = tf === interval ? sim : this.view(tf);
      const view = tf === interval ? snap : snapshot(s, this.market.get(tf));
      mtf.push({ interval: tf, trend: view.trend.trend, strength: view.trend.strength, side: view.side });
      for (const t of s.trades) history.push(plain(t));
    }
    history.sort((a, b) => b.time - a.time);
    return {
      interval,
      htf: snap.htf,
      side: snap.side,
      setupSide: snap.setupSide,
      active: snap.active ? plain(snap.active) : null,
      confidence: snap.confidence,
      score: snap.score,
      agree: snap.agree,
      reasons: snap.reasons,
      evaluatedAt: snap.evaluatedAt,
      support: snap.support,
      resistance: snap.resistance,
      rsi: snap.rsi,
      atr: snap.atr,
      mtf,
      trades: sim.trades.map(plain), // this timeframe, for chart markers
      history: history.slice(0, 10),
      stats: { ...stats(sim.trades), candles: candles.length, since: candles[0]?.t ?? null },
      market: this.marketStats(),
      connected: this.market.connected,
    };
  }

  // The chart page for a Supply/Demand product.
  sdState(interval) {
    const sim = this.sim(interval);
    const candles = this.market.get(interval);
    const history = [];
    for (const tf of INTERVALS) for (const t of this.sim(tf).trades) history.push(plain(t));
    history.sort((a, b) => b.time - a.time);
    const active = sim.open ? plain(sim.open) : null;
    const pending = sim.pending.map(plainZone);
    const first = pending.find((z) => z.ready) ?? null;
    // Zones worth drawing: alive ones, and the ones used in the last 100 candles.
    const from = candles.length ? candles[Math.max(0, candles.length - SD.life)].t : 0;
    const zones = sim.zones.filter((z) => z.state === 'fresh' || z.state === 'armed' || (z.touchK != null && candles[z.touchK]?.t >= from)).map((z) => ({ ...plainZone(z), end: z.touchK != null ? candles[z.touchK].t : null }));
    const side = active ? active.side : first ? first.side : 'WAIT';
    return {
      interval,
      strategy: 'sd',
      sdTfs: Object.keys(this.sd),
      off: Boolean(sim.off),
      trend: Boolean(this.sd[interval]?.trend),
      confirm: this.sd[interval]?.confirm ?? null, // 'strong': no limit order, enter on a strong candle
      trendNow: sim.trendNow ?? 0,
      htf: null,
      side,
      setupSide: side,
      active,
      pending,
      zones,
      confidence: 0,
      score: 0,
      agree: 0,
      reasons: [],
      mtf: [],
      evaluatedAt: candles.length ? candles[candles.length - 1].t : null,
      atr: sim.atr ?? null,
      trades: sim.trades.map(plain),
      history: history.slice(0, 10),
      stats: { ...stats(sim.trades), candles: candles.length, since: candles[0]?.t ?? null },
      market: this.marketStats(),
      connected: this.market.connected,
    };
  }
}
