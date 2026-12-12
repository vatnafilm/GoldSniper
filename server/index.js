import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config, ROOT } from './config.js';
import { Market, MarketView, SOURCES } from './market.js';
import { ExnessClient, ExnessError, parsePrivateKey } from './exness.js';
import { OrderFlow } from './orderflow.js';
import { Footprint } from './footprint.js';
import { VenueFeed } from './venues.js';
import { analyze as liquidity, dayProfile, DepthWatch, keyLevels, M1Feed, m1Candles } from './liquidity.js';
import { kzTag } from './killzone.js';
import { SizeFlow } from './sizeflow.js';
import { REVIEW_REASONS, Setups } from './setups.js';
import { SignalService } from './signals.js';
import { DSignals } from './dsignals.js';
import { GOLD, SYMBOL_IDS, SymbolHub, symbolMeta } from './symbols.js';
import { store } from './store.js';
import { CHAT_RE, TOKEN_RE, creds, formatAuto, formatBot, formatEvent, formatTds, getBot, publicStatus, recentChats, sendTelegram, wantsSignal } from './telegram.js';
import { Bot, DemoBroker } from './bot.js';
import { SIG_TFS, SignalTrader } from './signaltrade.js';
import { MemberBots } from './memberbots.js';
import { Notices } from './notices.js';
import { TdsSignals, TDS_SIGNAL } from './tdssignal.js';
import { applyStrategy, loadStrategy, mountAdmin } from './admin.js';
import { Journal, fromEngine, fromTds } from './journal.js';
import { News } from './news.js';
import { Auth, authRoutes, guard } from './auth.js';
import { Members } from './members.js';
import { AiError, analyze, cached, claudeKey } from './ai.js';
import { NewsDesk, preText } from './newsdesk.js';
import { GOLD_TP, INTERVALS, INTERVAL_MS, PARAMS } from '../shared/engine.js';
import { dayRanges, detectSideway } from '../shared/sideway.js';
import { moonPro } from '../shared/moonpro.js';

// Two Exness keys, one per part of the site:
//   Chart & Signal key  the chart's prices and signals, and auto trade orders (`market`)
//   AI Bot key          the AI Bot's orders and its own prices (`botFeed`)
// Without an AI Bot key the bot reads the chart's prices and orders through the Chart & Signal key.
const market = new Market();
const botFeed = new Market();
const botMarket = new MarketView(market);
// Gold 5m: the stop is at least $8 (owner's choice, 30 Nov 2026; backtest +50R vs +38R).
// Quiet hours (no new gold signal) start off; the Owner turns them on in the admin.
const signals = new SignalService(market, { minRisk: { '5m': 8 }, tp: GOLD_TP });
// BTC, ETH, silver and EUR/USD for the Chart & Signal pages (gold stays `market`).
const hub = new SymbolHub({ gold: market, goldSignals: signals });
const flow = new OrderFlow();
const footprint = new Footprint(); // chart only: the signals do not use it
const depth = new DepthWatch({ restBase: config.restBase, symbol: config.symbol, step: 0.1, minQty: 75, mult: 5 }); // Order Flow page: big resting orders (walls like BTrader Lab: one $0.10 level ≥ 75 oz and ≥ 5x the usual)
const btcDepth = new DepthWatch({ restBase: config.restBase, symbol: 'BTCUSDT', minQty: 20, step: 5, heatStep: 5, mult: 3 });
const btcM1 = new M1Feed({ restBase: config.restBase, symbol: 'BTCUSDT', days: 8 }); // Order Flow page: BTC volume and CVD (8 days: the Terminal scrolls back a week)
const venueFeed = new VenueFeed({ binanceWs: config.wsBase }); // Order Flow: BTC from Binance, Bybit, OKX and Coinbase, today only
const goldVenues = new VenueFeed({ binanceWs: config.wsBase, market: 'XAU' }); // Order Flow: gold from Binance, Bybit and OKX, today only
const btcFlow = new SizeFlow('BTCUSDT', 0.3); // Big vs Small for BTC: 0.3 BTC is about the dollars of 5 oz of gold

// Big vs Small: what big (>= 5 oz) and small traders did in the 2 hours before a
// gold signal. Shown next to the signal for the trader's own reading; it never
// blocks one. Each signal's label and result are kept to see if it really helps.
const BS_FILE = path.join(config.dataDir, 'bigsmall.json');
const BS_WINDOW = 2 * 3600000;
let bsLog = {};
try {
  bsLog = JSON.parse(fs.readFileSync(BS_FILE, 'utf8'));
} catch { /* first start */ }
const bsSave = () => {
  try {
    fs.writeFileSync(BS_FILE, JSON.stringify(bsLog));
  } catch (err) {
    console.warn('[bigsmall] save:', err.message);
  }
};
const BS_FEEDS = { [GOLD]: footprint, BTCUSD: btcFlow };
const bsKey = (symbol, id) => (symbol === GOLD ? id : `${symbol}:${id}`);
function bsOf(trade, symbol = GOLD) {
  const feed = BS_FEEDS[symbol];
  if (!feed) return null;
  const f = feed.bigSmall(trade.time - BS_WINDOW, trade.time);
  if (f.minutes < 60) return null; // not enough trades seen
  const d = trade.dir;
  const tag = d * f.big > 0 && d * f.small < 0 ? 'clear' : d * f.big < 0 ? 'against' : 'none';
  return { tag, big: f.big, small: f.small };
}
// A new signal gets its Big vs Small label (for the page and Telegram); its result is kept later.
function bsRecord(event, symbol) {
  if (!BS_FEEDS[symbol]) return;
  const key = bsKey(symbol, event.trade.id);
  if (event.type === 'new') {
    const bs = bsOf(event.trade, symbol);
    if (!bs) return;
    event.trade.bigSmall = bs;
    bsLog[key] = { ...bs, symbol, tf: event.trade.interval, time: event.trade.time };
    bsSave();
  } else if (['tp2', 'sl', 'be'].includes(event.type) && bsLog[key] && !bsLog[key].res) {
    bsLog[key].res = event.type;
    bsSave();
  }
}
function bsStats(symbol = GOLD) {
  const out = { clear: { n: 0, done: 0, won: 0 }, against: { n: 0, done: 0, won: 0 }, none: { n: 0, done: 0, won: 0 } };
  for (const r of Object.values(bsLog)) {
    if ((r.symbol ?? GOLD) !== symbol) continue;
    const g = out[r.tag];
    if (!g) continue;
    g.n++;
    if (r.res) {
      g.done++;
      if (r.res !== 'sl') g.won++;
    }
  }
  return out;
}
const setups = new Setups(botMarket, flow); // the bot's one-minute history
const news = new News();
const bot = new Bot({ market: botMarket, setups, news });
// Top-down Sweep signals on the gold 5m chart: separate from the chart's own signals.
const tds = new TdsSignals({ history: () => bot.history(), file: path.join(config.dataDir, 'tdssignals.json') });
// Journal: every closed gold signal, kept for good (the engine forgets old candles).
const journal = new Journal(path.join(config.dataDir, 'journal.json'));
// Strategy D: its 100-trade paper test always runs; gold 5m and 15m signals follow it when the admin picks it.
const dsig = new DSignals({
  history: () => bot.history(),
  file: path.join(config.dataDir, 'strategyd.json'),
  kz: () => signals.kz,
  oldTrades: () => ['5m', '15m'].flatMap((tf) => (market.ready() ? signals.sim(tf).trades : [])),
});
// Owner's strategy settings from the web admin (data/admin-strategy.json).
applyStrategy(loadStrategy(path.join(config.dataDir, 'admin-strategy.json')), { tds, signals, base: TDS_SIGNAL, hub, dsig });
function journalSync() {
  try {
    const recs = [];
    if (market.ready()) for (const t of signals.allTrades()) if (t.done) recs.push(fromEngine(t));
    for (const t of tds.s.trades) if (t.done) recs.push(fromTds(t));
    // Older closed signals the event log still remembers (the engine's window is short on 5m).
    if (!journalSync.seeded) {
      journalSync.seeded = true;
      for (const e of store.events()) if ((e.symbol ?? GOLD) === GOLD && e.trade?.done && e.trade.res) recs.push(fromEngine(e.trade));
    }
    const n = journal.addAll(recs);
    if (n) console.log(`[journal] +${n} closed signals`);
  } catch (err) {
    console.warn('[journal]', err.message);
  }
}
setInterval(journalSync, 60000);
setTimeout(journalSync, 20000);
// Auto trade for the chart's signals, on the Chart & Signal key's account.
const auto = new SignalTrader({ market, broker: new DemoBroker(() => (market.source === 'exness' ? market.feed?.client : null)) });
// BTC and NAS100 get their own auto trade (own settings, file and price feed).
const pairMarket = (id) => hub.get(id).market;
const autos = {
  [GOLD]: auto,
  BTCUSD: new SignalTrader({ symbol: 'BTCUSD', file: 'signaltrade-btcusd.json', market: pairMarket('BTCUSD'), broker: new DemoBroker(() => (pairMarket('BTCUSD').source === 'exness' ? pairMarket('BTCUSD').feed?.client : null)) }),
  // NAS100: prices from Hyperliquid, orders on Exness USTEC (stop and target placed after the fill).
  NAS100: new SignalTrader({ symbol: 'NAS100', file: 'signaltrade-nas100.json', market: pairMarket('NAS100'), broker: new DemoBroker(() => {
    const c = market.source === 'exness' ? market.feed?.client : null;
    return c ? Object.create(c, { instrument: { value: 'USTEC' } }) : null;
  }, { afterFill: true }) }),
};
const autoOf = (sym) => autos[String(sym ?? GOLD).toUpperCase()] ?? null;
const app = express();

// ---- one server only ----
// Two copies running at once would both trade, both write the same files and
// both poll Exness. The first copy records itself in data/server.lock; a copy
// started while that one is alive runs nothing and sends every page to it.
const LOCK = path.join(config.dataDir, 'server.lock');
async function runningCopy() {
  try {
    const lock = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    if (lock.pid === process.pid || !Number.isInteger(lock.port)) return null;
    const res = await fetch(`http://127.0.0.1:${lock.port}/api/instance`, { signal: AbortSignal.timeout(2000) });
    const info = await res.json();
    return info.app === 'goldsignal' && info.pid === lock.pid ? lock : null;
  } catch {
    return null; // no lock, or its owner is gone
  }
}
const primary = await runningCopy();
if (primary) {
  app.use((req, res) => res.redirect(307, `http://localhost:${primary.port}${req.originalUrl}`));
}
app.get('/api/instance', (req, res) => {
  res.json({ app: 'goldsignal', pid: process.pid });
});

app.use(express.json({ limit: '20kb' }));

// ---- login ----
// On this computer the site opens as before. From anywhere else (a tunnel, a
// proxy) every page and every API call needs the password first.
const auth = new Auth();
const members = new Members();
// Each member's own Auto bot on their own Exness account (started with the rest, below).
// The member's bell (approved mockup #5): notices from the bot, signals, news, plan and the owner.
const notices = new Notices({ members });
const mbots = new MemberBots({ members, market, gateway: () => exnessCreds().gateway, notify: (uid, type, d, key) => notices.add(type, d, { uid, key }) });
app.use(guard(auth, members));
authRoutes(app, auth, path.join(ROOT, 'public/login.html'), members);

// ---- price source ----
function exnessCreds() {
  const s = store.settings();
  return { apiKey: s.exnessKey, privateKey: s.exnessPrivate, gateway: s.exnessGateway, account: s.exnessAccount, instrument: s.exnessInstrument || 'XAUUSD' };
}
const exnessConfigured = (c = exnessCreds()) => Boolean(c.apiKey && c.privateKey && c.gateway && c.account);

// What the browser may know about the Exness settings. Never the private key.
function exnessPublic() {
  const c = exnessCreds();
  return { configured: exnessConfigured(c), keyHint: c.apiKey ? `…${c.apiKey.slice(-4)}` : '', hasPrivate: Boolean(c.privateKey), gateway: c.gateway, account: c.account, instrument: c.instrument };
}

function sourceInfo() {
  return { source: market.source, ...market.meta, ready: market.ready(), connected: market.connected, error: market.error };
}

const useSource = (source) => {
  const creds = source === 'exness' ? exnessCreds() : null;
  const gold = market.use(source, creds ?? undefined);
  gold.then(() => hub.use(creds)); // the other products load after gold, in the background
  return gold;
};

// ---- the AI Bot key ----
// The AI Bot's own Exness key: its orders and its prices. Without one, the bot
// uses the Chart & Signal key for both.
function tradeCreds() {
  const s = store.settings();
  const m = exnessCreds();
  return { apiKey: s.tradeKey, privateKey: s.tradePrivate, account: s.tradeAccount, gateway: m.gateway || 'https://api.exness-api.com', instrument: s.tradeInstrument || m.instrument };
}
const tradeConfigured = (c = tradeCreds()) => Boolean(c.apiKey && c.privateKey && c.account);

// What the browser may know: never a key.
function tradePublic() {
  const c = tradeCreds();
  const own = tradeConfigured(c);
  const m = exnessCreds();
  return {
    own, // a key of its own for orders
    linked: own || exnessConfigured(m), // orders can go somewhere
    keyHint: own ? `…${c.apiKey.slice(-4)}` : m.apiKey ? `…${m.apiKey.slice(-4)}` : '',
    account: own ? c.account : m.account,
    ready: own ? Boolean(bot.trade.client) : market.source === 'exness',
    prices: botMarket.target === botFeed ? 'own' : 'chart', // where the bot's prices come from now
  };
}

// The bot's prices follow its key: its own feed once loaded, else the chart's.
botFeed.on('reset', () => {
  if (botFeed.ready() && tradeConfigured()) botMarket.set(botFeed);
});
function useBotFeed(on) {
  if (on && tradeConfigured()) botFeed.use('exness', tradeCreds());
  else {
    botMarket.set(market);
    botFeed.stop();
  }
}

// Connect with the saved trading key. A network failure is tried again a minute later.
async function connectTrade() {
  const c = tradeCreds();
  if (!tradeConfigured(c)) return;
  try {
    const client = new ExnessClient(c);
    await client.discover();
    if (tradeConfigured() && tradeCreds().apiKey === c.apiKey) {
      bot.trade = { wanted: true, client };
      bot.acctId = c.account;
      useBotFeed(true);
      // The account (cent or not, balance) for the page right after a restart.
      try {
        bot.account = { ...(await bot.broker.check(true)), ...(bot.account ?? {}) };
        const st = await bot.broker.state();
        Object.assign(bot.account, { balance: st.balance, equity: st.equity });
      } catch (err) {
        console.warn('[bot] account info:', err.message);
      }
    }
  } catch (err) {
    console.warn('[bot] trading account:', err.message);
    setTimeout(connectTrade, 60000);
  }
}

// kind 'trade': Auto trade and AI Bot messages, to their own chat when one is set.
// `symbol`: a signal of that product goes to its own topic when one is set.
async function telegramSay(text, kind, symbol) {
  const s = store.settings();
  if (!s.telegram || !creds()) return;
  const to = kind === 'trade' ? s.telegramTradeChatId : symbol ? s.tgTopics?.[symbol] : '';
  const sent = await sendTelegram(text, to || undefined);
  if (!sent.ok) console.warn('[telegram]', sent.error);
}

// ---- live stream to browsers (Server-Sent Events) ----
const clients = new Set();
const memberClients = new WeakSet(); // members' browsers: no news of the owner's bot or Auto trade
const OWNER_EVENTS = new Set(['bot', 'auto']);
function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) if (!OWNER_EVENTS.has(event) || !memberClients.has(res)) res.write(frame);
}

const dirty = new Map();
market.on('tick', (interval, candle) => {
  dirty.set(interval, candle);
});
// The other products: one message per half second with every candle that moved.
const xdirty = new Map();
hub.on('tick', (symbol, interval, candle) => {
  xdirty.set(`${symbol}|${interval}`, { symbol, interval, candle });
});
setInterval(() => {
  for (const [interval, candle] of dirty) broadcast('tick', { symbol: GOLD, interval, candle });
  dirty.clear();
  if (xdirty.size) broadcast('xticks', [...xdirty.values()]);
  xdirty.clear();
}, 500);
setInterval(() => broadcast('ping', {}), 20000);

market.on('status', (connected) => broadcast('status', { connected }));
// The candles were replaced (source switched, or its history just arrived).
market.on('reset', () => {
  signals.reset();
  if (market.ready()) signals.checkAll(); // record existing trades so only new ones raise alerts
  broadcast('source', sourceInfo());
});
market.on('close', (interval) => {
  if (INTERVALS.includes(interval)) signals.check(interval);
  broadcast('close', { symbol: GOLD, interval });
});
hub.on('close', (symbol, interval) => broadcast('xclose', { symbol, interval }));
hub.on('reset', (symbol) => broadcast('xclose', { symbol, interval: null }));

// Signals of the other products: the page, the log and Telegram (never auto trade or AI).
hub.on('signal', async (event) => {
  bsRecord(event, event.symbol);
  store.addEvent(event);
  broadcast('xsignal', event);
  const meta = symbolMeta(event.symbol);
  console.log(`[signal] ${event.symbol} ${event.type} ${event.trade.side} ${event.trade.interval} @ ${event.trade.entry.toFixed(meta.digits)}`);
  autoOf(event.symbol)?.onSignal(event).catch((err) => console.warn(`[auto ${event.symbol}]`, err.message));
  if (wantsSignal(event)) await telegramSay(formatEvent(event, event.symbol, meta.digits), 'signal', event.symbol);
});
// Open trades can hit TP or SL in the middle of a candle.
setInterval(() => market.connected && market.ready() && signals.checkAll(), 5000);

signals.on('event', async (event) => {
  event.symbol = GOLD;
  bsRecord(event, GOLD);
  store.addEvent(event);
  broadcast('signal', event);
  console.log(`[signal] ${event.type} ${event.trade.side} ${event.trade.interval} @ ${event.trade.entry.toFixed(2)}`);
  auto.onSignal(event).catch((err) => console.warn('[auto]', err.message));
  mbots.onSignal(event);
  try { notices.onSignal(event); } catch (err) { console.warn('[notices]', err.message); }
  if (wantsSignal(event)) await telegramSay(withKz(formatEvent(event, market.meta.symbol), event), 'signal', GOLD);
  if (config.aiAuto && event.type === 'new') {
    analyze({ interval: event.trade.interval, market, signals })
      .then((analysis) => broadcast('ai', analysis))
      .catch((err) => console.warn('[ai]', err.message));
  }
});

// A new gold signal's message gets the kill zone it came in (admin: Kill zone, tag on).
function withKz(text, event) {
  if (event.type !== 'new') return text;
  const tag = kzTag(signals.kz, event.trade.time ?? Date.now());
  return tag ? `${text}\n${tag}` : text;
}

// Top-down Sweep: the page and the Telegram group. Never an order.
setInterval(() => {
  try {
    tds.check();
  } catch (err) {
    console.warn('[tds]', err.message);
  }
}, 5000);
// Strategy D: once per new minute; when it is the chosen rule its trades reach the site at once.
setInterval(() => {
  try {
    const ev = dsig.check();
    if (ev.length && signals.alt && market.connected && market.ready()) signals.checkAll();
  } catch (err) {
    console.warn('[strategy d]', err.message);
  }
}, 5000);
tds.on('event', async (event) => {
  broadcast('tds', event);
  const t = event.trade;
  console.log(`[tds] ${event.type} ${t.side} @ ${t.entry.toFixed(2)}${t.done ? ` -> ${t.exit.toFixed(2)} (${t.r.toFixed(2)}R)` : ''}`);
  const s = store.settings();
  if (s.tgTds === false) return;
  if (event.type === 'new' ? s.tgNew === false : s.tgHits === false) return;
  await telegramSay(withKz(formatTds(event, market.meta.symbol), event), 'signal', GOLD);
});

// Auto trades of the chart's signals.
for (const [sym, tr] of Object.entries(autos)) tr.on('event', (event) => {
  broadcast('auto', { ...event, symbol: sym });
  if (event.type === 'error') console.warn(`[auto ${sym}] stopped: ${event.error.code} ${event.error.message}`);
  else if (event.trade) console.log(`[auto ${sym}] ${event.type} ${event.trade.interval} ${event.trade.dir > 0 ? 'BUY' : 'SELL'}${event.type === 'exit' ? ` ${event.trade.reason} ${event.trade.usd.toFixed(2)}` : ''}`);
  if (['enter', 'exit', 'be'].includes(event.type) && store.settings().tgAuto !== false) telegramSay(formatAuto(event, sym === GOLD ? market.meta.symbol : sym), 'trade');
});
// NAS100 prices come from Hyperliquid, which sends candles, not bid/ask: its paper trades use the last price.
pairMarket('NAS100').on('tick', (interval, c) => {
  if (Number.isFinite(c?.c)) autos.NAS100.onQuote({ bid: c.c, ask: c.c, t: Date.now() });
});
// Top-down Sweep signals can be auto traded too (gold), as their own "timeframe".
tds.on('event', (event) => {
  if (event.type === 'new') auto.onSignal({ type: 'new', trade: { ...event.trade, interval: 'tds' } }).catch((err) => console.warn('[auto]', err.message));
});

// The scalping bot: paper fills, or real orders on a demo account only.
bot.on('event', (event) => {
  broadcast('bot', event);
  if (['enter', 'exit'].includes(event.type) && store.settings().tgBot === true) telegramSay(formatBot(event, market.meta.symbol), 'trade');
  if (event.type === 'error') console.warn(`[bot] stopped: ${event.error.code} ${event.error.message}`);
  else if (event.type === 'be') console.log(`[bot] stop moved to ${event.trade.stop.toFixed(2)}${event.trade.beVirtual ? ' (held by the bot: the broker refused it)' : ''}`);
  else if (event.type === 'resume') console.log('[bot] demo account checked again: demo orders continue');
  else console.log(`[bot] ${event.trade.mode} ${event.type} ${event.trade.dir > 0 ? 'BUY' : 'SELL'} @ ${event.trade.entry.toFixed(2)}${event.type === 'exit' ? ` -> ${event.trade.exit.toFixed(2)} (${event.trade.r.toFixed(2)}R)` : ''}`);
});

// ---- API ----
const validInterval = (req, res) => {
  const interval = String(req.query.interval || req.body?.interval || '15m');
  if (!INTERVALS.includes(interval)) {
    res.status(400).json({ error: 'bad_interval' });
    return null;
  }
  return interval;
};

// Until the price source has delivered its history there is nothing to analyse.
const ready = (res) => {
  if (market.ready()) return true;
  res.status(503).json({ error: 'no_data', source: sourceInfo() });
  return false;
};

app.get('/api/config', (req, res) => {
  // A member sees the market settings only: no keys, Telegram or AI model (owner's internals).
  if (req.member) return res.json({ intervals: INTERVALS, params: PARAMS, aiEnabled: false, member: true, source: { source: market.source, symbol: market.meta.symbol, venue: market.meta.venue, ready: market.ready(), connected: market.connected }, telegram: { configured: false, prefs: {}, topics: {} }, exness: {} });
  res.json({
    intervals: INTERVALS,
    params: PARAMS,
    aiEnabled: Boolean(claudeKey()),
    aiModel: config.aiModel,
    telegram: publicStatus(),
    source: sourceInfo(),
    exness: exnessPublic(),
  });
});

// ?symbol= picks the product (gold when left out). Answers the request itself
// when the product is unknown or has no prices yet.
function product(req, res) {
  const id = String(req.query.symbol || GOLD).toUpperCase();
  const e = hub.get(id);
  if (!e) {
    res.status(400).json({ error: 'bad_symbol' });
    return null;
  }
  if (id === GOLD) return ready(res) ? e : null;
  if (e.market.ready()) return e;
  res.status(503).json({ error: 'no_data', symbol: id, source: { symbol: id, venue: e.meta.venue ?? 'Exness', error: e.market.error } });
  return null;
}

app.get('/api/klines', (req, res) => {
  const interval = validInterval(req, res);
  const e = interval && product(req, res);
  if (e) res.json({ interval, symbol: e.meta.id, candles: e.market.get(interval) });
});

app.get('/api/state', (req, res) => {
  const interval = validInterval(req, res);
  const e = interval && product(req, res);
  if (!e) return;
  const gold = e.meta.id === GOLD;
  const st = gold ? e.signals.state(interval) : hub.state(e.meta.id, interval);
  const feed = BS_FEEDS[e.meta.id];
  if (feed) {
    const now = Date.now();
    const sym = e.meta.id;
    st.bigSmall = { now: feed.bigSmall(now - BS_WINDOW, now), active: st.active ? (bsLog[bsKey(sym, st.active.id)] ?? bsOf(st.active, sym)) : null, stats: bsStats(sym), big: sym === GOLD ? '5 oz' : '0.3 BTC' };
  }
  if (gold && interval === '5m') st.tds = tds.view();
  st.sideway = sidewayView(e, gold);
  res.json({ ...st, symbol: e.meta.id, ai: gold ? cached(interval, market.source) : null });
});

// Sideway panel on the Signal page: shown only, signals are not changed. Buyers % for gold
// comes from Binance taker volume inside the sideway box (since the box started).
const SW_TF = '1h';
function sidewayView(e, gold) {
  const interval = SW_TF; // one big timeframe for every chart timeframe (user, 2026-12-08)
  try {
    const sw = detectSideway(e.market.get(interval), e.market.closedCount(interval));
    Object.assign(sw, dayRanges(e.market.get('1h')));
    sw.buyers = null;
    sw.tf = interval;
    const m = gold && sw.on && flow.ready ? flow.m1 : null;
    if (m?.t.length) {
      let lo = 0, hi = m.t.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (m.t[mid] < sw.since) lo = mid + 1; else hi = mid; }
      let v = 0, b = 0;
      for (let i = lo; i < m.t.length; i++) { v += m.v[i]; b += m.b[i]; }
      if (v > 0) sw.buyers = Math.round((b / v) * 1000) / 10;
    }
    return sw;
  } catch {
    return null;
  }
}

// The products for the switcher: price, change of the day, running signals, Telegram on or off.
const tgSymbols = () => store.settings().tgSymbols ?? [GOLD];
app.get('/api/symbols', (req, res) => res.json({ symbols: hub.summary(tgSymbols()) }));

// Telegram signals per product. Only an on/off switch, so a signed-in phone may change it.
app.post('/api/symbols/telegram', (req, res) => {
  const id = String(req.body?.symbol ?? '').toUpperCase();
  if (!SYMBOL_IDS.includes(id) || typeof req.body?.on !== 'boolean') return res.status(400).json({ error: 'bad_request' });
  const on = new Set(tgSymbols());
  if (req.body.on) on.add(id);
  else on.delete(id);
  store.update({ tgSymbols: SYMBOL_IDS.filter((x) => on.has(x)) });
  res.json({ symbols: hub.summary(tgSymbols()) });
});

// Delta, CVD and volume-profile levels (real volume from Binance) for the chart.
app.get('/api/flow', (req, res) => {
  const interval = validInterval(req, res);
  if (!interval) return;
  // Real volume from Binance exists for gold only.
  if (String(req.query.symbol || GOLD).toUpperCase() !== GOLD) return res.status(404).json({ error: 'no_flow', message: 'Order flow is for gold only' });
  if (!ready(res)) return;
  if (!flow.ready) return res.status(503).json({ error: 'no_flow', message: flow.error || 'Volume data is still loading' });
  res.json({ interval, venue: 'Binance Futures', shifted: market.source !== 'binance', ...flow.chartData(market.get(interval), INTERVAL_MS[interval], market.source !== 'binance') });
});

// ---- Gold candles from the Exness minutes the bot keeps (setups.ex) ----
// Gold 3m chart: built from the Exness one-minute candles the bot keeps (setups.ex).
const M3 = 180000;
function gold3m(count = 3000) {
  const ex = setups.ex;
  if (!ex?.t?.length) return [];
  const out = [];
  let cur = null;
  for (let i = Math.max(0, ex.t.length - count * 3 - 3); i < ex.t.length; i++) {
    const t = Math.floor(ex.t[i] / M3) * M3;
    if (!cur || cur.t !== t) { cur = { t, o: ex.o[i], h: ex.h[i], l: ex.l[i], c: ex.c[i], v: ex.v[i] }; out.push(cur); }
    else { cur.h = Math.max(cur.h, ex.h[i]); cur.l = Math.min(cur.l, ex.l[i]); cur.c = ex.c[i]; cur.v += ex.v[i]; }
  }
  return out.slice(-count);
}
function gold1m(count) {
  const ex = setups.ex;
  if (!ex?.t?.length) return [];
  const out = [];
  for (let i = Math.max(0, ex.t.length - count); i < ex.t.length; i++) out.push({ t: ex.t[i], o: ex.o[i], h: ex.h[i], l: ex.l[i], c: ex.c[i] });
  return out;
}

// ---- SMC Pro 1.0 (MOON SMC 2.0 & 3.0, rebuilt step by step with the owner 2026-12-09; display only, gold) ----
// shared/moonpro.js: 1 structure BOS / iBOS / FT with Data Transfer, 2 Supply & Demand (Candle / Range /
// Pivot / Fractal, Strong / Weak, LDD, Fresh / Mitigated), 3 liquidity sweeps + BCC / RUN, 4 the course's
// entry model SC1 / SC2 / SC3 graded ❖ Strong / ◆ Normal by the HTF, 5 the dashboard card. Closed candles only.
const SMC_TF = { '1m': 60000, '3m': M3, '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000 };
const SMC_FRAMES = { // [MTF, HTF] per chart timeframe
  '1m': ['15m', '4h'], '3m': ['15m', '4h'], '5m': ['15m', '4h'],
  '15m': ['4h', '1d'], '1h': ['4h', '1d'], '4h': ['4h', '1d'],
};
const SMC_SIG_TF = new Set(['1m', '3m', '15m']); // the course's LTFs
const smcCache = new Map();
app.get('/api/smcpro', (req, res) => {
  const interval = String(req.query.interval || '15m');
  if (!SMC_TF[interval]) return res.status(400).json({ error: 'bad_interval' });
  if (String(req.query.symbol || GOLD).toUpperCase() !== GOLD) return res.status(404).json({ error: 'gold_only' });
  if (!ready(res)) return;
  const zoneType = ['Candle', 'Fractal', 'Pivot', 'Range'].includes(req.query.zone) ? req.query.zone : 'Candle';
  const maxZones = Math.max(1, Math.min(12, Number(req.query.max) || 6));
  const sc1 = req.query.sc1 !== '0', strongOnly = req.query.strong === '1';
  const key = `${interval}|${zoneType}|${maxZones}|${sc1}|${strongOnly}`;
  const hit = smcCache.get(key);
  if (hit && Date.now() - hit.at < 20000) return res.json(hit.data);
  try {
    const tfMs = SMC_TF[interval];
    const candles = interval === '1m' ? gold1m(6000) : interval === '3m' ? gold3m(3000) : market.get(interval).slice(-3000);
    const [mI, hI] = SMC_FRAMES[interval];
    const msOf = (i) => INTERVAL_MS[i] ?? 86400000;
    const now = Date.now();
    const closed = (list, ms) => list.filter((x) => x.t + ms <= now);
    const pI = mI === interval ? hI : mI; // the chart's parent: its BOS = the parent's iBOS (Data Transfer)
    const sigOn = SMC_SIG_TF.has(interval);
    const r = moonPro({
      L: closed(candles, tfMs), lMs: tfMs,
      P: closed(market.get(pI), msOf(pI)), pMs: msOf(pI),
      M: closed(market.get(mI), msOf(mI)).slice(-3000), mMs: msOf(mI),
      H: closed(market.get(hI), msOf(hI)), hMs: msOf(hI),
      isMtf: interval === '15m' || interval === '4h', signals: sigOn,
      opt: { zoneType, maxZones, sc1, strongOnly },
    });
    const from = candles.length ? candles[Math.max(0, candles.length - 600)].t : 0;
    const data = {
      interval, mtf: mI, htf: hI, signalsOn: sigOn, zoneType, sc1, strongOnly,
      events: r.events.filter((e) => e.t1 >= from),
      live: r.live, zones: r.zones,
      sweeps: r.sweeps.filter((x) => x.t >= from), marks: r.marks.filter((x) => x.t >= from),
      signals: r.signals.filter((x) => (x.endT ?? Infinity) >= from),
      dashboard: r.dashboard,
    };
    smcCache.set(key, { at: Date.now(), data });
    if (smcCache.size > 40) smcCache.delete(smcCache.keys().next().value);
    res.json(data);
  } catch (err) {
    console.warn('[smcpro]', err.message);
    res.status(500).json({ error: 'smc_failed' });
  }
});

// Price gap between the chart's venue and Binance, per candle start time.
function venueGap(interval) {
  if (market.source === 'binance') return () => 0;
  const close = new Map(market.get(interval).map((c) => [c.t, c.c]));
  const list = market.get(interval);
  const last = list[list.length - 1];
  let fallback = 0;
  return (t, binanceClose) => {
    const v = close.get(t);
    if (v != null && binanceClose != null) return (fallback = v - binanceClose);
    return fallback || (last && binanceClose != null ? last.c - binanceClose : 0);
  };
}
const FP_STEP = { '5m': 0.5, '15m': 1, '1h': 2, '4h': 5 };
const NICE_STEPS = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10];

// Footprint (bought and sold at each price) for the chart. Gold only, about three days back.
app.get('/api/footprint', (req, res) => {
  const interval = validInterval(req, res);
  if (!interval) return;
  if (String(req.query.symbol || GOLD).toUpperCase() !== GOLD) return res.status(404).json({ error: 'no_flow', message: 'Footprint is for gold only' });
  const tfMs = INTERVAL_MS[interval];
  const to = Number(req.query.to) || Date.now();
  const count = Math.max(10, Math.min(500, Number(req.query.count) || 300));
  const step = NICE_STEPS.includes(Number(req.query.step)) ? Number(req.query.step) : FP_STEP[interval];
  res.json({ interval, step, venue: 'Binance Futures', ready: footprint.ready, candles: footprint.candles(tfMs, to, count, step, venueGap(interval)) });
});

// Order Flow page: stop zones, hunts, a test setup, big trades, CVD and resting
// orders. Gold only (real volume comes from Binance XAUUSDT). Estimates, not stop data.
const LQ_COUNT = { '5m': 288, '15m': 288, '1h': 240, '4h': 180 };
// The Terminal's "now" box: who is winning in the last few minutes, polled every 2 seconds.
app.get('/api/flow/live', (req, res) => {
  const sym = String(req.query.symbol || GOLD).toUpperCase();
  const win = req.query.win === 'day' ? 'day' : Number(req.query.win) || 300;
  const sel = req.query.venues ? String(req.query.venues).split(',') : null;
  if (sym === 'BTCUSD') return res.json(venueFeed.book.live({ sel, win, m1: btcM1.ready ? btcM1.m1 : null }));
  if (sym !== GOLD) return res.status(404).json({ error: 'no_flow' });
  res.json(goldVenues.book.live({ sel, win, m1: flow.ready ? flow.m1 : null }));
});

// The Terminal's older candles (owner, 2026-12-09: "Chart delta back to one week"). With past=1 the
// reply also carries the candles from 7 days ago up to the first candle of the usual window, with
// their delta, so the chart can scroll back a week. The chart's own analysis (zones, hunts, accels…)
// keeps its usual window. `cols`: one-minute columns (t, o, h, l, c), grouped into tfMs candles.
const PAST_MS = 7 * 86400000;
function aggCols(cols, tfMs, from, to, gap = 0) {
  const out = [];
  if (!cols?.t?.length || !(to > from)) return out;
  let lo = 0, hi = cols.t.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cols.t[m] < from) lo = m + 1; else hi = m; }
  const r = (x) => Math.round((x + gap) * 100) / 100;
  let cur = null;
  for (let i = lo; i < cols.t.length && cols.t[i] < to; i++) {
    const t = Math.floor(cols.t[i] / tfMs) * tfMs;
    if (!cur || cur.t !== t) { cur = { t, o: r(cols.o[i]), h: r(cols.h[i]), l: r(cols.l[i]), c: r(cols.c[i]) }; out.push(cur); }
    else { cur.h = Math.max(cur.h, r(cols.h[i])); cur.l = Math.min(cur.l, r(cols.l[i])); cur.c = r(cols.c[i]); }
  }
  return out;
}
function pastPart({ req, candles, tfMs, cols, gap, book, m1 }) {
  if (!req.query.past || !candles.length || tfMs > 3600000) return null;
  const from = Math.floor((Date.now() - PAST_MS) / tfMs) * tfMs;
  const older = aggCols(cols, tfMs, from, candles[0].t, gap);
  const sel = req.query.venues ? String(req.query.venues).split(',') : null;
  const on = book.ids.filter((v) => !sel || sel.includes(v));
  return { candles: older, delta: book.deltas({ on, candles: older, tfMs, m1 }) };
}

app.get('/api/liquidity', (req, res) => {
  // M1 is built from the Binance minutes (moved onto the chart's prices); the rest are the chart's own candles.
  const m1Tf = req.query.interval === '1m';
  const m3Tf = req.query.interval === '3m'; // gold only: Exness minutes, for SMC Pro 1.0 (2026-12-09)
  const interval = m1Tf ? '1m' : m3Tf ? '3m' : validInterval(req, res);
  if (!interval) return;
  const sym = String(req.query.symbol || GOLD).toUpperCase();
  if (m3Tf && sym !== GOLD) return res.status(400).json({ error: 'bad_interval' });
  const tfMs = m1Tf ? 60000 : m3Tf ? M3 : INTERVAL_MS[interval];
  const count = m1Tf ? 360 : m3Tf ? 480 : LQ_COUNT[interval] ?? 288;
  const lastGap = (candles, m1) => (m1?.t.length && candles.length ? candles[candles.length - 1].c - m1.c[m1.c.length - 1] : 0);
  if (sym === 'BTCUSD') {
    // Exness prices when they are there, else Binance's own candles.
    const e = hub.get('BTCUSD');
    const m1 = btcM1.ready ? btcM1.m1 : null;
    const exness5 = e?.market.ready() ? e.market.get('5m') : null;
    const exness = !m1Tf && exness5 ? e.market.get(interval).slice(-count) : null;
    const gap = exness5?.length ? lastGap(exness5, m1) : 0;
    const candles = exness?.length ? exness : m1 ? (m1Tf ? m1Candles(m1, count, gap) : btcM1.candles(tfMs, count)) : [];
    if (!candles.length) return res.status(503).json({ error: 'no_data', message: btcM1.error || 'BTC data is still loading' });
    const bigMinutes = [...btcFlow.size.entries()].map(([t, v]) => [t, v[3], v[2]]);
    return res.json({ interval, symbol: 'BTCUSD', unit: 'BTC', big: '0.3 BTC', venue: exness?.length ? 'Exness' : 'Binance Futures', volume: Boolean(m1), candles, ...liquidity({ candles, tfMs, m1, gap, bigMinutes, walls: btcDepth.list(), minBig: 3 }), levels: keyLevels(m1, { gap, step: 10 }), vp: dayProfile(m1, { gap, step: 10 }), mv: venueFeed.book.summary({ sel: req.query.venues ? String(req.query.venues).split(',') : null, candles, tfMs, m1, gap }), heat: req.query.heat ? btcDepth.heatmap({ candles, tfMs, gap }) : req.query.book ? { step: btcDepth.heatStep, gap, cols: [], book: btcDepth.liveBook(gap) } : null, depthError: btcDepth.error , past: pastPart({ req, candles, tfMs, cols: m1, gap, book: venueFeed.book, m1 }) });
  }
  if (sym !== GOLD) return res.status(404).json({ error: 'no_flow', message: 'Order flow is for gold and BTC' });
  if (!ready(res)) return;
  const m1 = flow.ready ? flow.m1 : null;
  const gap = market.source !== 'binance' ? lastGap(market.get('5m'), m1) : 0;
  if (m1Tf && !m1) return res.status(503).json({ error: 'no_flow', message: flow.error || 'Minute data is still loading' });
  const candles = m1Tf ? m1Candles(m1, count, gap) : m3Tf ? gold3m(count) : market.get(interval).slice(-count);
  const bigMinutes = [...footprint.size.entries()].map(([t, v]) => [t, v[3], v[2]]);
  res.json({ interval, symbol: GOLD, unit: 'XAU', big: '5 oz', venue: 'Binance Futures', volume: Boolean(m1), candles, ...liquidity({ candles, tfMs, m1, gap, bigMinutes, walls: depth.list() }), levels: keyLevels(m1, { gap, step: 0.5 }), vp: dayProfile(m1, { gap, step: 0.5 }), mv: goldVenues.book.summary({ sel: req.query.venues ? String(req.query.venues).split(',') : null, candles, tfMs, m1, gap }), heat: req.query.heat ? depth.heatmap({ candles, tfMs, gap }) : req.query.book ? { step: depth.heatStep, gap, cols: [], book: depth.liveBook(gap) } : null, depthError: depth.error , past: pastPart({ req, candles, tfMs, cols: m1Tf || (!m3Tf && market.source === 'binance') ? m1 : setups.ex, gap: m1Tf ? gap : 0, book: goldVenues.book, m1 }) });
});

// Fixed range volume profile between two times, from the minutes of real Binance volume.
app.get('/api/profile', (req, res) => {
  if (String(req.query.symbol || GOLD).toUpperCase() !== GOLD) return res.status(404).json({ error: 'no_flow', message: 'Volume profile is for gold only' });
  if (!flow.ready) return res.status(503).json({ error: 'no_flow', message: flow.error || 'Volume data is still loading' });
  const a = Number(req.query.from);
  const b = Number(req.query.to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return res.status(400).json({ error: 'bad_range' });
  const from = Math.min(a, b);
  const to = Math.max(a, b);
  const m = flow.m1;
  let lo = Infinity, hi = -Infinity, i0 = -1, i1 = -1;
  for (let i = 0; i < m.t.length; i++) {
    if (m.t[i] < from) continue;
    if (m.t[i] > to) break;
    if (i0 < 0) i0 = i;
    i1 = i;
    lo = Math.min(lo, m.l[i]);
    hi = Math.max(hi, m.h[i]);
  }
  if (i0 < 0) return res.status(404).json({ error: 'empty', message: 'No volume data in this range' });
  const rows = Math.max(12, Math.min(120, Number(req.query.rows) || 48));
  const step = NICE_STEPS.find((x) => (hi - lo) / x <= rows) ?? 10;
  const bins = new Map();
  for (let i = i0; i <= i1; i++) {
    const l = Math.floor(m.l[i] / step);
    const h = Math.floor(m.h[i] / step);
    const n = h - l + 1;
    for (let k = l; k <= h; k++) {
      const c = bins.get(k) ?? [0, 0];
      c[0] += (m.v[i] - m.b[i]) / n;
      c[1] += m.b[i] / n;
      bins.set(k, c);
    }
  }
  // Move the levels onto the chart's prices with the gap at the end of the range.
  const tf = INTERVAL_MS['5m'];
  const gap = venueGap('5m')(Math.floor(m.t[i1] / tf) * tf, m.c[i1]);
  const levels = [...bins.entries()].sort((x, y) => x[0] - y[0]).map(([k, [sell, buy]]) => [Math.round((k * step + gap) * 100) / 100, Math.round(sell * 1000) / 1000, Math.round(buy * 1000) / 1000]);
  let poc = 0;
  levels.forEach((x, i) => { if (x[1] + x[2] > levels[poc][1] + levels[poc][2]) poc = i; });
  const total = levels.reduce((sum, x) => sum + x[1] + x[2], 0);
  let lo2 = poc, hi2 = poc, acc = levels[poc][1] + levels[poc][2];
  while (acc < total * 0.7 && (lo2 > 0 || hi2 < levels.length - 1)) {
    const up = hi2 < levels.length - 1 ? levels[hi2 + 1][1] + levels[hi2 + 1][2] : -1;
    const dn = lo2 > 0 ? levels[lo2 - 1][1] + levels[lo2 - 1][2] : -1;
    if (up >= dn) acc += levels[++hi2][1] + levels[hi2][2];
    else acc += levels[--lo2][1] + levels[lo2][2];
  }
  res.json({ from, to, step, venue: 'Binance Futures', levels, poc: levels[poc][0] + step / 2, val: levels[lo2][0], vah: levels[hi2][0] + step, volume: Math.round(total) });
});

app.get('/api/stream', (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.write(`event: status\ndata: ${JSON.stringify({ connected: market.connected })}\n\n`);
  res.write(`event: source\ndata: ${JSON.stringify(sourceInfo())}\n\n`);
  clients.add(res);
  if (req.member) memberClients.add(res);
  req.on('close', () => clients.delete(res));
});

app.post('/api/ai/analyze', async (req, res) => {
  const interval = validInterval(req, res);
  if (!interval || !ready(res)) return;
  try {
    res.json(await analyze({ interval, market, signals }));
  } catch (err) {
    if (err instanceof AiError) return res.status(err.code === 'no_key' ? 400 : 502).json({ error: err.code, message: err.message });
    console.error('[ai]', err);
    res.status(500).json({ error: 'server_error', message: 'Unexpected error' });
  }
});

// ?symbol=ALL (or one product): every product with prices. Without it, gold
// only as before (a page loaded before this change keeps working).
app.get('/api/signals', (req, res) => {
  const want = req.query.symbol ? String(req.query.symbol).toUpperCase() : null;
  if (!want) {
    if (ready(res)) res.json({ ...signals.overview(), auto: req.member ? {} : auto.bySignal() });
    return;
  }
  if (want !== 'ALL' && !SYMBOL_IDS.includes(want)) return res.status(400).json({ error: 'bad_symbol' });
  const o = hub.overview(want === 'ALL' ? SYMBOL_IDS : [want]);
  res.json({ ...o, market: o.markets[GOLD] ?? null, connected: market.connected, auto: req.member ? {} : want === 'ALL' || want === GOLD ? auto.bySignal() : autoOf(want)?.bySignal() ?? {} });
});

// Everything the home page shows, in one answer.
app.get('/api/home', (req, res) => {
  const ok = market.ready();
  res.json({
    now: Date.now(),
    source: sourceInfo(),
    market: ok ? signals.marketStats() : null,
    spark: ok ? market.get('5m').slice(-144).map((c) => c.c) : [],
    signals: ok ? INTERVALS.map((tf) => {
      const s = signals.state(tf);
      return { interval: tf, side: s.side, setupSide: s.setupSide, confidence: s.confidence, score: s.score };
    }) : [],
    // A member: no owner's bot, no news pause, no data source (internals stay with the owner).
    ...(req.member ? { source: undefined, news: memberNews() } : { bot: bot.home(), news: news.view() }),
  });
});

// The news a member's Home may show: the red events and the headlines, nothing about the bot.
function memberNews() {
  const v = news.view();
  const ev = (e) => e && { t: e.t, title: e.title, currency: e.currency, impact: e.impact, done: e.done ?? undefined };
  return { events: v.events.map(ev), next: ev(v.next), headlines: v.headlines };
}

// Journal page: closed gold signals in dollars (0.01 lot) and the ones still open.
app.get('/api/journal', (req, res) => {
  journalSync();
  const open = [];
  if (market.ready()) for (const t of signals.allTrades()) if (!t.done) open.push(fromEngine(t));
  const a = tds.active();
  if (a) open.push(fromTds(a));
  const last = market.ready() ? market.get('5m').at(-1) : null;
  res.json({ trades: journal.list, open, price: last?.c ?? null, now: Date.now() });
});

app.get('/api/tds', (req, res) => {
  res.json(tds.view());
});

app.get('/api/bot', (req, res) => {
  res.json(bot.view());
});

// Starting and stopping the bot. Like the settings routes, these are only reachable on this computer.
const botAction = (run) => async (req, res) => {
  try {
    res.json(await run(req.body ?? {}));
  } catch (err) {
    if (err instanceof ExnessError) return res.status(400).json({ error: err.code, message: err.message });
    console.error('[bot]', err);
    res.status(500).json({ error: 'server_error', message: 'Unexpected error' });
  }
};
app.get('/api/bot/account', (req, res) => {
  res.json(tradePublic());
});

// Save a trading key: a demo account, or a real one (real orders need Real mode, typed REAL, with its caps).
app.post('/api/bot/account', botAction(async (body) => {
  const typed = (k) => String(body[k] ?? '').trim();
  const c = { ...tradeCreds(), apiKey: typed('apiKey'), privateKey: typed('privateKey'), account: typed('account'), instrument: exnessCreds().instrument };
  if (!/^[\w.~-]{8,200}$/.test(c.apiKey)) throw new ExnessError('bad_key', 'API key format');
  parsePrivateKey(c.privateKey);
  if (!/^\d{3,20}$/.test(c.account)) throw new ExnessError('bad_account', 'Account number');
  if (bot.s.running || bot.s.position || bot.resuming) throw new ExnessError('bot_busy', 'Stop the bot and close its position first');
  let client = new ExnessClient(c);
  await client.discover();
  const info = await client.accountInfo();
  // A cent account (money in US cents) names its gold XAUUSDc: its prices and orders use that.
  let inst = '';
  if (/^US[C¢]$/i.test(String(info?.settings?.currency ?? '')) || /cent/i.test(String(info?.account_type ?? ''))) {
    const name = /c$/.test(c.instrument) ? c.instrument : `${c.instrument}c`;
    try {
      await client.conditions(name);
      inst = name;
      client = new ExnessClient({ ...c, instrument: name });
      await client.discover();
    } catch { /* no cent name on this account: keep the plain one */ }
  }
  // Trades made before accounts were recorded belong to the account in use until now.
  if (bot.s.legacyAccount === undefined) bot.s.legacyAccount = tradeCreds().account || exnessCreds().account || null;
  bot.setTrade({ wanted: true, client });
  bot.acctId = c.account;
  store.update({ tradeKey: c.apiKey, tradePrivate: c.privateKey, tradeAccount: c.account, tradeInstrument: inst });
  useBotFeed(true);
  try {
    // The balance for the page right away (the bot refreshes it while it runs).
    bot.account = { ...(await bot.broker.check(true)) };
    const st = await bot.broker.state();
    Object.assign(bot.account, { balance: st.balance, equity: st.equity });
  } catch { /* shown once the bot runs */ }
  console.log('[bot] trading account connected');
  return { account: tradePublic(), bot: bot.view() };
}));

// Forget the trading key: orders go through the price key again.
app.delete('/api/bot/account', botAction(async () => {
  bot.setTrade({ wanted: false, client: null });
  bot.acctId = exnessCreds().account || null;
  store.update({ tradeKey: '', tradePrivate: '', tradeAccount: '', tradeInstrument: '' });
  useBotFeed(false);
  return { account: tradePublic(), bot: bot.view() };
}));

app.post('/api/bot/start', botAction((body) => bot.startBot(String(body.mode ?? ''), body.confirm)));
app.post('/api/bot/real', botAction(async (body) => bot.setReal(body)));

// ---- auto trade of the chart's signals ----
// The Chart & Signal key: the chart's prices and auto trade orders.
const autoKey = () => {
  const p = exnessPublic();
  return { configured: p.configured, ready: market.source === 'exness' && Boolean(market.feed?.client), account: p.account, keyHint: p.keyHint };
};
// Gold at the top (as before), and every pair under `pairs`. `cent`: the account is a
// cent account, so the page shows lots the way MT5 does (1.00 cent lot = 0.01 lot).
const autoView = () => {
  const pairs = Object.fromEntries(Object.entries(autos).map(([k, t]) => [k, t.view()]));
  const cent = Object.values(pairs).some((v) => v.cent === true || v.account?.cent === true);
  return { ...pairs[GOLD], pairs, cent, key: autoKey() };
};
const pickAuto = (body) => {
  const t = autoOf(body?.symbol);
  if (!t) throw new ExnessError('bad_symbol', 'Unknown pair');
  return t;
};
app.get('/api/auto', (req, res) => res.json(autoView()));
mountAdmin(app, {
  root: ROOT, dataDir: config.dataDir, autos, tds, signals, journal, tdsBase: TDS_SIGNAL, autoKey, dsig,
  minutes: () => bot.setups?.ex,
  hub,
  settings: () => store.settings(),
  saveSettings: (patch) => store.update(patch),
  say: (text) => telegramSay(text, 'trade'),
  system: (started) => ({
    upMin: Math.round((Date.now() - started) / 60000),
    gold: { source: market.source, connected: market.connected },
    pairs: Object.fromEntries(hub.extras().map((e) => [e.meta.id, { connected: e.market.connected, open: hub.isOpen(e.meta) }])),
    telegram: Boolean(creds()),
    memMb: Math.round(process.memoryUsage().rss / 1048576),
    errors: Object.entries(autos).filter(([, t]) => t.error).map(([k, t]) => ({ pair: k, ...t.error })),
  }),
});
app.post('/api/auto/settings', botAction(async (body) => {
  pickAuto(body).setSettings(body);
  return autoView();
}));
app.post('/api/auto/start', botAction(async (body) => {
  await pickAuto(body).startTrading(String(body.mode ?? ''), body.confirm);
  return autoView();
}));
app.post('/api/auto/stop', botAction(async (body) => {
  await pickAuto(body).stopTrading({ close: body.close === true });
  return autoView();
}));

app.post('/api/bot/strategy', botAction(async (body) => bot.setStrategy(String(body.id ?? ''))));
app.post('/api/bot/dca', botAction(async (body) => bot.setDca(body)));
app.post('/api/bot/t1m', botAction(async (body) => bot.setT1m(body)));
app.post('/api/bot/b5m', botAction(async (body) => bot.setB5m(body)));
app.post('/api/bot/tds', botAction(async (body) => bot.setTds(body)));
app.post('/api/bot/stop', botAction((body) => bot.stopBot({ close: body.close === true })));
app.post('/api/bot/exits', botAction((body) => bot.setExits(body)));
app.post('/api/bot/hours', botAction((body) => bot.setHours(body)));

// ---- Strategy 2 review ----
app.get('/api/setups', (req, res) => {
  const list = setups.list();
  if (!list) return res.status(503).json({ error: 'no_data', message: 'One-minute candles are still loading' });
  res.json(list);
});

app.get('/api/setups/candles', (req, res) => {
  const from = Number(req.query.from);
  const to = Number(req.query.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return res.status(400).json({ error: 'bad_range' });
  const candles = setups.candles(from, to);
  if (!candles) return res.status(503).json({ error: 'no_data' });
  res.json({ candles });
});

// The trader's verdict on one setup: would they take it, and if not, why.
app.post('/api/setups/review', (req, res) => {
  const { id, vote } = req.body ?? {};
  if (typeof id !== 'string' || !/^[BS]2?-\d{10,16}-\d{10,16}-\d{10,16}$/.test(id)) return res.status(400).json({ error: 'bad_id' });
  if (vote !== 'up' && vote !== 'down' && vote !== null) return res.status(400).json({ error: 'bad_vote' });
  const reasons = Array.isArray(req.body.reasons) ? req.body.reasons.filter((r) => REVIEW_REASONS.includes(r)) : [];
  const note = typeof req.body.note === 'string' ? req.body.note.slice(0, 300) : '';
  store.setReview(id, vote ? { vote, reasons: vote === 'down' ? reasons : [], note, at: Date.now() } : null);
  res.json({ ok: true, review: store.reviews()[id] ?? null });
});

// ---- settings ----
// These routes change where alerts are sent and where prices come from. The server listens on 127.0.0.1
// only; put a login in front of them before exposing this app to a network.
app.post('/api/settings', (req, res) => {
  if (typeof req.body?.telegram === 'boolean') store.update({ telegram: req.body.telegram });
  res.json(publicStatus());
});

app.post('/api/telegram', async (req, res) => {
  const token = String(req.body?.token ?? '').trim();
  const chatId = String(req.body?.chatId ?? '').trim();
  const patch = {};
  if (token) {
    if (!TOKEN_RE.test(token)) return res.status(400).json({ error: 'bad_token' });
    const bot = await getBot(token);
    if (!bot.ok) return res.status(400).json({ error: bot.error, message: bot.message });
    patch.telegramToken = token;
    patch.telegramBot = bot.result.username || '';
  }
  if (chatId) {
    if (!CHAT_RE.test(chatId)) return res.status(400).json({ error: 'bad_chat' });
    patch.telegramChatId = chatId;
  }
  if (!token && !chatId) return res.status(400).json({ error: 'empty' });
  store.update(patch);
  res.json(publicStatus());
});

// What goes to Telegram: signals of which timeframes, and which kinds of message.
app.post('/api/telegram/prefs', (req, res) => {
  const b = req.body ?? {};
  const patch = {};
  if (b.tfs !== undefined) {
    if (!Array.isArray(b.tfs) || b.tfs.some((x) => !SIG_TFS.includes(x))) return res.status(400).json({ error: 'bad_prefs' });
    patch.tgTfs = SIG_TFS.filter((x) => b.tfs.includes(x));
  }
  for (const [k, key] of [['new', 'tgNew'], ['hits', 'tgHits'], ['auto', 'tgAuto'], ['bot', 'tgBot']]) if (typeof b[k] === 'boolean') patch[key] = b[k];
  if (b.topics !== undefined) {
    const t = b.topics;
    if (!t || typeof t !== 'object' || Object.entries(t).some(([k, v]) => !SYMBOL_IDS.includes(k) || (v !== '' && !CHAT_RE.test(String(v))))) return res.status(400).json({ error: 'bad_prefs' });
    patch.tgTopics = Object.fromEntries(SYMBOL_IDS.map((k) => [k, String(t[k] ?? '')]));
  }
  store.update(patch);
  res.json(publicStatus());
});

app.delete('/api/telegram', (req, res) => {
  store.update({ telegramToken: '', telegramChatId: '', telegramBot: '' });
  res.json(publicStatus());
});

app.post('/api/telegram/chats', async (req, res) => {
  const typed = String(req.body?.token ?? '').trim();
  const token = typed || store.settings().telegramToken || config.telegramToken;
  if (!token || !TOKEN_RE.test(token)) return res.status(400).json({ error: 'bad_token' });
  const found = await recentChats(token);
  if (!found.ok) return res.status(400).json({ error: found.error, message: found.message });
  res.json({ chats: found.chats });
});

app.post('/api/telegram/test', async (req, res) => {
  const sent = await sendTelegram(`✅ <b>GoldSniper</b>\nTelegram ភ្ជាប់បានជោគជ័យ · Telegram is connected (${market.meta.symbol})`);
  res.status(sent.ok ? 200 : 400).json(sent);
});

// Choose where prices come from.
app.post('/api/source', (req, res) => {
  const source = String(req.body?.source ?? '');
  if (!SOURCES.includes(source)) return res.status(400).json({ error: 'bad_source' });
  if (source === 'exness' && !exnessConfigured()) return res.status(400).json({ error: 'not_configured' });
  store.update({ source });
  useSource(source); // loads in the background; browsers hear about it on the stream
  res.json(sourceInfo());
});

// Save the Exness API settings, but only after they have fetched a real candle.
app.post('/api/exness', async (req, res) => {
  const typed = (k) => String(req.body?.[k] ?? '').trim();
  const old = exnessCreds();
  const c = {
    apiKey: typed('apiKey') || old.apiKey,
    privateKey: typed('privateKey') || old.privateKey,
    gateway: typed('gateway') || old.gateway,
    account: typed('account') || old.account,
    instrument: typed('instrument') || old.instrument,
  };
  try {
    if (!/^[\w.~-]{8,200}$/.test(c.apiKey)) throw new ExnessError('bad_key', 'API key format');
    parsePrivateKey(c.privateKey);
    if (!c.gateway) throw new ExnessError('no_gateway', 'The gateway address is empty');
    let url;
    try {
      // Accept what people paste: a bare host, or a host with a path after it.
      const text = c.gateway.split(/\s+/)[0];
      url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      throw new ExnessError('bad_gateway', 'Gateway address');
    }
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local) throw new ExnessError('bad_gateway', 'The gateway must use https');
    c.gateway = url.origin;
    if (!/^\d{3,20}$/.test(c.account)) throw new ExnessError('bad_account', 'Account number');
    if (!/^[A-Za-z0-9._-]{1,11}$/.test(c.instrument)) throw new ExnessError('bad_instrument', 'Instrument name');

    const client = new ExnessClient(c);
    await client.discover();
    const sample = await client.candles('5m', 2);
    if (!sample.length) throw new ExnessError('no_candles', `Exness returned no candles for ${c.instrument}`);

    store.update({ exnessKey: c.apiKey, exnessPrivate: c.privateKey, exnessGateway: c.gateway, exnessAccount: c.account, exnessInstrument: c.instrument });
    if (market.source === 'exness') useSource('exness');
    res.json({ exness: exnessPublic(), source: sourceInfo(), price: sample.at(-1).c });
  } catch (err) {
    if (err instanceof ExnessError) return res.status(400).json({ error: err.code, message: err.message });
    console.error('[exness]', err);
    res.status(500).json({ error: 'server_error', message: 'Unexpected error' });
  }
});

app.delete('/api/exness', (req, res) => {
  store.update({ exnessKey: '', exnessPrivate: '', exnessGateway: '', exnessAccount: '', exnessInstrument: 'XAUUSD', source: 'binance' });
  if (market.source === 'exness') useSource('binance');
  res.json({ exness: exnessPublic(), source: sourceInfo() });
});

// ---- static files ----
app.get('/vendor/lightweight-charts.js', (req, res) => {
  res.sendFile(path.join(ROOT, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js'));
});
app.use('/shared', express.static(path.join(ROOT, 'shared')));
app.use(express.static(path.join(ROOT, 'public')));

// ---- start ----
// ---------- NEWS page (2026-12-04) ----------
// Our own gold market data for the AI: trend, levels, zones and order flow from Binance, Bybit and OKX.
function goldSnapshot() {
  if (!market.ready()) return null;
  const tfMs = INTERVAL_MS['15m'];
  const m1 = flow.ready ? flow.m1 : null;
  const c5 = market.get('5m');
  const gap = market.source !== 'binance' && m1?.t?.length && c5.length ? c5[c5.length - 1].c - m1.c[m1.c.length - 1] : 0;
  const candles = market.get('15m').slice(-200);
  const bigMinutes = [...footprint.size.entries()].map(([t, v]) => [t, v[3], v[2]]);
  const lq = liquidity({ candles, tfMs, m1, gap, bigMinutes, walls: depth.list() });
  let mv = null;
  try { mv = goldVenues.book.summary({ sel: null, candles, tfMs, m1, gap }); } catch { /* venues not ready */ }
  const tr = (tf) => { const s = signals.state(tf); return { side: s.side, confidence: s.confidence }; };
  const vp = m1 ? dayProfile(m1, { gap, step: 0.5 }) : null;
  return {
    price: c5[c5.length - 1]?.c ?? null,
    trend: { '15m': tr('15m'), '1h': tr('1h'), '4h': tr('4h') },
    key_levels: m1 ? keyLevels(m1, { gap, step: 0.5 }).filter((x) => x.kind !== 'session').map((x) => ({ name: x.label, price: x.p })) : [],
    volume_profile: vp ? { poc: vp.poc, vah: vp.vah, val: vp.val } : null,
    demand_supply: (lq.ds ?? []).map((z) => ({ side: z.side, lo: z.lo, hi: z.hi, buyers_pct: z.buyers })),
    now: lq.now ?? null,
    walls: (lq.walls ?? []).filter((w) => w.live).slice(0, 8).map((w) => ({ side: w.side, price: w.p, size: w.q ?? w.size })),
    venues: mv ? { venues: mv.venues, totals: mv.totals, liquidations: mv.liqTotals, premium: mv.premium } : null,
  };
}

const newsDesk = new NewsDesk({
  news, store,
  price: () => (market.ready() ? market.get('5m').at(-1)?.c ?? null : null),
  m1: () => (flow.ready ? flow.m1 : null),
  snapshot: () => { try { return goldSnapshot(); } catch (err) { return { error: err.message }; } },
  send: (text, to) => sendTelegram(text, to),
  // Gold's change today (UTC day) against yesterday's last close, in %.
  dayChange: () => {
    if (!market.ready()) return null;
    const c = market.get('5m');
    const day0 = Math.floor(Date.now() / 86400000) * 86400000;
    let prev = null;
    for (let i = c.length - 1; i >= 0; i--) if (c[i].t < day0) { prev = c[i].c; break; }
    return prev ? Math.round(((c.at(-1).c - prev) / prev) * 10000) / 100 : null;
  },
});

// The web admin's Users page (2026-12-04): sign-ups to approve, members, expiry. Owner only (guard).
const monthStart = () => { const d = new Date(Date.now() + 7 * 3600000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 7 * 3600000; }; // Cambodia time
app.get('/api/admin/members', (req, res) => res.json({ now: Date.now(), users: members.list(), income: members.income(monthStart()), pay: members.payAdmin() }));
app.post('/api/admin/members/:id', (req, res) => {
  const b = req.body ?? {};
  const r = members.act(String(req.params.id), String(b.action ?? ''), b.days);
  if (r.error) return res.status(r.error === 'not_found' ? 404 : 400).json({ error: r.error, message: r.error });
  if (b.action === 'reject' || b.action === 'block') auth.closeMember(r.user.id); // signed out everywhere
  notices.onMemberAction(r.user, String(b.action));
  res.json({ now: Date.now(), users: members.list(), income: members.income(monthStart()), pay: members.payAdmin() });
});

// Payment (2026-12-04): one plan, a bank QR, and a screenshot of the transfer for the owner to check.
// Images come as raw bytes (not JSON, whose limit is 20 kB) and are checked by their first bytes.
const rawImage = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '4mb' });
const imgType = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const sendImg = (res, file) => {
  if (!file || !fs.existsSync(file)) return res.status(404).json({ error: 'not_found' });
  res.set({ 'cache-control': 'private, no-store', 'content-type': imgType[path.extname(file).slice(1)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' });
  res.sendFile(file);
};
app.get('/api/pay', (req, res) => res.json({ ...members.payInfo(req.member ?? null), status: req.member ? members.view(req.member).status : 'owner' }));
app.get('/api/pay/qr', (req, res) => sendImg(res, members.qrPath()));
app.get('/api/pay/receipt', (req, res) => sendImg(res, req.member ? members.receiptPath(members.lastReceipt(req.member)) : null));
app.post('/api/pay/receipt', rawImage, (req, res) => {
  if (!req.member) return res.status(400).json({ error: 'members_only' });
  if (members.active(req.member) && req.member.expires - Date.now() > 10 * 86400000) return res.status(400).json({ error: 'not_due' });
  const r = members.addReceipt(req.member, req.body);
  if (r.error) return res.status(r.error === 'too_many' ? 429 : 400).json({ error: r.error });
  console.log('[members] payment screenshot received');
  res.json(members.payInfo(req.member));
});
// ---- the member's own Settings (2026-12-08): profile, password, plan, and their own Exness key.
// The key is only tested here (read-only calls: account, balance); no order is sent with it yet.
const onlyMember = (req, res) => (req.member ? false : (res.status(400).json({ error: 'members_only' }), true));
const keyTries = new Map(); // member id -> recent key tests (ms)
function keyLimit(id) {
  const now = Date.now();
  const t = (keyTries.get(id) ?? []).filter((x) => now - x < 600000);
  if (t.length >= 6) return true;
  t.push(now);
  keyTries.set(id, t);
  return false;
}
// Account facts and balance with a member's key. Throws ExnessError when the key does not work.
async function memberKeyInfo(creds) {
  const client = new ExnessClient({ ...creds, gateway: exnessCreds().gateway || 'https://api.exness-api.com', instrument: 'XAUUSD' });
  await client.discover();
  const a = await client.accountInfo();
  const currency = String(a?.settings?.currency ?? '');
  const cent = /^US[C¢]$/i.test(currency) || /cent/i.test(String(a?.account_type ?? ''));
  const snap = await client.snapshot();
  const k = cent ? 100 : 1;
  return { isDemo: a?.is_demo === true, type: String(a?.account_type ?? ''), currency, cent, balance: Number(snap?.account_state?.balance) / k, equity: Number(snap?.account_state?.equity) / k };
}
const keyErr = (res, err) => {
  if (err instanceof ExnessError) return res.status(400).json({ error: err.code });
  console.error('[members] key check', err.message);
  res.status(500).json({ error: 'server_error' });
};
app.get('/api/member', (req, res) => {
  if (onlyMember(req, res)) return;
  res.json(members.account(req.member));
});
app.post('/api/member/profile', (req, res) => {
  if (onlyMember(req, res)) return;
  const nextEx = String(req.body?.exnessId ?? '').trim();
  if (nextEx !== (req.member.exnessId ?? '') && mbots.busy(req.member.id)) return res.status(400).json({ error: 'bot_busy' });
  const r = members.setProfile(req.member, req.body ?? {});
  if (r.error) return res.status(400).json({ error: r.error });
  if (r.moved) console.log('[members] a member changed their Exness account: referral to check again');
  res.json(members.account(req.member));
});
app.post('/api/member/password', (req, res) => {
  if (onlyMember(req, res)) return;
  const ip = auth.clientIp(req);
  if (auth.blocked(ip)) return res.status(429).json({ error: 'too_many' });
  const r = members.setPassword(req.member, req.body?.current, req.body?.password);
  if (r.error) {
    if (r.error === 'wrong_password') auth.fail(ip);
    return res.status(400).json({ error: r.error });
  }
  // Signed out everywhere else; this browser gets a fresh session.
  auth.closeMember(req.member.id);
  res.set('set-cookie', auth.cookie(req, auth.open(req.member.id))).json({ ok: true });
});
app.post('/api/member/key', async (req, res) => {
  if (onlyMember(req, res)) return;
  const u = req.member;
  if (!u.exnessId) return res.status(400).json({ error: 'no_exness' });
  if (!u.referral) return res.status(400).json({ error: 'no_referral' });
  if (req.body?.agree !== true) return res.status(400).json({ error: 'no_agree' });
  if (mbots.busy(u.id)) return res.status(400).json({ error: 'bot_busy' });
  const apiKey = String(req.body?.apiKey ?? '').trim();
  const privateKey = String(req.body?.privateKey ?? '').trim();
  if (!/^[\w.~-]{8,200}$/.test(apiKey)) return res.status(400).json({ error: 'bad_key' });
  try {
    parsePrivateKey(privateKey);
  } catch {
    return res.status(400).json({ error: 'bad_private' });
  }
  if (keyLimit(u.id)) return res.status(429).json({ error: 'too_many' });
  try {
    const info = await memberKeyInfo({ apiKey, privateKey, account: u.exnessId });
    members.setKey(u, { apiKey, privateKey }, info);
    console.log('[members] a member connected their Exness key');
    res.json(members.account(u));
  } catch (err) {
    keyErr(res, err);
  }
});
app.post('/api/member/key/check', async (req, res) => {
  if (onlyMember(req, res)) return;
  const u = req.member;
  if (!u.key) return res.json(members.account(u));
  if (u.key.checked && Date.now() - u.key.checked < 60000) return res.json(members.account(u)); // checked a minute ago
  if (keyLimit(u.id)) return res.json(members.account(u));
  try {
    members.keyChecked(u, await memberKeyInfo(members.keyCreds(u)));
  } catch (err) {
    if (err instanceof ExnessError && (err.code === 'auth' || err.code === 'permission')) members.keyChecked(u, null, err.code);
    else console.error('[members] key check', err.message);
  }
  res.json(members.account(u));
});
app.post('/api/member/key/delete', (req, res) => {
  if (onlyMember(req, res)) return;
  if (mbots.busy(req.member.id)) return res.status(400).json({ error: 'bot_busy' });
  members.clearKey(req.member);
  res.json(members.account(req.member));
});
// ---- the member's own Auto bot (approved mockup 4b, 2026-12-08)
const mbotOf = (req) => mbots.get(req.member.id, Boolean(req.member.key));
const mbotErr = (res, err) => {
  if (err instanceof ExnessError) return res.status(400).json({ error: err.code });
  console.error('[mbot]', err.message);
  res.status(500).json({ error: 'server_error' });
};
app.get('/api/member/bot', (req, res) => {
  if (onlyMember(req, res)) return;
  const b = mbotOf(req);
  res.json(b ? b.memberView() : null);
});
app.post('/api/member/bot/settings', (req, res) => {
  if (onlyMember(req, res)) return;
  const b = mbotOf(req);
  if (!b) return res.status(400).json({ error: 'no_key' });
  try {
    res.json(b.setMember(req.body ?? {}));
  } catch (err) {
    mbotErr(res, err);
  }
});
const botTries = new Map(); // member id -> last start (ms): Exness is asked every time
app.post('/api/member/bot/start', async (req, res) => {
  if (onlyMember(req, res)) return;
  const b = mbotOf(req);
  if (!b) return res.status(400).json({ error: 'no_key' });
  if (Date.now() - (botTries.get(req.member.id) ?? 0) < 10000) return res.status(429).json({ error: 'too_many' });
  botTries.set(req.member.id, Date.now());
  try {
    if (req.body && Object.keys(req.body).length) b.setMember(req.body);
    res.json(await b.startMember());
    console.log(`[mbot] a member started their bot (${b.s.mode})`);
  } catch (err) {
    mbotErr(res, err);
  }
});
app.post('/api/member/bot/stop', async (req, res) => {
  if (onlyMember(req, res)) return;
  const b = mbots.get(req.member.id, false);
  if (!b) return res.json(null);
  try {
    res.json(await b.stopMember());
  } catch (err) {
    mbotErr(res, err);
  }
});
// The bell: the member's notices; reading them. The owner writes messages in the web admin.
app.get('/api/member/notices', (req, res) => {
  if (onlyMember(req, res)) return;
  res.json(notices.view(req.member, req.query.limit));
});
app.post('/api/member/notices/read', (req, res) => {
  if (onlyMember(req, res)) return;
  notices.read(req.member, req.body?.all === true ? 'all' : req.body?.ids);
  res.json(notices.view(req.member, req.body?.limit));
});
app.get('/api/admin/notices', (req, res) => res.json(notices.adminView()));
app.post('/api/admin/notices', (req, res) => {
  const r = notices.adminSend(req.body ?? {});
  if (r.error) return res.status(400).json({ error: r.error, message: r.error });
  res.json(notices.adminView());
});
app.post('/api/admin/notices/:id/delete', (req, res) => {
  const r = notices.adminDelete(req.params.id);
  if (r.error) return res.status(404).json({ error: r.error, message: r.error });
  res.json(notices.adminView());
});
setInterval(() => {
  try { notices.tick(news.events()); } catch (err) { console.warn('[notices]', err.message); }
}, 60000);
process.on('exit', () => { if (notices.timer) try { notices.flush(); } catch { /* best effort */ } }); // a pending write is not lost on restart

// The owner sees every member's bot, and can change none of them.
app.get('/api/admin/mbots', (req, res) => res.json(mbots.adminList()));
app.get('/api/admin/pay', (req, res) => res.json(members.payAdmin()));
app.post('/api/admin/pay', (req, res) => {
  const r = members.setPay(req.body ?? {});
  if (r.error) return res.status(400).json({ error: r.error, message: r.error });
  res.json(r.pay);
});
app.post('/api/admin/pay/qr', rawImage, (req, res) => {
  const r = members.setQr(req.body);
  if (r.error) return res.status(400).json({ error: r.error, message: r.error });
  res.json(r.pay);
});
app.get('/api/admin/receipt/:id', (req, res) => {
  const u = members.get(String(req.params.id));
  sendImg(res, u ? members.receiptPath(members.lastReceipt(u)) : null);
});

// The user page: results only.
app.get('/api/news/page', (req, res) => res.json(newsDesk.page()));

// The web admin: AI keys, the Telegram group and switches for the NEWS jobs.
const KEY_RE = /^[\w.\-]{20,300}$/;
app.get('/api/admin/news', (req, res) => res.json(newsDesk.admin()));
app.post('/api/admin/news', (req, res) => {
  const b = req.body ?? {};
  const patch = {};
  if (b.chatId !== undefined) {
    const v = String(b.chatId).trim();
    if (v && !CHAT_RE.test(v)) return res.status(400).json({ error: 'bad_chat', message: 'Chat id' });
    patch.newsChatId = v;
  }
  if (b.openaiModel !== undefined) {
    const v = String(b.openaiModel).trim();
    if (!/^[\w.\-]{2,60}$/.test(v)) return res.status(400).json({ error: 'bad_model', message: 'Model name' });
    patch.openaiModel = v;
  }
  for (const [k, key] of [['morning', 'newsMorning'], ['pre', 'newsPre'], ['after', 'newsAfter'], ['telegram', 'newsTelegram']]) if (typeof b[k] === 'boolean') patch[key] = b[k];
  store.update(patch);
  res.json(newsDesk.admin());
});
app.post('/api/admin/ai-keys', (req, res) => {
  const b = req.body ?? {};
  const patch = {};
  for (const [k, key] of [['claude', 'claudeKey'], ['openai', 'openaiKey']]) {
    if (b[k] === undefined) continue;
    const v = String(b[k]).trim();
    if (v && !KEY_RE.test(v)) return res.status(400).json({ error: 'bad_key', message: `${k} key format` });
    patch[key] = v; // '' removes it
  }
  store.update(patch);
  res.json(newsDesk.admin());
});
app.post('/api/admin/news/test', async (req, res) => {
  const to = store.settings().newsChatId;
  if (!to) return res.status(400).json({ error: 'no_chat', message: 'Set the group chat id first' });
  const r = await sendTelegram('✅ <b>GoldSniper NEWS</b>\nGroup នេះនឹងទទួលរបាយការណ៍ព្រឹក និង signal ព័ត៌មាន។', to);
  res.status(r.ok ? 200 : 400).json(r);
});
// A paid test of the "5 minutes before" call for the next release (owner, 2026-12-09): nothing is sent or saved.
app.post('/api/admin/news/pretest', async (req, res) => {
  try {
    const now = Date.now();
    const next = news.events().filter((e) => e.t > now).sort((a, b) => a.t - b.t);
    const t0 = next[0]?.t;
    if (!t0) return res.status(400).json({ error: 'no_event' });
    const group = next.filter((e) => e.t === t0).map((e) => ({ title: e.title, forecast: e.forecast, previous: e.previous }));
    const r = await newsDesk.gptPre(group);
    const p = { ...r, t: t0, titles: group.map((g) => g.title), forecast: group[0]?.forecast, previous: group[0]?.previous, price: newsDesk.price() };
    res.json({ ...p, telegram: preText(p), usage: newsDesk.lastUsage });
  } catch (err) {
    res.status(400).json({ error: 'ai_error', message: String(err.message).slice(0, 200) });
  }
});
app.post('/api/admin/news/morning', async (req, res) => {
  try {
    res.json({ morning: await newsDesk.runMorning() });
  } catch (err) {
    res.status(400).json({ error: 'ai_error', message: String(err.message).slice(0, 200) });
  }
});

app.listen(config.port, config.host, () => {
  if (primary) {
    console.log(`GoldSignal is already running on http://localhost:${primary.port}. This copy (port ${config.port}) only forwards there.`);
    return;
  }
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, port: config.port, startedAt: new Date().toISOString() }));
  console.log(`GoldSignal is running: http://localhost:${config.port}`);
  console.log(`  Claude AI ${claudeKey() ? `on (${config.aiModel})` : 'off (no API key)'} · Telegram ${creds() ? 'configured' : 'not configured'}`);
});

if (!primary) {
  const release = () => {
    try {
      if (JSON.parse(fs.readFileSync(LOCK, 'utf8')).pid === process.pid) fs.unlinkSync(LOCK);
    } catch { /* already gone */ }
  };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

  // Prices load in the background, so the Settings page works even when the
  // price source is unreachable or its key is wrong.
  flow.start();
  footprint.start();
  depth.start();
  btcDepth.start();
  btcM1.start();
  btcFlow.start();
  venueFeed.start();
  goldVenues.start();
  news.start();
  newsDesk.start();
  setups.start();
  bot.trade = { wanted: tradeConfigured(), client: null };
  bot.acctId = (tradeConfigured() ? tradeCreds().account : exnessCreds().account) || null; // until connected, orders wait (never fall back to the other account)
  connectTrade();
  bot.start();
  for (const t of Object.values(autos)) t.start();
  mbots.start();
  const wanted = store.settings().source;
  useSource(wanted === 'exness' && exnessConfigured() ? 'exness' : 'binance');
}
