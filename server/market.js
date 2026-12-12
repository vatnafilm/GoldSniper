// Holds the candles for every timeframe and gets them from one price source at
// a time: Binance Futures (public, no key) or the Exness API (your broker).

import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { ExnessFeed } from './exness.js';
import { HyperliquidFeed } from './hyperliquid.js';
import { INTERVAL_MS } from '../shared/engine.js';

export const STREAM_INTERVALS = ['5m', '15m', '1h', '4h', '1d'];
export const SOURCES = ['binance', 'exness'];
const MIN_CANDLES = 200;
const STALE_MS = 45000;
// Errors that trying again with the same settings cannot fix.
const FATAL = ['bad_private_key', 'instrument'];
// A refused key is tried again after 1 minute, 2 minutes, then every 5 minutes.
const RETRY_MS = { refused: [60000, 120000, 300000], other: 30000 };

// Binance: REST for history, one WebSocket for live candles.
class BinanceFeed {
  constructor(market) {
    this.market = market;
    this.retry = 0;
    this.stopped = false;
    this.lastMessageAt = 0;
  }

  async fetchKlines(interval) {
    const url = `${config.restBase}/fapi/v1/klines?symbol=${config.symbol}&interval=${interval}&limit=${config.history}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Binance ${interval} klines: HTTP ${res.status}`);
    return (await res.json()).map((r) => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }));
  }

  async loadHistory() {
    const lists = await Promise.all(STREAM_INTERVALS.map((i) => this.fetchKlines(i)));
    if (this.stopped) return;
    STREAM_INTERVALS.forEach((interval, n) => this.market.replace(interval, lists[n]));
  }

  async start() {
    await this.loadHistory();
    if (this.stopped) return;
    this.connect();
    this.watchdog = setInterval(() => {
      if (this.market.connected && Date.now() - this.lastMessageAt > STALE_MS) {
        console.warn('[binance] stream went quiet, reconnecting');
        this.ws?.close();
      }
    }, 10000);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.watchdog);
    clearTimeout(this.timer);
    this.ws?.close();
  }

  connect() {
    const s = config.symbol.toLowerCase();
    const ws = new WebSocket(`${config.wsBase}/stream?streams=${STREAM_INTERVALS.map((i) => `${s}@kline_${i}`).join('/')}`);
    this.ws = ws;
    ws.onopen = async () => {
      this.lastMessageAt = Date.now();
      // Candles may have closed while we were disconnected: refill before going live.
      if (this.retry > 0) await this.loadHistory().catch((err) => console.warn('[binance] refill failed:', err.message));
      if (this.stopped) return;
      this.retry = 0;
      this.market.setConnected(true);
      console.log('[binance] live stream connected');
    };
    ws.onmessage = (msg) => {
      this.lastMessageAt = Date.now();
      let k;
      try {
        k = JSON.parse(msg.data).data?.k;
      } catch {
        return;
      }
      if (k) this.market.apply(k.i, { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v }, k.x);
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (this.stopped) return;
      this.market.setConnected(false);
      const delay = Math.min(30000, 1000 * 2 ** this.retry++);
      console.warn(`[binance] stream closed, retrying in ${delay / 1000}s`);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }
}

const META = {
  binance: () => ({ symbol: config.symbol, venue: 'Binance Futures', volumeUnit: 'oz' }),
  exness: (creds) => ({ symbol: creds?.instrument || 'XAUUSD', venue: 'Exness', volumeUnit: 'ticks' }),
  hyperliquid: (creds) => ({ symbol: creds?.symbol || creds?.coin, venue: 'Hyperliquid', volumeUnit: 'contracts' }),
};

export class Market extends EventEmitter {
  // opts.feedOpts goes to the Exness feed (for example a slower poll).
  constructor(opts = {}) {
    super();
    this.feedOpts = opts.feedOpts ?? {};
    this.candles = new Map(STREAM_INTERVALS.map((i) => [i, []]));
    this.connected = false;
    this.source = 'binance';
    this.meta = META.binance();
    this.error = null;
    this.feed = null;
    this.generation = 0;
    this.creds = undefined;
    this.refusals = 0; // refused keys in a row, for the retry delay
    this.retryMs = RETRY_MS;
  }

  // Switch price source. Never throws: a failure is kept in `this.error` and
  // tried again later (see `fail`).
  async use(source, creds) {
    const gen = ++this.generation;
    clearTimeout(this.retryTimer);
    this.feed?.stop();
    this.feed = null;
    for (const i of STREAM_INTERVALS) this.candles.set(i, []);
    this.source = source;
    this.creds = creds;
    this.meta = META[source](creds);
    this.error = null;
    this.setConnected(false);
    this.emit('reset');
    try {
      const feed = source === 'exness' ? new ExnessFeed(this, creds, this.feedOpts)
        : source === 'hyperliquid' ? new HyperliquidFeed(this, creds, this.feedOpts)
          : new BinanceFeed(this);
      this.feed = feed;
      await feed.start();
      if (gen !== this.generation) return;
      this.refusals = 0;
      console.log(`[market] ${this.meta.venue} ${this.meta.symbol}: history loaded`);
    } catch (err) {
      if (gen !== this.generation) return;
      this.fail(err);
      return;
    }
    this.emit('reset');
  }

  // The current source cannot continue. Try the same settings again later,
  // unless they can never work (a malformed private key, an unknown symbol).
  // A refused key is retried too: on 26 Nov 2026 Exness refused a working key
  // once ("1000 Check EXN-API-KEY…"), and without a retry the chart and
  // signals stayed frozen until someone reconnected them by hand.
  fail(err) {
    this.feed?.stop();
    this.error = { code: err.code || 'network', message: err.message };
    console.warn(`[market] ${this.meta.venue}: ${err.message}`);
    this.setConnected(false);
    this.emit('reset');
    clearTimeout(this.retryTimer);
    if (FATAL.includes(err.code)) return;
    const refused = err.code === 'auth' || err.code === 'permission';
    const steps = this.retryMs.refused;
    const delay = refused ? steps[Math.min(this.refusals++, steps.length - 1)] : this.retryMs.other;
    if (refused) console.warn(`[market] ${this.meta.venue}: trying the same key again in ${Math.round(delay / 1000)} s`);
    const { generation, source, creds } = this;
    this.retryTimer = setTimeout(() => {
      if (generation === this.generation) this.use(source, creds);
    }, delay);
  }

  stop() {
    this.generation++;
    clearTimeout(this.retryTimer);
    this.feed?.stop();
  }

  ready() {
    return STREAM_INTERVALS.every((i) => this.candles.get(i).length >= MIN_CANDLES);
  }

  setConnected(value) {
    if (this.connected === value) return;
    this.connected = value;
    this.emit('status', value);
  }

  replace(interval, list) {
    this.candles.set(interval, list.slice(-config.history));
  }

  // `closed` comes from sources that say when a candle is final (Binance). For
  // the others, the previous candle is final once a newer one appears.
  apply(interval, candle, closed) {
    const list = this.candles.get(interval);
    if (!list) return;
    const last = list[list.length - 1];
    if (last && candle.t < last.t) {
      // A late correction to a candle that already closed.
      for (let i = list.length - 2; i >= Math.max(0, list.length - 6); i--) if (list[i].t === candle.t) list[i] = candle;
      return;
    }
    const isNew = !last || candle.t > last.t;
    if (isNew) {
      list.push(candle);
      if (list.length > config.history + 200) list.splice(0, list.length - config.history);
    } else list[list.length - 1] = candle;
    this.emit('tick', interval, candle);
    if (closed === true) this.emit('close', interval, candle);
    else if (closed === undefined && isNew && last) this.emit('close', interval, last);
  }

  get(interval) {
    return this.candles.get(interval) || [];
  }

  // How many candles of this timeframe have closed (the last one may be forming).
  closedCount(interval) {
    const list = this.get(interval);
    if (!list.length) return 0;
    const last = list[list.length - 1];
    return last.t + INTERVAL_MS[interval] <= Date.now() ? list.length : list.length - 1;
  }
}

// What the AI Bot reads its prices through: its own feed (the AI Bot key) once
// that has loaded, otherwise the chart's (the Chart & Signal key). Events and
// the few properties the bot uses are passed on from whichever is in use.
export class MarketView extends EventEmitter {
  constructor(market) {
    super();
    this.target = null;
    this.relay = {};
    this.set(market);
  }

  set(market) {
    if (this.target === market) return;
    if (this.target) for (const [ev, fn] of Object.entries(this.relay)) this.target.off(ev, fn);
    this.target = market;
    this.relay = {};
    for (const ev of ['quote', 'status', 'reset', 'tick', 'close']) {
      this.relay[ev] = (...args) => this.emit(ev, ...args);
      market.on(ev, this.relay[ev]);
    }
    this.emit('reset');
  }

  get source() { return this.target.source; }
  get connected() { return this.target.connected; }
  get feed() { return this.target.feed; }
  get meta() { return this.target.meta; }
  get error() { return this.target.error; }
  ready() { return this.target.ready(); }
  get(interval) { return this.target.get(interval); }
  closedCount(interval) { return this.target.closedCount(interval); }
}
