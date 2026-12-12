import test from 'node:test';
import assert from 'node:assert/strict';
import { Market, STREAM_INTERVALS } from '../server/market.js';
import { SignalService } from '../server/signals.js';
import { GOLD, SYMBOLS, SymbolHub, symbolMeta } from '../server/symbols.js';
import { formatEvent } from '../server/telegram.js';
import { INTERVAL_MS } from '../shared/engine.js';

// A wavy series so the engine finds trades.
function fill(market, base, step) {
  const now = Date.now();
  for (const interval of STREAM_INTERVALS) {
    const ms = INTERVAL_MS[interval];
    const end = Math.floor(now / ms) * ms;
    const list = [];
    for (let i = 999; i >= 0; i--) {
      const t = end - i * ms;
      const k = 999 - i;
      const mid = base + Math.sin(k / 18) * step * 40 + Math.sin(k / 5) * step * 6;
      const o = mid - step;
      const c = mid + (k % 3 === 0 ? -step : step);
      list.push({ t, o, h: Math.max(o, c) + step * 2, l: Math.min(o, c) - step * 2, c, v: 100 });
    }
    market.replace(interval, list);
  }
  market.setConnected(true);
}

function hubWithData({ btc = true } = {}) {
  const gold = new Market();
  const goldSignals = new SignalService(gold);
  const hub = new SymbolHub({ gold, goldSignals });
  fill(gold, 3570, 1);
  if (btc) fill(hub.get('BTCUSD').market, 60500, 25);
  return hub;
}

test('each product knows its decimals and the dollars per 1.00 move of its smallest lot', () => {
  const v = Object.fromEntries(SYMBOLS.map((s) => [s.id, s.value]));
  assert.deepEqual(v, { XAUUSD: 1, BTCUSD: 0.01, NAS100: 0.05 }, 'ETH, silver and EUR/USD were removed; NAS100 uses Exness USTEC lots');
  assert.equal(symbolMeta('BTCUSD').digits, 2);
  assert.equal(symbolMeta('NAS100').source, 'hyperliquid');
  for (const gone of ['ETHUSD', 'XAGUSD', 'EURUSD']) assert.equal(symbolMeta(gone), null);
});

test('the hub finds products by name, gold included, and nothing else', (t) => {
  const hub = hubWithData();
  t.after(() => hub.stop());
  assert.equal(hub.get('btcusd').meta.id, 'BTCUSD');
  assert.equal(hub.get(GOLD).meta.id, GOLD);
  assert.equal(hub.get('nas100').meta.coin, 'xyz:XYZ100');
  assert.equal(hub.get('EURUSD'), null);
});

test('summary: price and change for loaded products, an error for the others', (t) => {
  const hub = hubWithData();
  t.after(() => hub.stop());
  const by = Object.fromEntries(hub.summary(['XAUUSD', 'BTCUSD', 'EURUSD']).map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(by), ['XAUUSD', 'BTCUSD', 'NAS100'], 'a Telegram setting for a removed product shows nothing');
  assert.equal(by.NAS100.error, null, 'NAS100 needs no Exness key');
  assert.equal(by.BTCUSD.ready, true);
  assert.ok(by.BTCUSD.price > 50000);
  assert.equal(by.BTCUSD.telegram, true);
  assert.equal(hub.summary(['XAUUSD'])[1].telegram, false);

  const empty = hubWithData({ btc: false });
  t.after(() => empty.stop());
  const btc = empty.summary()[1];
  assert.equal(btc.ready, false);
  assert.equal(btc.error.code, 'no_key');
  assert.equal(btc.price, null);
});

test('overview: trades carry their product, ids never clash, totals add up', (t) => {
  const hub = hubWithData();
  t.after(() => hub.stop());
  const o = hub.overview();
  assert.deepEqual(o.symbols, ['XAUUSD', 'BTCUSD']);
  const all = [...o.running, ...o.history];
  assert.ok(all.length > 0, 'the wavy series gives trades');
  assert.ok(all.every((x) => ['XAUUSD', 'BTCUSD'].includes(x.symbol)));
  assert.equal(new Set(all.map((x) => x.id)).size, all.length, 'ids are unique across products');
  assert.ok(all.filter((x) => x.symbol !== GOLD).every((x) => x.id.startsWith(`${x.symbol}-`)));
  assert.ok(all.filter((x) => x.symbol === GOLD).every((x) => !x.id.startsWith('XAUUSD-')), 'gold ids stay as they were (auto trade uses them)');
  const sum = ['XAUUSD', 'BTCUSD'].reduce((a, id) => a + o.statsBy[id].all.total, 0);
  assert.equal(o.statsBy.ALL.all.total, sum);
  assert.ok(Math.abs(o.statsBy.ALL.all.netR - ['XAUUSD', 'BTCUSD'].reduce((a, id) => a + o.statsBy[id].all.netR, 0)) < 1e-9);

  const one = hub.overview(['BTCUSD']);
  assert.ok([...one.running, ...one.history].every((x) => x.symbol === 'BTCUSD'));
  assert.equal(one.statsBy.ALL.all.total, one.statsBy.BTCUSD.all.total);
});

test('without the Exness key the other products stay empty and say why', async (t) => {
  const hub = hubWithData();
  t.after(() => hub.stop());
  hub.cmeStarted = true; // stay offline: no Yahoo check
  hub.get('NAS100').started = true; // and no Hyperliquid download
  await hub.use(null);
  assert.equal(hub.get('BTCUSD').market.ready(), true, 'candles already loaded are kept until a new key loads');
  assert.equal(hub.get('BTCUSD').market.error.code, 'no_key');
  assert.equal(hub.get('BTCUSD').market.connected, false);
});

test('Telegram shows each product with its own decimals', () => {
  const trade = { side: 'SELL', interval: '1h', confidence: 71, entry: 1.09912, sl: 1.10074, tp1: 1.09669, tp2: 1.09426 };
  const text = formatEvent({ type: 'new', trade }, 'EURUSD', 5);
  assert.match(text, /EURUSD · 1h/);
  assert.match(text, /1\.09912/);
  assert.match(text, /1\.10074/);
  assert.match(formatEvent({ type: 'sl', trade }, 'EURUSD', 5), /1\.10074/);
});
