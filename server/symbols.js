// The products on the Chart & Signal pages. Gold is the main `market` (the AI
// Bot and auto trade use it and nothing here changes it). Each other product
// gets its own Exness price feed on the Chart & Signal key and its own signal
// engine, for the chart, the signals and Telegram only. ETH, silver and EUR/USD
// were added and then removed again at the trader's request (26 Nov 2026).

import { EventEmitter } from 'node:events';
import { Market } from './market.js';
import { SignalService } from './signals.js';
import { CmeHours, cmeClockOpen } from './session.js';
import { INTERVALS, stats } from '../shared/engine.js';

export const GOLD = 'XAUUSD';

// BTC and NAS100 trade Supply/Demand zones (shared/supplydemand.js), not the gold
// indicator engine: in the Dec 2026 backtest the gold engine lost on BTC (15m −61R)
// and Supply/Demand won on both (BTC 15m with the trend filter, BTC 1h, NAS100 1h).
// 5m added 3 Dec 2026 at the owner's request, for zero-spread accounts: before costs BTC 5m
// with the trend filter made +59R in a year (1 of 13 months lost) and NAS100 5m +20.5R in
// 60 days, but with a normal spread BTC 5m loses (−209R at $15 a trade).
const SD_BTC = { '5m': { trend: true, confirm: 'strong' }, '15m': { trend: true }, '1h': { trend: false } };
const SD_NAS = { '5m': { trend: false }, '1h': { trend: false } };

// digits: decimals shown. lot: the smallest order on Exness. contract: units in
// one lot (Exness conditions, 26 Nov 2026). `value` below is the dollars that
// one smallest lot makes or loses when the price moves by 1.00.
// NAS100: Exness gives no index prices to the API, so its prices come from
// Hyperliquid's Nasdaq-100 market (lot and contract are Exness USTEC's), and its
// signals count only while the real Nasdaq futures trade (`session: 'cme'`).
export const SYMBOLS = [
  { id: 'XAUUSD', glyph: 'XAU', digits: 2, lot: 0.01, contract: 100, name: { km: 'មាស', en: 'Gold' } },
  { id: 'BTCUSD', glyph: '₿', digits: 2, lot: 0.01, contract: 1, name: { km: 'Bitcoin', en: 'Bitcoin' }, sd: SD_BTC },
  { id: 'NAS100', glyph: 'NQ', digits: 1, lot: 0.05, contract: 1, name: { km: 'Nasdaq 100', en: 'Nasdaq 100' }, source: 'hyperliquid', coin: 'xyz:XYZ100', venue: 'Hyperliquid', session: 'cme', sd: SD_NAS },
].map((s) => ({ ...s, value: +(s.lot * s.contract).toFixed(6) }));
export const SYMBOL_IDS = SYMBOLS.map((s) => s.id);
export const symbolMeta = (id) => SYMBOLS.find((s) => s.id === id) ?? null;

// The extra feeds poll candles less often than gold (ticks keep the price live);
// every feed shares one key's request budget.
const EXTRA_POLL_MS = 8000;
const NO_KEY = { code: 'no_key', message: 'Needs the Exness Chart & Signal key (Settings)' };

export class SymbolHub extends EventEmitter {
  constructor({ gold, goldSignals }) {
    super();
    this.entries = new Map([[GOLD, { meta: symbolMeta(GOLD), market: gold, signals: goldSignals }]]);
    this.generation = 0;
    this.cme = new CmeHours(); // started by use(), so tests stay offline
    for (const meta of SYMBOLS.filter((s) => s.id !== GOLD)) {
      const market = new Market({ feedOpts: { pollMs: EXTRA_POLL_MS } });
      market.error = meta.source === 'hyperliquid' ? null : NO_KEY; // Hyperliquid needs no key
      const signals = new SignalService(market, { sd: meta.sd ?? null });
      market.on('tick', (interval, candle) => this.emit('tick', meta.id, interval, candle));
      market.on('close', (interval) => {
        if (INTERVALS.includes(interval)) signals.check(interval);
        this.emit('close', meta.id, interval);
      });
      // New candles (a load or a reload): record the trades already there so only new ones raise alerts.
      market.on('reset', () => {
        signals.reset();
        if (market.ready()) signals.checkAll();
        this.emit('reset', meta.id);
      });
      signals.on('event', (event) => {
        // NAS100: nothing from the hours the real market is shut, and no new signal while it is.
        if (meta.session && (!this.cme.open(event.trade.time) || (event.type === 'new' && !this.cme.open()))) return;
        this.emit('signal', { ...event, symbol: meta.id });
      });
      this.entries.set(meta.id, { meta, market, signals });
    }
    // Open trades can hit TP or SL in the middle of a candle.
    this.timer = setInterval(() => {
      for (const { market, signals } of this.extras()) if (market.connected && market.ready()) signals.checkAll();
    }, 5000);
    this.timer.unref?.();
  }

  extras() {
    return [...this.entries.values()].filter((e) => e.meta.id !== GOLD);
  }

  get(id) {
    return this.entries.get(String(id ?? '').toUpperCase()) ?? null;
  }

  // Load the extra products with the Chart & Signal key, one after another so
  // the history requests do not all hit Exness at once. Without a key (prices
  // from Binance) they stay empty. Never throws.
  async use(creds) {
    const gen = ++this.generation;
    if (!this.cmeStarted) {
      this.cmeStarted = true;
      this.cme.start();
    }
    for (const e of this.extras()) {
      const { meta, market } = e;
      if (gen !== this.generation) return;
      // Hyperliquid needs no key: load it once, it keeps itself connected.
      if (meta.source === 'hyperliquid') {
        if (!e.started) {
          e.started = true;
          await market.use('hyperliquid', { coin: meta.coin, symbol: meta.id });
          if (market.ready()) console.log(`[symbols] ${meta.id}: history loaded`);
        }
        continue;
      }
      if (!creds) {
        market.stop();
        market.error = NO_KEY;
        market.setConnected(false);
        continue;
      }
      await market.use('exness', { ...creds, instrument: meta.id });
      if (market.ready()) console.log(`[symbols] ${meta.id}: history loaded`);
    }
  }

  stop() {
    this.generation++;
    clearInterval(this.timer);
    this.cme.stop();
    for (const { market } of this.extras()) market.stop();
  }

  // Is this product's real market trading now (always, except NAS100 outside Nasdaq hours)?
  isOpen(meta) {
    return meta.session ? this.cme.open() : true;
  }

  // A trade counts unless it opened while its real market was shut.
  keep(meta) {
    return meta.session ? (t) => cmeClockOpen(t.time) : () => true;
  }

  // The chart page for one product: as the engine sees it, without the trades of
  // closed hours, and waiting while the real market is shut.
  state(id, interval) {
    const { meta, signals } = this.get(id);
    const s = signals.state(interval);
    if (!meta.session) return s;
    const keep = this.keep(meta);
    const trades = s.trades.filter(keep);
    const open = this.isOpen(meta);
    return {
      ...s,
      trades,
      history: s.history.filter(keep),
      active: s.active && keep(s.active) ? s.active : null,
      stats: { ...s.stats, ...stats(trades) },
      side: open ? s.side : 'WAIT',
      setupSide: open ? s.setupSide : 'WAIT',
      closed: !open,
    };
  }

  // Each product for the switcher: live price, change of the day, running signals.
  summary(telegramOn = [GOLD]) {
    return SYMBOLS.map((meta) => {
      const { market, signals } = this.entries.get(meta.id);
      const ready = market.ready();
      const st = ready ? signals.marketStats() : null;
      return {
        ...meta,
        ready,
        connected: market.connected,
        error: ready ? null : market.error,
        price: st?.price ?? null,
        change: st?.change ?? null,
        changePct: st?.changePct ?? null,
        running: ready ? signals.overview().running.filter(this.keep(meta)).length : 0,
        telegram: telegramOn.includes(meta.id),
        closed: !this.isOpen(meta),
      };
    });
  }

  // The Signals page for several products at once. Every trade carries its
  // product; ids of the extra products are prefixed so they never clash with
  // gold's (auto trade results are keyed by gold's ids).
  overview(ids = SYMBOL_IDS) {
    const running = [];
    const history = [];
    const markets = {};
    const statsBy = {};
    const everything = [];
    const tag = (id, t) => ({ ...t, symbol: id, id: id === GOLD ? t.id : `${id}-${t.id}` });
    const byTf = (trades) => Object.fromEntries([['all', stats(trades)], ...INTERVALS.map((tf) => [tf, stats(trades.filter((t) => t.interval === tf))])]);
    for (const id of ids) {
      const e = this.entries.get(id);
      if (!e?.market.ready()) continue;
      const o = e.signals.overview();
      const keep = this.keep(e.meta);
      running.push(...o.running.filter(keep).map((t) => tag(id, t)));
      history.push(...o.history.filter(keep).map((t) => tag(id, t)));
      markets[id] = o.market;
      const trades = e.signals.allTrades().filter(keep);
      everything.push(...trades);
      statsBy[id] = byTf(trades);
    }
    statsBy.ALL = byTf(everything);
    running.sort((a, b) => b.time - a.time);
    history.sort((a, b) => (b.exitTime ?? b.time) - (a.exitTime ?? a.time));
    return { running, history, stats: statsBy.ALL, statsBy, markets, symbols: ids.filter((id) => markets[id]) };
  }
}
