// The scalping bot: runs the trader's 1-minute order-block rule (shared/ob1m.js)
// by itself. The rule arms a trigger when candle 2 closes; the bot enters the
// moment the live price crosses it during candle 3.
//
// Two modes:
//   paper  nothing is sent anywhere; fills are simulated on the live bid/ask.
//   demo   orders, but only on an Exness account the API reports as a demo
//          (`is_demo: true`).
//   real   orders with real money, only on an account the API reports as NOT a
//          demo, only after the trader typed REAL to start it, never above the
//          real lot cap and never past the real daily loss cap (added 27 Nov 2026
//          at the trader's request). DCA Trend is not allowed on real.
// The account kind is checked before the start and again before every order.
//
// Safety: one position at a time, a fixed small volume, the stop and target go
// out with the order (so they exist at the broker even if this computer
// sleeps), no entry on a wide spread or a stale price, and a limit on trades
// and on losses per day. Any unexpected answer from the broker stops the bot.
// After a restart, demo orders continue only once the account has been checked
// again and is still a demo.
//
// Three strategies, one running at a time: the 1m order-block rule (shared/ob1m.js,
// for ranging markets); DCA Trend (shared/dca.js, for trending ones): a basket
// of orders added as price moves against it, closed together at a take profit on
// the average price or at a total stop that every order carries at the broker;
// and Trend 1m (shared/trend1m.js): with the trend, enter when a 1m candle closes
// past the latest swing, one to three positions with the trader's own TP and SL.

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { ExnessError } from './exness.js';
import { OB1, breakEvenFor, exitsFor, obNow, runOb, targetsFor } from '../shared/ob1m.js';
import { openMinutes } from '../shared/smc.js';
import { DCA, DCA_MAX_LOSS_SHARE, DCA_TFS, basketAvg, dcaNow, ladder, runDca, tpPrice } from '../shared/dca.js';
import { T1M, T1M_SIDES, T1M_SWINGS, T1M_TRENDS, runT1m, t1mNow, targetsT1m } from '../shared/trend1m.js';
import { TDS, TDS_MIN_SL, TDS_SESSIONS, TDS_SWEEPS, TDS_TPS, TDS_WAITS, runTds, targetsTds, tdsNow } from '../shared/topdown.js';
import { B5M, B5M_NS, B5M_SESSIONS, B5M_SL, B5M_TRAIL, B5M_TRENDS, b5mNow, minutesToBreak, runB5m, trailB5m } from '../shared/breakout5m.js';

const MIN = 60000;
const HOUR = 60 * MIN;
const WINDOW = 30000; // minutes of history the rule reads (about a month)
const KEYS = ['t', 'o', 'h', 'l', 'c', 'v', 'b'];
const OUNCES_PER_LOT = 100; // gold: 0.01 lot is 1 ounce, so $1 of price is $1
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The rule fires about 60 times a day and wins about 28% of the time at 3R, so
// a day can swing 15R either way: in the backtest one day in nine lost more.
// Real money (27 Nov 2026): the caps the trader can only lower while it runs.
export const REAL_DEFAULTS = { maxLot: 0.05, maxDayLoss: 50 };

export const BOT_DEFAULTS = {
  volume: '0.01', // lots
  maxTradesPerDay: 100,
  maxDailyLossR: 15, // stop for the day after losing this many R
  maxSpread: 0.35, // dollars; no entry when the spread is wider
  maxQuoteAge: 5000, // ms; no entry on a price older than this
  maxSignalAge: 20000, // ms after the candle close; later than this the entry is skipped
  // The trader's exits, in dollars of price ("1 number" = $1). Set on the bot page.
  tpUsd: 2, // target distance; 0 = 3 times the risk
  slUsd: 0, // stop distance; 0 = behind the order block
  beTrigger: 1, // once this far in profit...
  beLock: 0.5, // ...move the stop to the entry plus this much. Trigger 0 = never
  beTriggerR: 0, // the trigger in R instead (1 = profit equal to the risk); when set it replaces beTrigger
  legs: 1, // 3 = three positions per entry, closed a third, two thirds and all of the way to the target ($1/$2/$3 with tpUsd 3; 1R/2R/3R with tpUsd 0)
  trend15: true, // sells only while the 15m trend is bearish, buys only while bullish
  trend1h: false, // the 1H trend must agree as well
  trendX: false, // a third trend must agree as well...
  trendXTf: 30, // ...read on this timeframe, in minutes: 5, 30 or 240
  minSl: 0, // skip order blocks smaller than this many dollars; 0 = any size
  maxSl: 0, // skip order blocks taller than this many dollars; 0 = any size
  noSweep: false, // skip an order block that made a new 20-candle high (sell) or low (buy)
  sr: false, // only order blocks at support / resistance: an older 1m swing low (buy) / high (sell) within $1
  srHours: 4, // ...made within this many hours: 2, 4 or 8
  skipFrom: 0, // no entries from this hour (Cambodia time) ...
  skipTo: 0, // ... up to this hour; equal = trade all day
  newsPause: false, // no entries from 30 minutes before to 30 minutes after a high-impact US release
  stoch: false, // the 1m Stochastic must be turning out of its zone
};

// What may be typed on the bot page, in dollars.
export const EXIT_LIMITS = { tpUsd: [0, 100], slUsd: [0, 100], beTrigger: [0, 100], beLock: [0, 100] };
const ENTRY_LIMITS = { minSl: [0, 50], maxSl: [0, 50], beTriggerR: [0, 10], skipFrom: [0, 24], skipTo: [0, 24] }; // optional in the form: older pages do not send them
const SWITCHES = ['trend15', 'trend1h', 'trendX', 'stoch', 'noSweep', 'newsPause', 'sr'];
export const TREND_X_TFS = [5, 30, 240]; // minutes the third trend can be read on
export const SR_HOURS = [2, 4, 8]; // how far back support / resistance is looked for

// Day boundaries follow Cambodia time (UTC+7).
export const dayKey = (t) => new Date(t + 7 * HOUR).toISOString().slice(0, 10);

export function tradeStats(trades) {
  let net = 0;
  let usd = 0;
  let wins = 0;
  for (const t of trades) {
    net += t.r;
    usd += t.usd;
    if (t.r > 0) wins++;
  }
  return { n: trades.length, wins, win: trades.length ? wins / trades.length : 0, net, usd };
}

// Orders wait for the one before, across every broker: the AI Bot and auto trade
// may share one account, and each finds its new position as the newest one.
let orderChain = Promise.resolve();

// Orders on an Exness demo account. `getClient` returns the live feed's API client.
export class DemoBroker {
  // afterFill: the chart's prices come from elsewhere (NAS100 from Hyperliquid, traded
  // as USTEC): the order goes in without a stop, and the stop and target are then
  // placed at the same distances from the real fill. If they cannot be placed, the
  // position is closed at once.
  constructor(getClient, { clock = Date.now, wait = sleep, afterFill = false } = {}) {
    this.getClient = getClient;
    this.afterFill = afterFill;
    this.clock = clock;
    this.wait = wait;
    this.info = null;
    this.checkedAt = 0;
    this.want = 'demo'; // 'demo' or 'real': the kind of account orders may go to
    this.maxLot = 0.05; // real only: no order above this volume
  }

  client() {
    const c = this.getClient();
    if (!c?.accessPoint) throw new ExnessError('no_client', 'Exness is not connected');
    // A cent account trades its own instrument (XAUUSDc): a view of the shared
    // client with that name, so the price feed using the same client is untouched.
    const inst = this.info?.instrument;
    if (inst && inst !== c.instrument) return Object.create(c, { instrument: { value: inst } });
    return c;
  }

  // Cent account: money from the broker is in US cents and 1 website lot
  // (a standard lot) is 100 cent lots. Standard account: 1 and 1.
  get centScale() {
    return this.info?.cent ? 100 : 1;
  }

  // The account must be a demo, with trading switched on. Checked before the
  // bot starts and again before every order.
  async check(force = false) {
    if (!force && this.info && this.clock() - this.checkedAt < 10 * MIN) return this.info;
    this.info = null;
    const c = this.client();
    const a = await c.accountInfo();
    const real = a?.is_demo !== true;
    if (this.want === 'real' && !real) throw new ExnessError('not_real', 'This is a demo account. Real mode needs a real account.');
    if (this.want !== 'real' && real) throw new ExnessError('not_demo', 'This account is not a demo account. Demo mode only trades demo accounts.');
    const mode = a.settings?.trade_mode;
    if (mode && mode !== 'enabled') throw new ExnessError('trade_disabled', `Trading is ${mode} on this account`);
    const currency = String(a.settings?.currency ?? '');
    const cent = /^US[C¢]$/i.test(currency) || /cent/i.test(String(a.account_type ?? ''));
    let instrument = c.instrument;
    let cond = null;
    if (cent && !/c$/.test(instrument)) {
      try {
        cond = await c.conditions(`${instrument}c`);
        instrument = `${instrument}c`;
      } catch {
        cond = null; // no XAUUSDc on this account: use the plain name
      }
    }
    cond ??= await c.conditions(instrument);
    const digits = Number.isInteger(cond?.point_digits) ? cond.point_digits : 3;
    this.info = { isDemo: !real, type: a.account_type ?? '', currency, cent, digits, volumeMin: Number(cond?.volume_min) || 0.01, instrument, tradeMode: String(cond?.trade_mode ?? '') };
    this.checkedAt = this.clock();
    return this.info;
  }

  // Market order with stop and target. Resolves once the broker has confirmed it.
  // Orders are sent one at a time: the new position is found as the newest one.
  open(order) {
    const run = orderChain.then(() => this.openNow(order));
    orderChain = run.catch(() => {});
    return run;
  }

  async openNow({ dir, stop, tp, volume, key, ref }) {
    if (this.want === 'real' && !(Number(volume) <= this.maxLot + 1e-9)) throw new ExnessError('real_lot', `Real orders are capped at ${this.maxLot} lot`);
    const info = await this.check();
    const c = this.client();
    const sentAt = this.clock();
    // Website lots are standard lots; a cent account gets 100 x as many cent lots.
    const lots = Math.round(Number(volume) * this.centScale * 100) / 100;
    if (!(lots >= info.volumeMin - 1e-9)) throw new ExnessError('volume_min', `${volume} lot is below this account's smallest order (${info.volumeMin / this.centScale} lot)`);
    const late = this.afterFill && Number.isFinite(ref);
    const ack = await c.openPosition({ side: dir > 0 ? 'buy' : 'sell', volume: String(lots), stopLoss: late ? null : stop.toFixed(info.digits), takeProfit: late || tp == null ? null : tp.toFixed(info.digits), comment: 'GoldSignal bot' }, key);
    if (!ack?.operation_id) throw new ExnessError('no_ack', 'The broker did not acknowledge the order');
    let op = { status: 'pending' };
    for (let n = 0; n < 24 && op.status === 'pending'; n++) {
      await this.wait(500);
      op = await c.operation(ack.operation_id);
    }
    if (op.status !== 'confirmed') throw new ExnessError(op.status === 'pending' ? 'order_timeout' : 'order_rejected', `Order ${op.status}${op.error_code ? `: ${op.error_code}` : ''}`);
    const snap = await c.snapshot();
    const side = dir > 0 ? 'buy' : 'sell';
    const mine = (snap.positions ?? []).filter((p) => p.instrument === c.instrument && p.direction === side && p.state !== 'closed' && Date.parse(p.create_time) >= sentAt - 5000)
      .sort((a, b) => Date.parse(b.create_time) - Date.parse(a.create_time))[0];
    // Not in the list: the stop or target was already hit.
    if (!mine) {
      if (late) throw new ExnessError('no_position', 'The order was confirmed but its position was not found');
      return { positionId: null, sentAt };
    }
    const out = { positionId: String(mine.position_id), entry: Number(mine.open_price), time: Date.parse(mine.create_time), sentAt };
    if (!late) return out;
    // Same distances as the signal, from the real fill.
    const shift = out.entry - ref;
    try {
      const sk = `${key}-sl`.slice(0, 128);
      const a2 = await c.placeSltp(out.positionId, { stopLoss: (stop + shift).toFixed(info.digits), takeProfit: tp == null ? null : (tp + shift).toFixed(info.digits) }, sk);
      if (!a2?.operation_id) throw new ExnessError('no_ack', 'The broker did not acknowledge the stop');
      let o2 = { status: 'pending' };
      for (let n = 0; n < 12 && o2.status === 'pending'; n++) {
        await this.wait(500);
        o2 = await c.operation(a2.operation_id);
      }
      if (o2.status !== 'confirmed') throw new ExnessError('stop_rejected', `Stop ${o2.status}${o2.error_code ? `: ${o2.error_code}` : ''}`);
    } catch (err) {
      await c.closePosition(out.positionId, `gs-nostop-${out.positionId}`).catch(() => {});
      throw new ExnessError('stop_failed', `No stop could be placed, so the position was closed: ${err.message}`);
    }
    return { ...out, shift };
  }

  // Positions open on the bot's instrument, and the account's balance.
  async state() {
    const c = this.client();
    const snap = await c.snapshot();
    return {
      positions: (snap.positions ?? []).filter((p) => p.instrument === c.instrument && p.state !== 'closed').map((p) => String(p.position_id)),
      balance: Number(snap.account_state?.balance) / this.centScale, equity: Number(snap.account_state?.equity) / this.centScale,
    };
  }

  // How a position ended: exit price and profit in the account's currency.
  async closed(positionId, from) {
    const deals = await this.client().closeDeals(from - MIN);
    const d = positionId ? deals.find((x) => String(x.position_id) === String(positionId)) : deals[deals.length - 1];
    if (!d) return null;
    return { positionId: String(d.position_id), exit: Number(d.price), profit: (Number(d.profit?.amount) + (Number(d.commission) || 0)) / this.centScale, time: Date.parse(d.create_time) };
  }

  close(positionId) {
    return this.client().closePosition(positionId, `gs-close-${positionId}-${this.clock()}`);
  }

  // Move a position's stop at the broker (the target stays where it is).
  async moveStop(positionId, stop, tp) {
    const info = await this.check();
    const c = this.client();
    const snap = await c.snapshot();
    const order = (snap.orders ?? []).find((o) => String(o.position_id) === String(positionId) && o.order_type === 'sltp' && !['cancelled', 'rejected', 'filled'].includes(o.state));
    const key = `gs-be-${positionId}-${this.clock()}`;
    // Send the target again with the stop: some accounts refuse a change that names only one of them.
    const keepTp = order?.take_profit_price && Number(order.take_profit_price) > 0 ? order.take_profit_price : tp == null ? null : tp.toFixed(info.digits);
    const ack = order
      ? await c.modifyOrder(order.order_id, { stopLoss: stop.toFixed(info.digits), takeProfit: keepTp }, key)
      : await c.placeSltp(positionId, { stopLoss: stop.toFixed(info.digits), takeProfit: tp.toFixed(info.digits) }, key);
    if (!ack?.operation_id) throw new ExnessError('no_ack', 'The broker did not acknowledge the stop change');
    let op = { status: 'pending' };
    for (let n = 0; n < 12 && op.status === 'pending'; n++) {
      await this.wait(500);
      op = await c.operation(ack.operation_id);
    }
    if (op.status !== 'confirmed') {
      // Keep everything the broker said, so the reason can be found later.
      console.warn('[bot] stop change refused', JSON.stringify({ positionId, stop: stop.toFixed(info.digits), tp: keepTp, order: order?.order_id ?? null, op }));
      throw new ExnessError('stop_rejected', `Stop change ${op.status}${op.error_code ? `: ${op.error_code}` : ''}${op.error_message || op.message ? ` (${op.error_message || op.message})` : ''}`);
    }
  }
}

export class Bot extends EventEmitter {
  constructor({ market, setups, dir = config.dataDir, broker = null, clock = Date.now, rule = obNow, history = null, news = null }) {
    super();
    this.market = market;
    this.news = news; // the economic calendar, for staying out around big releases
    this.setups = setups;
    this.file = path.join(dir, 'bot.json');
    // Orders go through the bot's own trading key when one is saved (set by the
    // server once it has connected), else through the price feed's key.
    this.trade = { wanted: false, client: null };
    this.broker = broker ?? new DemoBroker(() => (this.trade.wanted ? this.trade.client : market.source === 'exness' ? market.feed?.client : null));
    this.clock = clock;
    this.rule = rule;
    this.history = history ?? (() => this.closedMinutes());
    this.s = { mode: 'paper', running: false, strategy: OB1.name, active: 'ob1', settings: { ...BOT_DEFAULTS }, dca: { ...DCA }, t1m: { ...T1M }, b5m: { ...B5M }, tds: { ...TDS }, real: { ...REAL_DEFAULTS }, position: null, trades: [], log: [] };
    this.dcaNow = null; // what the DCA summary said on the last closed candle
    this.t1mNow = null; // what Trend 1m saw on the last closed candle
    this.b5mNow = null; // what 5m Breakout saw on the last closed 5m candle
    this.tdsNow = null; // what Top-down Sweep saw on the last closed 5m candle
    this.trigger = null; // armed by the rule: enter when the live price crosses its level
    this.q = null; // latest bid/ask
    this.now = null; // what the rule saw on the last closed candle
    this.error = null;
    this.account = null; // demo account facts, once checked
    this.reference = null; // the rule's backtest, for the page
    this.busy = false;
    this.caughtUp = false;
    this.resuming = false; // demo orders waiting for the account check after a restart
    this.resumeBusy = false;
  }

  start() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      // The limits belong to the rule: a file saved under another rule gets this rule's limits.
      const settings = saved.strategy === OB1.name ? { ...BOT_DEFAULTS, ...saved.settings } : { ...BOT_DEFAULTS };
      this.s = { ...this.s, ...saved, strategy: OB1.name, settings };
      this.s.active = ['dca', 't1m', 'b5m', 'tds'].includes(saved.active) ? saved.active : 'ob1';
      this.s.dca = { ...DCA, ...(saved.dca ?? {}) };
      this.s.t1m = { ...T1M, ...(saved.t1m ?? {}) };
      this.s.b5m = { ...B5M, ...(saved.b5m ?? {}) };
      this.s.tds = { ...TDS, ...(saved.tds ?? {}) };
      this.s.real = { ...REAL_DEFAULTS, ...(saved.real ?? {}) };
      if (saved.strategy !== OB1.name) this.note('rule', OB1.name);
    } catch { /* first run */ }
    // Demo orders were running when the server stopped: hold them until the
    // account has been checked again (see resume), then carry on.
    // Flags of work that was in flight when the server stopped mean nothing now.
    if (this.s.position) {
      const pos = this.s.position;
      delete pos.beBusy;
      delete pos.beTries;
      delete pos.closing;
      delete pos.adding;
      pos.legs ??= [{ k: 0, id: pos.id, tp: pos.tp, open: true }]; // saved before entries could have several positions
    }
    this.broker.want = this.s.mode === 'real' ? 'real' : 'demo';
    this.broker.maxLot = this.s.real.maxLot;
    if (this.s.mode !== 'paper' && this.s.running) {
      this.s.running = false;
      this.resuming = true;
      setTimeout(() => this.resume(), 10000);
    }
    this.market.on('quote', (q) => this.onQuote(q));
    const tick = () => {
      // Just after each minute closes.
      const wait = MIN - (Date.now() % MIN) + 1500;
      this.timer = setTimeout(() => {
        this.onMinute().catch((err) => console.warn('[bot]', err.message)).finally(tick);
      }, wait);
    };
    tick();
    setInterval(() => this.poll().catch((err) => console.warn('[bot]', err.message)), 4000);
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

  // Closed one-minute candles, newest last.
  closedMinutes() {
    if (this.market.source !== 'exness' || !this.setups.ex?.t.length) return [];
    const cols = this.setups.ex;
    const from = Math.max(0, cols.t.length - WINDOW - 10);
    const slice = {};
    for (const k of KEYS) slice[k] = cols[k].slice(from);
    const m = openMinutes(slice);
    const out = [];
    const now = this.clock();
    for (let i = 0; i < m.t.length; i++) if (m.t[i] + MIN <= now) out.push({ t: m.t[i], o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i], v: m.v[i] });
    return out;
  }

  // After a restart: go back to demo orders if, and only if, the broker still
  // reports a demo account. Not connected yet: try again in a minute.
  async resume() {
    if (!this.resuming || this.resumeBusy) return;
    this.resumeBusy = true;
    try {
      this.broker.want = this.s.mode === 'real' ? 'real' : 'demo';
      this.account = { ...(await this.broker.check(true)) };
      this.resuming = false;
      this.s.running = true;
      this.error = null;
      this.note('start', 'resume');
      this.save();
      this.emit('event', { type: 'resume' });
    } catch (err) {
      if (!['no_client', 'network', 'rate_limit'].includes(err.code)) {
        this.resuming = false;
        this.fail(err);
      }
    } finally {
      this.resumeBusy = false;
    }
  }

  // ---- once a minute: read the rule, maybe enter
  async onMinute() {
    if (this.market.source !== 'exness') return;
    if (this.resuming) await this.resume();
    await this.retryStop();
    await this.setups.syncExness?.();
    const c = this.history();
    if (c.length < OB1.warmup + 100) return;
    if (this.s.active === 'dca') return this.onMinuteDca(c);
    if (this.s.active === 't1m') return this.onMinuteT1m(c);
    if (this.s.active === 'b5m') return this.onMinuteB5m(c);
    if (this.s.active === 'tds') return this.onMinuteTds(c);
    const { signal = null, trigger = null, now } = this.rule(c, { ...OB1, ...this.exits() });
    this.now = now;
    // A trigger lives for one candle; a new reading replaces it.
    this.trigger = trigger && this.clock() < trigger.expires ? trigger : null;
    if (this.q) this.checkTrigger(this.q);
    if (!this.reference && c.length > 20000) this.reference = this.backtest(c);
    if (!this.caughtUp) {
      this.caughtUp = true;
      this.paperCatchUp(c);
    }
    if (!this.s.running || this.s.position || this.busy || !signal) return;
    if (this.clock() - (signal.time + MIN) > this.s.settings.maxSignalAge) return this.skip('late');
    const block = this.blocked();
    if (block) return this.skip(block);
    await this.enter(signal);
  }

  // The armed trigger: enter when the bid crosses its level before it expires.
  checkTrigger(q) {
    const tg = this.trigger;
    if (!tg) return;
    if (q.t >= tg.expires) {
      this.trigger = null;
      return;
    }
    if (!this.s.running || this.s.position || this.busy) return;
    if (!(tg.dir > 0 ? q.bid > tg.level : q.bid < tg.level)) return;
    this.trigger = null;
    const block = this.blocked();
    if (block) return this.skip(block);
    this.enter(tg).catch((err) => console.warn('[bot]', err.message));
  }

  // The exits the trader set, in the shape the rule's code reads.
  exits() {
    const s = this.s.settings;
    return { tpUsd: s.tpUsd, slUsd: s.slUsd, beTrigger: s.beTrigger, beLock: s.beLock, beTriggerR: s.beTriggerR, legs: s.legs === 3 ? 3 : 1, trend15: s.trend15, trend1h: s.trend1h, trendX: s.trendX === true, trendXTf: TREND_X_TFS.includes(s.trendXTf) ? s.trendXTf : 30, minSl: s.minSl, maxSl: s.maxSl ?? 0, stoch: s.stoch, noSweep: s.noSweep === true, sr: s.sr === true, srHours: SR_HOURS.includes(s.srHours) ? s.srHours : 4, skipFrom: s.skipFrom ?? 0, skipTo: s.skipTo ?? 0 };
  }

  backtest(c) {
    const trades = runOb(c, { ...OB1, ...this.exits() });
    const cut = c[c.length - 1].t - 10 * 86400000;
    const stat = (list) => {
      // Dollars for 0.01 lot: R times the trade's own risk.
      const s = tradeStats(list.map((t) => ({ r: t.r, usd: t.r * t.risk })));
      return { n: s.n, win: s.win, net: s.net, usd: s.usd };
    };
    return { days: Math.round((c[c.length - 1].t - c[0].t) / 86400000), all: stat(trades), last10: stat(trades.filter((t) => t.time >= cut)), cost: OB1.cost };
  }

  // Trades made under the rule now in use. Earlier rules stay in the file but out of the results.
  mine() {
    const rule = this.s.active === 'dca' ? 'DCA' : this.s.active === 't1m' ? T1M.name : this.s.active === 'b5m' ? B5M.name : this.s.active === 'tds' ? TDS.name : this.s.strategy;
    // Demo and real trades show only for the account connected now; paper trades always.
    const acct = this.acctId;
    return this.s.trades.filter((t) => (t.rule ?? 'S1') === rule && (!acct || t.mode === 'paper' || (t.account ?? this.s.legacyAccount) === acct));
  }

  today(mode = this.s.mode) {
    const key = dayKey(this.clock());
    return this.mine().filter((t) => t.mode === mode && dayKey(t.exitTime) === key);
  }

  // Why no trade may be opened right now, or null.
  blocked() {
    const set = this.s.settings;
    if (!this.market.connected) return 'offline';
    if (!this.q || this.clock() - this.q.t > set.maxQuoteAge) return 'no_quote';
    if (this.q.ask - this.q.bid > set.maxSpread) return 'spread';
    if (set.newsPause && this.news?.windowAt(this.clock())) return 'news';
    const day = tradeStats(this.today());
    // Real money: a hard cap on the day's loss, whatever the strategy's own limit.
    if (this.s.mode === 'real' && day.usd <= -this.s.real.maxDayLoss) return 'real_loss';
    if (this.s.active === 'dca') return day.usd <= -2 * this.s.dca.maxLoss ? 'daily_loss' : null;
    if (this.s.active === 'b5m') return day.usd <= -this.b5mOpt().maxDayLoss ? 'daily_loss' : null;
    if (this.s.active === 'tds') return day.usd <= -this.tdsOpt().maxDayLoss ? 'daily_loss' : null;
    // The limits are per entry: three positions count as three trades and three times the risk.
    const legs = this.legCount();
    if (day.n >= set.maxTradesPerDay * legs) return 'max_trades';
    if (day.net <= -set.maxDailyLossR * legs) return 'daily_loss';
    return null;
  }

  skip(code) {
    // One line per reason per minute is enough.
    const last = this.s.log[this.s.log.length - 1];
    if (!(last?.type === 'skip' && last.code === code && this.clock() - last.t < 10 * MIN)) {
      this.note('skip', code);
      this.save();
    }
  }

  // How many positions one entry opens (1, or 3 with targets at 1R, 2R, 3R).
  legCount() {
    if (this.s.active === 't1m') return this.t1mOpt().legs;
    if (this.s.active === 'b5m') return 1;
    if (this.s.active === 'tds') return 3;
    return this.s.settings.legs === 3 ? 3 : 1;
  }

  async enter(signal) {
    const d = signal.dir;
    const fill = d > 0 ? this.q.ask : this.q.bid; // buys pay the ask
    const opt = { ...OB1, rr: signal.rr ?? OB1.rr, ...this.exits() };
    const { stop, risk, tp } = exitsFor(d, fill, signal.stop, opt);
    if (!(risk >= (signal.minRisk ?? OB1.minRisk))) return this.skip('gap');
    const targets = targetsFor(d, fill, risk, tp, opt);
    const volume = this.s.settings.volume;
    const far = targets[targets.length - 1].tp;
    const name = (t) => (t.k ? `-${t.k}` : ''); // one position keeps the plain id
    if (this.s.mode === 'paper') {
      const legs = targets.map((t) => ({ ...t, id: `P${signal.time}${name(t)}`, open: true }));
      this.open({ mode: 'paper', id: legs[0].id, dir: d, time: this.clock(), signalTime: signal.time, entry: fill, stop, tp: far, risk, volume, legs });
      return;
    }
    this.busy = true;
    const legs = [];
    let first = null;
    let problem = null;
    try {
      for (const t of targets) {
        const r = await this.broker.open({ dir: d, stop, tp: t.tp, volume, key: `gs-${signal.time}-${d > 0 ? 'b' : 's'}${name(t)}` });
        first ??= r;
        legs.push({ ...t, id: r.positionId, entry: r.entry ?? fill, open: true });
      }
    } catch (err) {
      problem = err;
    }
    // Whatever did open is ours to look after, even when a later order was refused.
    if (legs.length) {
      const entry = legs[0].entry;
      this.open({ mode: this.s.mode, id: legs[0].id, dir: d, time: first.time ?? first.sentAt, signalTime: signal.time, entry, stop, tp: far, risk: d * (entry - stop), volume, legs });
    }
    this.busy = false;
    if (problem) this.fail(problem);
  }

  open(p) {
    if (p.mode !== 'paper' && this.acctId) p.account = this.acctId; // which Exness account the trade is on
    p.rule = p.kind === 'dca' ? 'DCA' : p.kind === 't1m' ? T1M.name : p.kind === 'b5m' ? B5M.name : p.kind === 'tds' ? TDS.name : this.s.strategy; // results are kept apart per rule
    this.s.position = p;
    this.note('enter', p.dir > 0 ? 'buy' : 'sell', { entry: p.entry, stop: p.stop, tp: p.tp, mode: p.mode, ...(p.legs.length > 1 ? { tps: p.legs.map((l) => l.tp) } : {}) });
    this.save();
    this.emit('event', { type: 'enter', trade: p });
  }

  // One position of the entry has closed.
  finishLeg(p, leg, exit, reason, time, usd = null) {
    leg.open = false;
    leg.reason = reason; // Trend 1m moves the others' stop once position 1 reached its target
    const lots = Number(leg.volume ?? p.volume);
    const entry = leg.entry ?? p.entry;
    const dollars = usd ?? p.dir * (exit - entry) * lots * OUNCES_PER_LOT;
    const trade = {
      mode: p.mode, id: leg.id, dir: p.dir, time: p.time, signalTime: p.signalTime, entry, stop: p.stop, tp: leg.tp, risk: p.risk, volume: leg.volume ?? p.volume, rule: p.rule,
      leg: leg.k, ...(p.account ? { account: p.account } : {}), ...(p.be ? { be: true } : {}), ...(p.beVirtual ? { beVirtual: true } : {}),
      exit, exitTime: time, reason, r: p.riskUsd ? dollars / p.riskUsd : (p.dir * (exit - entry)) / p.risk, usd: dollars,
    };
    this.s.trades.push(trade);
    if (!p.legs.some((l) => l.open) && this.s.position === p) this.s.position = null;
    this.note('exit', reason, { exit, r: trade.r, usd: trade.usd, mode: p.mode, ...(leg.k ? { leg: leg.k } : {}) });
    // Say so once when the day's limit has just been reached.
    const day = tradeStats(this.today(p.mode));
    const n = this.legCount();
    if (day.net <= -this.s.settings.maxDailyLossR * n) this.note('limit', 'daily_loss');
    else if (day.n >= this.s.settings.maxTradesPerDay * n) this.note('limit', 'max_trades');
    this.save();
    this.emit('event', { type: 'exit', trade });
  }

  // Every position still open closes at the same price.
  finish(p, exit, reason, time, usd = null) {
    for (const leg of p.legs.filter((l) => l.open)) this.finishLeg(p, leg, exit, reason, time, usd);
  }

  // ---- paper mode: the live bid/ask decides the exit. A long is sold at the bid, a short is bought back at the ask.
  onQuote(q) {
    this.q = q;
    const p = this.s.position;
    if (!p) return this.checkTrigger(q);
    if (p.kind === 'dca') return this.onQuoteDca(p, q);
    const price = p.dir > 0 ? q.bid : q.ask;
    if (p.mode === 'paper') {
      if (p.dir * (price - p.stop) <= 0) return this.finish(p, price, p.trailed ? 'trail' : p.be ? 'be' : 'sl', q.t); // filled where the price actually was
      for (const leg of p.legs) if (leg.open && p.dir * (price - leg.tp) >= 0) this.finishLeg(p, leg, leg.tp, 'tp', q.t);
      if (this.s.position !== p) return;
    } else if (p.beVirtual && !p.closing && p.dir * (price - p.stop) <= 0) {
      // The broker would not take the new stop, so the bot closes the trade itself.
      p.closing = true;
      this.closeAtBroker(p).catch((err) => {
        p.closing = false;
        console.warn('[bot]', err.message);
      });
      return;
    }
    if (p.kind === 't1m') return this.t1mBreakEven(p);
    if (p.kind === 'b5m') return; // its stop moves on 5m closes (trailB5mStop)
    if (p.kind === 'tds') return this.tdsStops(p);
    this.checkBreakEven(p, price);
  }

  async closeAtBroker(p) {
    for (const leg of p.legs) if (leg.open && leg.id) await this.broker.close(leg.id);
  }

  // Far enough in profit: lock some of it in by moving the stop past the entry.
  checkBreakEven(p, price) {
    if (p.be || p.beBusy) return;
    const be = breakEvenFor(p.dir, p.entry, p.risk, { ...OB1, ...this.exits() });
    if (!be || !(p.dir * (price - p.entry) >= be.trigger)) return;
    this.moveToBe(p, be.stop);
  }

  // Move the stop of every open position to `stop` (at the broker on demo).
  moveToBe(p, stop) {
    if (!(p.dir * (stop - p.stop) > 0)) {
      p.be = true; // the stop is already at least that good
      return;
    }
    const done = (how, data = {}) => {
      p.stop = stop;
      p.be = true;
      if (how === 'virtual') p.beVirtual = true;
      p.beBusy = false;
      this.note('be', how, { stop, ...data });
      this.save();
      this.emit('event', { type: 'be', trade: p });
    };
    if (p.mode === 'paper') return done('paper');
    p.beBusy = true;
    this.moveStops(p, stop).then(() => done('broker'), (err) => {
      if (this.s.position !== p) return; // the trade ended meanwhile
      done('virtual', { message: err.message });
    });
  }

  // Trend 1m: once position 1 has reached its target, the others' stop goes to the entry + beLock.
  t1mBreakEven(p) {
    if (!p.opt?.be || p.be || p.beBusy) return;
    const first = p.legs.find((l) => l.k === 1);
    if (!first || first.open || first.reason !== 'tp' || !p.legs.some((l) => l.open)) return;
    this.moveToBe(p, p.entry + p.dir * p.opt.beLock);
  }

  // Every position that is still open gets the new stop at the broker. One refusal
  // must not leave the others unprotected, so each is tried on its own.
  async moveStops(p, stop) {
    const failed = [];
    for (const leg of p.legs) {
      if (!leg.open || !leg.id) continue;
      try {
        await this.broker.moveStop(leg.id, stop, leg.tp);
      } catch (err) {
        failed.push({ leg, err });
      }
    }
    if (!failed.length) return;
    // A position that reached its own target in the same moment is simply gone
    // (with targets at 1R, 2R, 3R and break-even at 2R that is the usual case): no failure.
    const st = await this.broker.state();
    const real = failed.find((f) => st.positions.includes(f.leg.id));
    if (real) throw real.err;
  }

  // A stop the bot holds itself only works while this server runs. Once a minute,
  // a few times, ask the broker again to take it.
  async retryStop() {
    const p = this.s.position;
    if (!p || p.mode === 'paper' || !p.beVirtual || p.beBusy || p.closing || this.resuming) return;
    if ((p.beTries = (p.beTries ?? 0) + 1) > 10) return;
    p.beBusy = true;
    try {
      await this.moveStops(p, p.stop);
      if (this.s.position !== p) return;
      delete p.beVirtual;
      this.note('be', 'broker', { stop: p.stop, later: true });
      this.save();
      this.emit('event', { type: 'be', trade: p });
    } catch (err) {
      console.warn('[bot] the broker still refuses the stop:', err.message);
    } finally {
      p.beBusy = false;
    }
  }

  // After a restart: did a paper trade end while the server was off?
  paperCatchUp(c) {
    const p = this.s.position;
    if (p?.mode !== 'paper' || p.kind === 'dca') return;
    for (const bar of c) {
      if (bar.t <= p.time) continue;
      if (p.dir > 0 ? bar.l <= p.stop : bar.h >= p.stop) return this.finish(p, p.stop, p.trailed ? 'trail' : p.be ? 'be' : 'sl', bar.t + MIN);
      for (const leg of p.legs) if (leg.open && (p.dir > 0 ? bar.h >= leg.tp : bar.l <= leg.tp)) this.finishLeg(p, leg, leg.tp, 'tp', bar.t + MIN);
      if (this.s.position !== p) return;
    }
  }

  // ---- demo mode: the broker holds the stops and targets; watch for each position to disappear.
  async poll() {
    const p = this.s.position;
    // With nothing open, the balance is still worth knowing (the home page shows it): once a minute.
    if (!p && this.s.mode !== 'paper' && this.s.running && !this.busy && !this.resuming && this.clock() - (this.balanceAt ?? 0) > 60000) {
      this.balanceAt = this.clock();
      try {
        const st = await this.broker.state();
        this.account = { ...(this.account ?? {}), balance: st.balance, equity: st.equity };
      } catch { /* asked again in a minute */ }
      return;
    }
    if (!p || p.mode === 'paper' || this.busy) return;
    this.busy = true;
    try {
      const st = await this.broker.state();
      this.account = { ...(this.account ?? {}), balance: st.balance, equity: st.equity };
      for (const leg of p.legs.filter((l) => l.open)) {
        if (leg.id && st.positions.includes(leg.id)) continue;
        const res = await this.broker.closed(leg.id, p.time);
        if (res) {
          // Named after the level it closed at. A stop can fill a little worse than
          // its price (slippage) and a target a little better; anything else was closed by hand.
          const reached = (level, side) => side * p.dir * (res.exit - level) >= -0.4;
          const reason = p.closeReason ?? (leg.tp != null && reached(leg.tp, 1) ? 'tp' : reached(p.stop, -1) ? (p.trailed ? 'trail' : p.be ? 'be' : 'sl') : 'manual');
          this.finishLeg(p, leg, res.exit, reason, res.time, res.profit);
        } else if ((leg.missing = (leg.missing ?? 0) + 1) > 15) {
          // The broker shows neither the position nor its closing deal.
          leg.open = false;
          if (!p.legs.some((l) => l.open)) this.s.position = null;
          this.fail(new ExnessError('lost_position', 'A position is gone but its result was not found'));
        }
      }
    } catch (err) {
      if (err.code !== 'network' && err.code !== 'rate_limit') this.fail(err);
    } finally {
      this.busy = false;
    }
  }

  fail(err) {
    this.error = { code: err.code ?? 'error', message: err.message };
    this.s.running = false;
    this.note('error', this.error.code, { message: err.message });
    this.save();
    this.emit('event', { type: 'error', error: this.error });
  }

  // ---- controls
  async startBot(mode, confirm = '') {
    if (!['paper', 'demo', 'real'].includes(mode)) throw new ExnessError('bad_mode', 'Unknown mode');
    if (mode === 'real') {
      if (String(confirm).trim() !== 'REAL') throw new ExnessError('real_confirm', 'Type REAL to start with real money');
      if (this.s.active === 'dca') throw new ExnessError('real_dca', 'DCA Trend is not allowed with real money');
      const lots = this.s.active === 't1m' ? this.t1mOpt().volume : this.s.active === 'b5m' ? this.b5mOpt().volume : this.s.active === 'tds' ? this.tdsOpt().volume : this.s.settings.volume;
      if (!(lots <= this.s.real.maxLot + 1e-9)) throw new ExnessError('real_lot', `The lot ${lots} is above the real cap ${this.s.real.maxLot}`);
    }
    if (mode !== 'paper') {
      this.broker.want = mode;
      this.broker.maxLot = this.s.real.maxLot;
      this.broker.info = null;
    }
    if (this.market.source !== 'exness') throw new ExnessError('needs_exness', 'The bot runs on Exness prices');
    if (this.s.position && this.s.position.mode !== mode) throw new ExnessError('position_open', 'A trade of the other mode is still open');
    if (mode !== 'paper') this.account = { ...(await this.broker.check(true)) }; // throws unless the account is the kind the mode asks for
    if (mode === 'demo' && this.s.active === 'dca') {
      const st = await this.broker.state();
      this.account = { ...this.account, balance: st.balance, equity: st.equity };
      if (!(this.s.dca.maxLoss <= DCA_MAX_LOSS_SHARE * st.balance)) throw new ExnessError('dca_balance', `The total stop $${this.s.dca.maxLoss} is more than ${DCA_MAX_LOSS_SHARE * 100}% of the balance $${st.balance}`);
    }
    this.resuming = false;
    this.s.mode = mode;
    this.s.running = true;
    this.error = null;
    this.note('start', mode);
    this.save();
    return this.view();
  }

  // New exits from the bot page. They apply from the next trade on.
  setExits(input) {
    const next = {};
    for (const [key, [lo, hi]] of Object.entries(EXIT_LIMITS)) {
      const v = Number(input?.[key]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_exits', `${key} must be between ${lo} and ${hi}`);
      next[key] = Math.round(v * 100) / 100;
    }
    if (next.slUsd > 0 && next.slUsd < OB1.minRisk) throw new ExnessError('sl_small', `The stop must be at least $${OB1.minRisk}`);
    if (next.tpUsd > 0 && next.tpUsd < 0.3) throw new ExnessError('tp_small', 'The target must be at least $0.30');
    // With the trigger given in R, the dollar trigger is not in use and is not checked.
    const inR = Number(input?.beTriggerR ?? this.s.settings.beTriggerR) > 0;
    if (!inR && next.beTrigger > 0 && next.beLock >= next.beTrigger) throw new ExnessError('be_order', 'The locked profit must be smaller than the profit that triggers it');
    if (!inR && next.beTrigger > 0 && next.tpUsd > 0 && next.beTrigger >= next.tpUsd) throw new ExnessError('be_tp', 'The break-even trigger must be closer than the target');
    for (const [key, [lo, hi]] of Object.entries(ENTRY_LIMITS)) {
      if (input?.[key] === undefined) continue;
      const v = Number(input[key]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_exits', `${key} must be between ${lo} and ${hi}`);
      next[key] = Math.round(v * 100) / 100;
    }
    for (const key of ['skipFrom', 'skipTo']) if (next[key] !== undefined) next[key] = Math.round(next[key]); // whole hours
    for (const key of SWITCHES) if (typeof input?.[key] === 'boolean') next[key] = input[key];
    if (input?.trendXTf !== undefined) {
      const tf = Number(input.trendXTf);
      if (!TREND_X_TFS.includes(tf)) throw new ExnessError('bad_exits', `trendXTf must be one of ${TREND_X_TFS.join(', ')}`);
      next.trendXTf = tf;
    }
    if (input?.srHours !== undefined) {
      const h = Number(input.srHours);
      if (!SR_HOURS.includes(h)) throw new ExnessError('bad_exits', `srHours must be one of ${SR_HOURS.join(', ')}`);
      next.srHours = h;
    }
    if (input?.legs !== undefined) {
      if (input.legs !== 1 && input.legs !== 3) throw new ExnessError('bad_exits', 'legs must be 1 or 3');
      next.legs = input.legs;
    }
    Object.assign(this.s.settings, next);
    this.trigger = null; // armed under the old settings
    this.note('exits', '', next);
    const c = this.history();
    // Read the last closed candle again under the new settings, so the page shows
    // the new reasons at once and an order block they now allow is armed straight
    // away, instead of waiting for the next candle to close.
    if (c.length >= OB1.warmup + 100) {
      const { trigger = null, now } = this.rule(c, { ...OB1, ...this.exits() });
      this.now = now;
      this.trigger = trigger && this.clock() < trigger.expires ? trigger : null;
    }
    this.reference = c.length > 20000 ? this.backtest(c) : null;
    this.save();
    return this.view();
  }

  // Trading hours, shared by every strategy: new entries only from `from` up to `to`
  // (Cambodia time, whole hours; `to` below `from` runs past midnight), or all day.
  // Kept as the hours with no new entries (skipFrom up to skipTo), as before.
  setHours(input) {
    let next;
    const s = this.s.settings;
    if (input?.allDay === true) {
      // Switched off: keep the hours, so switching on again brings them back.
      if (s.skipFrom !== s.skipTo) s.hoursLast = { from: s.skipTo % 24, to: s.skipFrom % 24 || 24 };
      next = { skipFrom: 0, skipTo: 0 };
    } else {
      const from = Number(input?.from);
      const to = Number(input?.to);
      if (![from, to].every((h) => Number.isInteger(h) && h >= 0 && h <= 24)) throw new ExnessError('bad_hours', 'Hours are whole hours from 0 to 24');
      if (from % 24 === to % 24) throw new ExnessError('bad_hours', 'The first and the last hour must differ');
      next = { skipFrom: to % 24, skipTo: from % 24 };
    }
    Object.assign(s, next);
    this.note('hours', '', next);
    // The OB backtest on the page counts the hours too.
    if (this.s.active === 'ob1') {
      const c = this.history();
      this.reference = c.length > 20000 ? this.backtest(c) : null;
    }
    this.save();
    return this.view();
  }

  async stopBot({ close = false } = {}) {
    this.resuming = false;
    this.s.running = false;
    this.note('stop', close ? 'close' : 'user');
    const p = this.s.position;
    if (close && p) {
      if (p.mode === 'paper') {
        if (this.q) this.finish(p, p.dir > 0 ? this.q.bid : this.q.ask, 'manual', this.clock());
      } else await this.closeAtBroker(p); // the next poll records the results
    }
    this.save();
    return this.view();
  }

  // The numbers the home page shows: results by period in dollars, for the mode in use.
  home() {
    const now = this.clock();
    const mode = this.s.mode;
    const all = this.mine().filter((t) => t.mode === mode).sort((a, b) => a.exitTime - b.exitTime);
    const today = dayKey(now);
    const period = (days) => {
      const list = all.filter((t) => (days === 1 ? dayKey(t.exitTime) === today : t.exitTime >= now - days * 24 * HOUR));
      let sum = 0;
      let peak = 0;
      let dd = 0;
      let curve = list.map((t) => {
        sum += t.usd;
        peak = Math.max(peak, sum);
        dd = Math.max(dd, peak - sum);
        return [t.exitTime, Math.round(sum * 100) / 100];
      });
      // A month can be a thousand points: thin it, keeping the last one.
      const step = Math.ceil(curve.length / 240);
      if (step > 1) curve = curve.filter((_, i) => i % step === 0 || i === curve.length - 1);
      const st = tradeStats(list);
      return { n: st.n, wins: st.wins, usd: st.usd, maxDd: dd, entries: new Set(list.map((t) => t.signalTime ?? t.time)).size, curve };
    };
    const v = this.view();
    const p = this.s.position;
    return {
      available: v.available, mode, running: v.running, state: v.state, blocked: v.blocked, error: v.error, settings: v.settings,
      balance: this.account?.balance ?? null, cent: this.account?.cent === true,
      strategy: this.s.active,
      dca: this.s.active === 'dca' ? this.dcaOpt() : null,
      t1m: this.s.active === 't1m' ? this.t1mOpt() : null,
      b5m: this.s.active === 'b5m' ? this.b5mOpt() : null,
      tds: this.s.active === 'tds' ? this.tdsOpt() : null,
      open: p ? p.legs.filter((l) => l.open).length : 0,
      periods: { today: period(1), week: period(7), month: period(30) },
    };
  }

  // Use another account for orders. Refused while the bot runs or holds a position:
  // the position belongs to the account that opened it.
  setTrade(trade) {
    if (this.s.running || this.s.position || this.resuming) throw new ExnessError('bot_busy', 'Stop the bot and close its position first');
    this.trade = trade;
    this.broker.info = null;
    this.account = null;
  }

  view() {
    const set = this.s.settings;
    const p = this.s.position;
    const block = this.s.running ? this.blocked() : null;
    const limited = block === 'max_trades' || block === 'daily_loss';
    const of = (mode) => tradeStats(this.mine().filter((t) => t.mode === mode));
    return {
      available: this.market.source === 'exness',
      mode: this.s.mode,
      running: this.s.running,
      state: this.resuming ? 'resuming' : !this.s.running ? 'stopped' : limited ? 'limit' : 'running',
      blocked: block,
      error: this.error,
      settings: { volume: set.volume, maxTradesPerDay: set.maxTradesPerDay, maxDailyLossR: set.maxDailyLossR, maxSpread: set.maxSpread, ...this.exits(), newsPause: set.newsPause === true, hoursLast: set.hoursLast ?? null },
      rule: { name: OB1.name, rr: OB1.rr, minRisk: OB1.minRisk },
      trigger: this.trigger && this.s.running && !p ? { dir: this.trigger.dir, level: this.trigger.level, stop: this.trigger.stop, expires: this.trigger.expires } : null,
      quote: this.q ? { bid: this.q.bid, ask: this.q.ask, spread: this.q.ask - this.q.bid } : null,
      now: this.now,
      position: p,
      today: tradeStats(this.today()),
      totals: { paper: of('paper'), demo: of('demo'), real: of('real') },
      real: { ...this.s.real },
      trades: this.mine().slice(-60).reverse(),
      log: this.s.log.slice(-40).reverse(),
      account: this.account,
      reference: this.reference,
      strategy: this.s.active,
      dca: {
        settings: this.dcaOpt(),
        now: this.dcaNow,
        preview: this.q ? ladder(this.q.ask, 1, this.dcaOpt()) : null, // a buy basket started now, for the risk box
        maxLossShare: DCA_MAX_LOSS_SHARE,
      },
      t1m: { settings: this.t1mOpt(), now: this.t1mNow },
      b5m: { settings: this.b5mOpt(), now: this.b5mNow, sessions: B5M_SESSIONS },
      tds: { settings: this.tdsOpt(), now: this.tdsNow, sessions: TDS_SESSIONS },
    };
  }

  // ---------- DCA Trend ----------
  dcaOpt() {
    return { ...DCA, ...this.s.dca };
  }

  restingNow() {
    const s = this.s.settings;
    if (!s.skipFrom && !s.skipTo) return false;
    if (s.skipFrom === s.skipTo) return false;
    const h = new Date(this.clock() + 7 * HOUR).getUTCHours();
    return s.skipFrom < s.skipTo ? h >= s.skipFrom && h < s.skipTo : h >= s.skipFrom || h < s.skipTo;
  }

  async onMinuteDca(c) {
    this.now = null;
    this.trigger = null;
    this.dcaNow = dcaNow(c, this.dcaOpt());
    if (!this.reference && c.length > 20000) this.reference = this.backtestDca(c);
    if (!this.s.running || this.s.position || this.busy || !this.dcaNow?.dir) return;
    if (this.restingNow()) return this.skip('hours');
    const block = this.blocked();
    if (block) return this.skip(block);
    await this.enterDca(this.dcaNow.dir);
  }

  backtestDca(c) {
    const opt = this.dcaOpt();
    const baskets = runDca(c, opt);
    const cut = c[c.length - 1].t - 10 * 86400000;
    const stat = (list) => {
      const s = tradeStats(list.map((b) => ({ r: b.usd / opt.maxLoss, usd: b.usd })));
      return { n: s.n, win: s.win, net: s.net, usd: s.usd };
    };
    return { days: Math.round((c[c.length - 1].t - c[0].t) / 86400000), all: stat(baskets), last10: stat(baskets.filter((b) => b.time >= cut)), cost: opt.cost, strategy: 'dca' };
  }

  // The first order of a basket, at the market. Every order of the basket carries
  // the same stop at the broker: the price where the whole basket has lost maxLoss.
  async enterDca(d) {
    const opt = this.dcaOpt();
    const fill = d > 0 ? this.q.ask : this.q.bid;
    const lad = ladder(fill, d, opt);
    const key = Math.floor(this.clock() / MIN) * MIN; // names the basket
    const base = {
      kind: 'dca', dir: d, signalTime: key, stop: lad.stop, tp: null, risk: Math.abs(fill - lad.stop), riskUsd: opt.maxLoss,
      volume: lad.lots[0], levels: lad.levels, lots: lad.lots, usable: lad.usable, opt, peak: null,
    };
    if (this.s.mode === 'paper') {
      const id = `P${key}-1`;
      this.open({ ...base, mode: 'paper', id, time: this.clock(), entry: fill, legs: [{ k: 1, id, entry: fill, volume: lad.lots[0], tp: null, open: true }] });
      return;
    }
    this.busy = true;
    try {
      const r = await this.broker.open({ dir: d, stop: lad.stop, tp: null, volume: String(+lad.lots[0].toFixed(4)), key: `gs-dca-${key}-1` });
      const entry = r.entry ?? fill;
      this.open({ ...base, mode: this.s.mode, id: r.positionId, time: r.time ?? r.sentAt, entry, legs: [{ k: 1, id: r.positionId, entry, volume: lad.lots[0], tp: null, open: true }] });
    } catch (err) {
      this.fail(err);
    } finally {
      this.busy = false;
    }
  }

  // Price against the basket: the next extra order. Price for it: the take profit, then the trail.
  onQuoteDca(p, q) {
    if (p.closing) return;
    const d = p.dir;
    const px = d > 0 ? q.bid : q.ask; // where the basket would close
    if (d * (px - p.stop) <= 0) {
      // Paper fills here; on demo the broker holds this stop on every order and the poll records it.
      if (p.mode === 'paper') this.finish(p, px, 'sl', q.t);
      return;
    }
    const n = p.legs.length;
    if (this.s.running && !p.adding && n < p.usable) {
      const lv = p.levels[n];
      const fill = d > 0 ? q.ask : q.bid;
      if (d * (fill - lv) <= 0) this.addDca(p, n, fill).catch((err) => console.warn('[bot]', err.message));
    }
    const { avg } = basketAvg(p.legs.map((l) => ({ price: l.entry, lots: Number(l.volume) })));
    const tp = tpPrice(avg, d, p.opt);
    if (p.peak == null) {
      if (d * (px - tp) < 0) return;
      if (!(p.opt.trail > 0)) return this.closeDca(p, px, 'tp', q.t);
      p.peak = px;
      this.save();
    } else if (d * (px - p.peak) > 0) p.peak = px;
    else if (d * (p.peak - px) >= p.opt.trail) this.closeDca(p, px, 'tp', q.t);
  }

  async addDca(p, n, fill) {
    p.adding = true;
    const lots = p.lots[n];
    try {
      let leg;
      if (p.mode === 'paper') leg = { k: n + 1, id: `P${p.signalTime}-${n + 1}`, entry: fill, volume: lots, tp: null, open: true };
      else {
        const r = await this.broker.open({ dir: p.dir, stop: p.stop, tp: null, volume: String(+lots.toFixed(4)), key: `gs-dca-${p.signalTime}-${n + 1}` });
        leg = { k: n + 1, id: r.positionId, entry: r.entry ?? fill, volume: lots, tp: null, open: true };
      }
      if (this.s.position !== p) return; // the basket closed meanwhile
      p.legs.push(leg);
      this.note('add', p.dir > 0 ? 'buy' : 'sell', { k: leg.k, entry: leg.entry, volume: lots, mode: p.mode });
      this.save();
      this.emit('event', { type: 'add', trade: p, leg: leg.k });
    } catch (err) {
      this.fail(err);
    } finally {
      p.adding = false;
    }
  }

  closeDca(p, px, reason, t) {
    if (p.mode === 'paper') return this.finish(p, px, reason, t);
    p.closing = true;
    p.closeReason = reason;
    this.closeAtBroker(p).catch((err) => {
      p.closing = false; // tried again on the next price
      console.warn('[bot]', err.message);
    });
  }

  // Choose the strategy. Only while nothing runs and nothing is open; a new
  // strategy starts on paper.
  setStrategy(id) {
    if (!['ob1', 'dca', 't1m', 'b5m', 'tds'].includes(id)) throw new ExnessError('bad_strategy', 'Unknown strategy');
    if (id === this.s.active) return this.view();
    if (this.s.running || this.s.position || this.resuming) throw new ExnessError('bot_busy', 'Stop the bot and close its position first');
    this.s.active = id;
    this.s.mode = 'paper';
    this.trigger = null;
    this.now = null;
    this.dcaNow = null;
    this.t1mNow = null;
    this.b5mNow = null;
    this.tdsNow = null;
    this.reference = null;
    this.note('strategy', id);
    const c = this.history();
    if (c.length >= OB1.warmup + 100) {
      if (id === 'dca') {
        this.dcaNow = dcaNow(c, this.dcaOpt());
        if (c.length > 20000) this.reference = this.backtestDca(c);
      } else if (id === 't1m') {
        this.t1mNow = t1mNow(c, this.t1mOpt());
        if (c.length > 20000) this.reference = this.backtestT1m(c);
      } else if (id === 'b5m') {
        this.b5mNow = b5mNow(c, this.b5mOpt());
        if (c.length > 20000) this.reference = this.backtestB5m(c);
      } else if (id === 'tds') {
        this.tdsNow = tdsNow(c, this.tdsOpt());
        if (c.length > 20000) this.reference = this.backtestTds(c);
      } else {
        this.now = this.rule(c, { ...OB1, ...this.exits() }).now;
        if (c.length > 20000) this.reference = this.backtest(c);
      }
    }
    this.save();
    return this.view();
  }

  // DCA settings from the bot page. They apply from the next basket on (an open one keeps its own).
  setDca(input) {
    const next = {};
    const num = (key, lo, hi, digits = 2) => {
      if (input?.[key] === undefined) return;
      const v = Number(input[key]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_dca', `${key} must be between ${lo} and ${hi}`);
      next[key] = Math.round(v * 10 ** digits) / 10 ** digits;
    };
    num('first', 0.01, 5);
    num('extra', 0.01, 5);
    num('extras', 0, 8, 0);
    num('step', 0.5, 500);
    num('stepMul', 1, 3);
    num('amtMul', 1, 3);
    num('tpPct', 0.01, 5, 3);
    num('trail', 0, 50);
    num('maxLoss', 5, 100000);
    const pick = (key, list) => {
      if (input?.[key] === undefined) return;
      if (!list.includes(input[key])) throw new ExnessError('bad_dca', `${key} must be one of ${list.join(', ')}`);
      next[key] = input[key];
    };
    pick('tf', DCA_TFS);
    pick('source', ['summary', 'ma', 'osc']);
    pick('strength', ['strong', 'buy']);
    pick('side', ['auto', 'long', 'short']);
    Object.assign(this.s.dca, next);
    this.note('dca', '', next);
    if (this.s.active === 'dca') {
      const c = this.history();
      if (c.length >= OB1.warmup + 100) {
        this.dcaNow = dcaNow(c, this.dcaOpt());
        this.reference = c.length > 20000 ? this.backtestDca(c) : null;
      }
    }
    this.save();
    return this.view();
  }

  // ---------- Trend 1m ----------
  t1mOpt() {
    return { ...T1M, ...this.s.t1m };
  }

  async onMinuteT1m(c) {
    this.now = null;
    this.trigger = null;
    const n = (this.t1mNow = t1mNow(c, this.t1mOpt()));
    if (!this.reference && c.length > 20000) this.reference = this.backtestT1m(c);
    if (!this.caughtUp) {
      this.caughtUp = true;
      this.paperCatchUp(c);
    }
    if (!this.s.running || this.s.position || this.busy || !n?.signal) return;
    if (this.clock() - (n.time + MIN) > this.s.settings.maxSignalAge) return this.skip('late');
    if (this.restingNow()) return this.skip('hours');
    const block = this.blocked();
    if (block) return this.skip(block);
    await this.enterT1m(n);
  }

  backtestT1m(c) {
    const opt = this.t1mOpt();
    const list = runT1m(c, opt);
    const cut = c[c.length - 1].t - 10 * 86400000;
    const stat = (l) => {
      // R: the entry's dollars against what its full stop would cost.
      const s = tradeStats(l.map((e) => ({ r: e.usd / (opt.sl * opt.volume * 100 * e.legs.length), usd: e.usd })));
      return { n: s.n, win: s.win, net: s.net, usd: s.usd };
    };
    return { days: Math.round((c[c.length - 1].t - c[0].t) / 86400000), all: stat(list), last10: stat(list.filter((e) => e.time >= cut)), cost: opt.cost, strategy: 't1m' };
  }

  // One to three positions at the market, each with its own target and the same stop.
  async enterT1m(n) {
    const opt = this.t1mOpt();
    const d = n.signal;
    const fill = d > 0 ? this.q.ask : this.q.bid;
    const stop = fill - d * opt.sl;
    const targets = targetsT1m(d, fill, opt);
    const volume = String(+opt.volume.toFixed(4));
    const base = { kind: 't1m', dir: d, signalTime: n.time, stop, tp: targets[targets.length - 1].tp, risk: opt.sl, volume, opt, level: d > 0 ? n.high : n.low };
    if (this.s.mode === 'paper') {
      const legs = targets.map((t) => ({ ...t, id: `P${n.time}-${t.k}`, entry: fill, volume, open: true }));
      this.open({ ...base, mode: 'paper', id: legs[0].id, time: this.clock(), entry: fill, legs });
      return;
    }
    this.busy = true;
    const legs = [];
    let first = null;
    let problem = null;
    try {
      for (const t of targets) {
        const r = await this.broker.open({ dir: d, stop, tp: t.tp, volume, key: `gs-t1m-${n.time}-${t.k}` });
        first ??= r;
        legs.push({ ...t, id: r.positionId, entry: r.entry ?? fill, volume, open: true });
      }
    } catch (err) {
      problem = err;
    }
    // Whatever did open is ours to look after, even when a later order was refused.
    if (legs.length) this.open({ ...base, mode: this.s.mode, id: legs[0].id, time: first.time ?? first.sentAt, entry: legs[0].entry, risk: d * (legs[0].entry - stop), legs });
    this.busy = false;
    if (problem) this.fail(problem);
  }

  // Trend 1m settings from the bot page. They apply from the next entry on (an open one keeps its own).
  setT1m(input) {
    const next = {};
    const num = (key, lo, hi, digits = 2) => {
      if (input?.[key] === undefined) return;
      const v = Number(input[key]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_t1m', `${key} must be between ${lo} and ${hi}`);
      next[key] = Math.round(v * 10 ** digits) / 10 ** digits;
    };
    num('legs', 1, 3, 0);
    num('volume', 0.0001, 1, 4);
    num('tp1', 0.3, 100);
    num('tp2', 0.3, 100);
    num('tp3', 0.3, 100);
    num('sl', 0.5, 100);
    const pick = (key, list) => {
      if (input?.[key] === undefined) return;
      if (!list.includes(input[key])) throw new ExnessError('bad_t1m', `${key} must be one of ${list.join(', ')}`);
      next[key] = input[key];
    };
    pick('trend', T1M_TRENDS);
    pick('swing', T1M_SWINGS);
    pick('side', T1M_SIDES);
    if (typeof input?.be === 'boolean') next.be = input.be;
    const o = { ...this.t1mOpt(), ...next };
    const tps = [o.tp1, o.tp2, o.tp3].slice(0, o.legs);
    for (let k = 1; k < tps.length; k++) if (tps[k] < tps[k - 1]) throw new ExnessError('tp_order', 'Each target must be at least as far as the one before it');
    Object.assign(this.s.t1m, next);
    this.note('t1m', '', next);
    if (this.s.active === 't1m') {
      const c = this.history();
      if (c.length >= OB1.warmup + 100) {
        this.t1mNow = t1mNow(c, this.t1mOpt());
        this.reference = c.length > 20000 ? this.backtestT1m(c) : null;
      }
    }
    this.save();
    return this.view();
  }
  // Real-money caps from the bot page. Lowering them always works; while real
  // trading runs they cannot be raised.
  setReal(input) {
    const next = {};
    const num = (key, lo, hi) => {
      if (input?.[key] === undefined) return;
      const v = Number(input[key]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_real', `${key} must be between ${lo} and ${hi}`);
      next[key] = Math.round(v * 100) / 100;
    };
    num('maxLot', 0.0001, 1);
    if (next.maxLot !== undefined) next.maxLot = Math.round(Number(input.maxLot) * 10000) / 10000;
    num('maxDayLoss', 5, 100000);
    const running = this.s.mode === 'real' && (this.s.running || this.resuming);
    for (const k of Object.keys(next)) if (running && next[k] > this.s.real[k]) throw new ExnessError('real_raise', 'Stop real trading before raising its limits');
    Object.assign(this.s.real, next);
    this.broker.maxLot = this.s.real.maxLot;
    this.note('real', '', next);
    this.save();
    return this.view();
  }

  // ---------- Top-down Sweep ----------
  tdsOpt() {
    return { ...TDS, ...this.s.tds };
  }

  async onMinuteTds(c) {
    this.now = null;
    this.trigger = null;
    const opt = this.tdsOpt();
    const n = (this.tdsNow = tdsNow(c, opt));
    if (!this.reference && c.length > 20000) this.reference = this.backtestTds(c);
    if (!this.caughtUp) {
      this.caughtUp = true;
      this.paperCatchUp(c);
    }
    const p = this.s.position;
    if (p?.kind === 'tds') {
      // Flat before the daily break (17:00 New York), as in the backtest.
      if (minutesToBreak(this.clock()) <= 3) return this.closeB5m(p, 'break');
      return;
    }
    if (!this.s.running || p || this.busy || !n?.signal) return;
    if (this.clock() - (n.time + 5 * MIN) > this.s.settings.maxSignalAge) return this.skip('late');
    if (minutesToBreak(this.clock()) <= 30) return this.skip('break');
    if (this.restingNow()) return this.skip('hours');
    const block = this.blocked();
    if (block) return this.skip(block);
    await this.enterTds(n, opt);
  }

  backtestTds(c) {
    const opt = this.tdsOpt();
    const list = runTds(c, opt);
    const cut = c[c.length - 1].t - 10 * 86400000;
    const stat = (l) => {
      const s = tradeStats(l.map((e) => ({ r: e.r, usd: e.usd })));
      return { n: s.n, win: s.win, net: s.net, usd: s.usd };
    };
    return { days: Math.round((c[c.length - 1].t - c[0].t) / 86400000), all: stat(list), last10: stat(list.filter((e) => e.time >= cut)), cost: opt.cost, strategy: 'tds' };
  }

  // Three positions at the market with the same stop under the sweep, each with its own target.
  async enterTds(n, opt) {
    const d = n.signal;
    const fill = d > 0 ? this.q.ask : this.q.bid;
    const stop = n.stop;
    const risk = d * (fill - stop);
    if (!(risk >= opt.minSl) || risk > opt.maxSl) return this.skip('sl_size');
    const targets = targetsTds(d, fill, risk, opt);
    const volume = String(+opt.volume.toFixed(4));
    const base = { kind: 'tds', dir: d, signalTime: n.time, stop, stop0: stop, tp: targets[2].tp, risk, volume, opt, level: n.level, swept: n.swept, sweptAt: n.sweptAt };
    if (this.s.mode === 'paper') {
      const legs = targets.map((t) => ({ k: t.k, tp: t.tp, id: `P${n.time}-${t.k}`, entry: fill, volume, open: true }));
      this.open({ ...base, mode: 'paper', id: legs[0].id, time: this.clock(), entry: fill, legs });
      return;
    }
    this.busy = true;
    const legs = [];
    let first = null;
    let problem = null;
    try {
      for (const t of targets) {
        const r = await this.broker.open({ dir: d, stop, tp: t.tp, volume, key: `gs-tds-${n.time}-${t.k}` });
        first ??= r;
        legs.push({ k: t.k, tp: t.tp, id: r.positionId, entry: r.entry ?? fill, volume, open: true });
      }
    } catch (err) {
      problem = err;
    }
    // Whatever did open is ours to look after, even when a later order was refused.
    if (legs.length) this.open({ ...base, mode: this.s.mode, id: legs[0].id, time: first.time ?? first.sentAt, entry: legs[0].entry, risk: d * (legs[0].entry - stop), legs });
    this.busy = false;
    if (problem) this.fail(problem);
  }

  // After TP1 the others' stop goes to the entry; after TP2 the last one's goes to TP1.
  tdsStops(p) {
    if (p.beBusy || p.closing || !p.legs.some((l) => l.open)) return;
    const hit = (k) => p.legs.some((l) => l.k === k && !l.open && l.reason === 'tp');
    if (hit(2) && p.opt?.lock !== false && !p.locked) {
      const tp1 = p.legs.find((l) => l.k === 1)?.tp;
      if (tp1 != null) return this.tdsMove(p, tp1, 'locked');
    }
    if (hit(1) && !p.be) this.moveToBe(p, p.entry);
  }

  tdsMove(p, stop, flag) {
    const done = (how, data = {}) => {
      p.stop = stop;
      p.be = true;
      p[flag] = true;
      p.trailed = true; // a stop past the entry: its exit is a profit, not a loss
      if (how === 'virtual') p.beVirtual = true;
      else if (how === 'broker') delete p.beVirtual;
      p.beBusy = false;
      this.note('be', how, { stop, ...data });
      this.save();
      this.emit('event', { type: 'be', trade: p });
    };
    if (p.mode === 'paper') return done('paper');
    p.beBusy = true;
    this.moveStops(p, stop).then(() => done('broker'), (err) => {
      p.beBusy = false;
      if (this.s.position !== p) return;
      done('virtual', { message: err.message });
    });
  }

  // Top-down Sweep settings from the bot page. They apply from the next entry on.
  setTds(input) {
    const next = {};
    const num = (key, lo, hi, digits = 2) => {
      if (input?.[key] === undefined) return;
      const v = Number(input[key]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_tds', `${key} must be between ${lo} and ${hi}`);
      next[key] = Math.round(v * 10 ** digits) / 10 ** digits;
    };
    num('volume', 0.0001, 1, 4);
    num('maxDayLoss', 5, 100000);
    num('maxSl', 15, 60);
    const pick = (key, list, numeric = false) => {
      if (input?.[key] === undefined) return;
      const v = numeric ? Number(input[key]) : input[key];
      if (!list.includes(v)) throw new ExnessError('bad_tds', `${key} must be one of ${list.join(', ')}`);
      next[key] = v;
    };
    pick('sweep', TDS_SWEEPS);
    pick('wait', TDS_WAITS, true);
    pick('session', Object.keys(TDS_SESSIONS));
    pick('minSl', TDS_MIN_SL, true);
    if (input?.tps !== undefined) {
      const tps = TDS_TPS.find((t) => t.join(',') === String(input.tps));
      if (!tps) throw new ExnessError('bad_tds', 'tps must be one of the offered sets');
      [next.tp1, next.tp2, next.tp3] = tps;
    }
    if (typeof input?.lock === 'boolean') next.lock = input.lock;
    Object.assign(this.s.tds, next);
    this.note('tds', '', next);
    if (this.s.active === 'tds') {
      const c = this.history();
      if (c.length >= OB1.warmup + 100) {
        this.tdsNow = tdsNow(c, this.tdsOpt());
        this.reference = c.length > 20000 ? this.backtestTds(c) : null;
      }
    }
    this.save();
    return this.view();
  }

  // ---------- 5m Breakout ----------
  b5mOpt() {
    return { ...B5M, ...this.s.b5m };
  }

  async onMinuteB5m(c) {
    this.now = null;
    this.trigger = null;
    const opt = this.b5mOpt();
    const n = (this.b5mNow = b5mNow(c, opt));
    if (!this.reference && c.length > 20000) this.reference = this.backtestB5m(c);
    if (!this.caughtUp) {
      this.caughtUp = true;
      this.paperCatchUp(c);
    }
    const p = this.s.position;
    if (p?.kind === 'b5m') {
      // Flat before the daily break (17:00 New York), as in the backtest.
      if (minutesToBreak(this.clock()) <= 3) return this.closeB5m(p, 'break');
      return this.trailB5mStop(p, n);
    }
    if (!this.s.running || p || this.busy || !n?.signal) return;
    if (this.clock() - (n.time + 5 * MIN) > this.s.settings.maxSignalAge) return this.skip('late');
    if (minutesToBreak(this.clock()) <= 30) return this.skip('break');
    if (this.restingNow()) return this.skip('hours');
    const block = this.blocked();
    if (block) return this.skip(block);
    await this.enterB5m(n, opt);
  }

  backtestB5m(c) {
    const opt = this.b5mOpt();
    const list = runB5m(c, opt);
    const cut = c[c.length - 1].t - 10 * 86400000;
    const stat = (l) => {
      const s = tradeStats(l.map((e) => ({ r: e.r, usd: e.usd })));
      return { n: s.n, win: s.win, net: s.net, usd: s.usd };
    };
    return { days: Math.round((c[c.length - 1].t - c[0].t) / 86400000), all: stat(list), last10: stat(list.filter((e) => e.time >= cut)), cost: opt.cost, strategy: 'b5m' };
  }

  // One position at the market, a stop under the signal candle, no real target
  // (a far one is sent only so the order has one). The stop then trails.
  async enterB5m(n, opt) {
    const d = n.signal;
    const fill = d > 0 ? this.q.ask : this.q.bid;
    const stop = n.close - d * opt.slAtr * n.atr;
    const risk = d * (fill - stop);
    if (!(risk > opt.minRisk * n.atr)) return this.skip('gap');
    const tp = fill + d * Math.max(20 * risk, 100);
    const volume = String(+opt.volume.toFixed(4));
    const base = { kind: 'b5m', dir: d, signalTime: n.time, stop, stop0: stop, tp, risk, volume, opt, level: d > 0 ? n.high : n.low, atr: n.atr, trails: 0 };
    if (this.s.mode === 'paper') {
      const id = `P${n.time}-b5m`;
      this.open({ ...base, mode: 'paper', id, time: this.clock(), entry: fill, legs: [{ k: 1, tp, id, entry: fill, volume, open: true }] });
      return;
    }
    this.busy = true;
    try {
      const r = await this.broker.open({ dir: d, stop, tp, volume, key: `gs-b5m-${n.time}` });
      const entry = r.entry ?? fill;
      this.open({ ...base, mode: this.s.mode, id: r.positionId, time: r.time ?? r.sentAt, entry, risk: d * (entry - stop), legs: [{ k: 1, tp, id: r.positionId, entry, volume, open: true }] });
    } catch (err) {
      this.busy = false;
      return this.fail(err);
    }
    this.busy = false;
  }

  // After each closed 5m candle: the stop follows the price, never back.
  trailB5mStop(p, n) {
    if (!n || n.time < p.signalTime || p.beBusy || p.closing) return;
    if (p.trailedAt === n.time) return;
    const next = trailB5m(p.dir, p.stop, n, p.opt ?? this.b5mOpt());
    if (next == null) return;
    p.trailedAt = n.time;
    const done = (how, data = {}) => {
      p.stop = next;
      p.trailed = true;
      p.trails = (p.trails ?? 0) + 1;
      if (p.dir * (next - p.entry) > 0) p.be = true;
      if (how === 'virtual') p.beVirtual = true;
      else if (how === 'broker') delete p.beVirtual;
      p.beBusy = false;
      this.note('trail', how, { stop: next, ...data });
      this.save();
      this.emit('event', { type: 'be', trade: p });
    };
    if (p.mode === 'paper') return done('paper');
    p.beBusy = true;
    this.moveStops(p, next).then(() => done('broker'), (err) => {
      p.beBusy = false;
      if (this.s.position !== p) return; // closed meanwhile
      done('virtual', { message: err.message }); // the bot closes it itself when the price gets there
    });
  }

  // Close before the daily break.
  async closeB5m(p, reason) {
    if (p.closing) return;
    if (p.mode === 'paper') {
      const price = this.q ? (p.dir > 0 ? this.q.bid : this.q.ask) : p.entry;
      return this.finish(p, price, reason, this.clock());
    }
    p.closing = true;
    p.closeReason = reason;
    try {
      await this.closeAtBroker(p);
    } catch (err) {
      p.closing = false; // tried again next minute
      console.warn('[bot]', err.message);
    }
  }

  // 5m Breakout settings from the bot page. They apply from the next entry on.
  setB5m(input) {
    const next = {};
    const num = (key, lo, hi, digits = 2) => {
      if (input?.[key] === undefined) return;
      const v = Number(input[key]);
      if (!Number.isFinite(v) || v < lo || v > hi) throw new ExnessError('bad_b5m', `${key} must be between ${lo} and ${hi}`);
      next[key] = Math.round(v * 10 ** digits) / 10 ** digits;
    };
    num('volume', 0.0001, 1, 4);
    num('maxDayLoss', 5, 100000, 0);
    const pick = (key, list, asNumber = false) => {
      if (input?.[key] === undefined) return;
      const v = asNumber ? Number(input[key]) : input[key];
      if (!list.includes(v)) throw new ExnessError('bad_b5m', `${key} must be one of ${list.join(', ')}`);
      next[key] = v;
    };
    pick('trend', B5M_TRENDS);
    pick('session', Object.keys(B5M_SESSIONS));
    pick('n', B5M_NS, true);
    pick('slAtr', B5M_SL, true);
    pick('trailAtr', B5M_TRAIL, true);
    Object.assign(this.s.b5m, next);
    this.note('b5m', '', next);
    if (this.s.active === 'b5m') {
      const c = this.history();
      if (c.length >= OB1.warmup + 100) {
        this.b5mNow = b5mNow(c, this.b5mOpt());
        this.reference = c.length > 20000 ? this.backtestB5m(c) : null;
      }
    }
    this.save();
    return this.view();
  }
}
