import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SD, simulateSD } from '../shared/supplydemand.js';
import { SignalService } from '../server/signals.js';
import { formatEvent } from '../server/telegram.js';

const M = 900000;
const T0 = Date.parse('2026-11-01T00:00:00Z');

// Zig-zag candles around 100 (range 1, body 0.8: never a base; ATR ≈ 1), then a base of two small
// candles at 100, a big rally candle, a rise to confirm, and `after` more candles.
function series(after) {
  const c = [];
  let t = T0;
  const push = (o, h, l, cl) => c.push({ t: (t += M) - M, o, h, l, c: cl, v: 1 });
  for (let i = 0; i < SD.warmup + 20; i++) push(i % 2 ? 99.6 : 100.4, 100.5, 99.5, i % 2 ? 100.4 : 99.6);
  push(100, 100.2, 99.9, 100.1); // base
  push(100.1, 100.25, 99.95, 100.05); // base
  push(100.05, 102.6, 100, 102.5); // impulse: body 2.45 x ATR ≈ 1
  for (const [o, h, l, cl] of after) push(o, h, l, cl);
  return c;
}
const BASE = { top: 100.25, bot: 99.9 };

test('a demand zone is confirmed, filled at its edge and reaches TP2', () => {
  const c = series([
    [102.5, 103.4, 102.3, 103], // leaves by 1R: confirmed
    [103, 103.1, 101.5, 101.8],
    [101.8, 101.9, 100.2, 100.4], // touches 100.25: buy limit fills
    [100.4, 100.9, 100.3, 100.8], // TP1 = entry + 1R
    [100.8, 101.3, 100.7, 101.2],
    [101.2, 101.9, 101.1, 101.8], // TP2
  ]);
  const sim = simulateSD({ interval: '15m', candles: c });
  const z = sim.zones.find((x) => x.dir > 0 && x.top === BASE.top);
  assert.ok(z);
  assert.equal(z.base, 2);
  const tr = sim.trades.find((x) => x.id === z.id);
  assert.ok(tr);
  assert.equal(tr.entry, BASE.top);
  assert.ok(tr.sl < BASE.bot);
  assert.equal(tr.res, 'tp2');
});

test('a confirmed zone waits as a limit order, and the trend filter can hold it back', () => {
  const c = series([[102.5, 103.4, 102.3, 103], [103, 103.2, 102.6, 102.9]]);
  const sim = simulateSD({ interval: '15m', candles: c });
  const p = sim.pending.find((x) => x.top === BASE.top);
  assert.ok(p);
  assert.equal(p.ready, true);
  assert.equal(p.side, 'BUY');
  // The rally has lifted the price over EMA 200 and EMA 50 over EMA 200: the big trend is up, the buy may trade.
  const up = simulateSD({ interval: '15m', candles: c, trend: true });
  assert.equal(up.trendNow, 1);
  assert.equal(up.pending.find((x) => x.top === BASE.top).ready, true);
  // Pull the price under EMA 200: the trend version holds the same zone back.
  const down = simulateSD({ interval: '15m', candles: c.map((b, i) => (i === c.length - 1 ? { ...b, o: 99, h: 100.6, l: 99, c: 99.2 } : b)), trend: true });
  const held = down.pending.find((x) => x.top === BASE.top);
  if (held) assert.equal(held.ready, down.trendNow === 1);
});

test('a zone not touched in time expires', () => {
  const rows = [[102.5, 103.4, 102.3, 103]];
  for (let i = 0; i < SD.life; i++) rows.push([103, 103.3, 102.8, 103]);
  const sim = simulateSD({ interval: '15m', candles: series(rows) });
  assert.equal(sim.zones.find((x) => x.top === BASE.top).state, 'expired');
  assert.equal(sim.pending.length, 0);
});

// A market whose candles we feed by hand.
class FakeMarket extends EventEmitter {
  constructor(c) {
    super();
    this.c = c;
    this.connected = true;
  }
  get(tf) { return tf === '15m' ? this.c : []; }
  closedCount(tf) { return tf === '15m' ? this.c.length : 0; }
}

test('live: the limit order, then its fill, each raise one event, and Telegram words them', () => {
  const first = series([[102.5, 102.9, 102.3, 102.7]]); // not confirmed yet
  const m = new FakeMarket(first);
  const svc = new SignalService(m, { sd: { '15m': { trend: false } } });
  const seen = [];
  svc.on('event', (e) => seen.push(e));
  svc.check('15m'); // primes: nothing yet
  const now = Date.now();
  const shift = now - first[first.length - 1].t; // make the candles "now" so the fill counts as news
  const live = (rows) => series(rows).map((b) => ({ ...b, t: b.t + shift }));
  m.c = live([[102.5, 103.4, 102.3, 103], [103, 103.2, 102.6, 102.9]]);
  svc.check('15m');
  assert.deepEqual(seen.map((e) => e.type), ['pending']);
  assert.match(formatEvent(seen[0], 'BTCUSD', 2), /BUY LIMIT/);
  m.c = live([[102.5, 103.4, 102.3, 103], [103, 103.2, 102.6, 102.9], [100.5, 100.5, 100.2, 100.4]]);
  svc.check('15m');
  assert.deepEqual(seen.map((e) => e.type), ['pending', 'new']);
  assert.equal(seen[1].trade.strategy, 'sd');
  assert.match(formatEvent(seen[1], 'BTCUSD', 2), /FILLED/);
  const st = svc.state('15m');
  assert.equal(st.strategy, 'sd');
  assert.ok(st.active);
  assert.equal(svc.state('5m').off, true); // BTC's other timeframes give no signal
});

test('live: checking another timeframe does not make a limit order alert again', () => {
  const first = series([[102.5, 102.9, 102.3, 102.7]]);
  const m = new FakeMarket(first);
  const svc = new SignalService(m, { sd: { '15m': { trend: false }, '1h': { trend: false } } });
  const seen = [];
  svc.on('event', (e) => seen.push(e));
  svc.check('15m');
  svc.check('1h');
  const shift = Date.now() - first[first.length - 1].t;
  m.c = series([[102.5, 103.4, 102.3, 103], [103, 103.2, 102.6, 102.9]]).map((b) => ({ ...b, t: b.t + shift }));
  for (let i = 0; i < 3; i++) {
    svc.check('15m');
    svc.check('1h'); // no 1h candles: its zones are empty
  }
  assert.deepEqual(seen.map((e) => e.type), ['pending']);
});

test('confirm mode: no limit fill on the touch, entry at the close of a strong candle out of the zone', () => {
  const rows = [
    [102.5, 103.4, 102.3, 103], // confirmed
    [103, 103.1, 101.5, 101.8],
    [101.8, 101.9, 100.0, 100.1], // touches the zone: a limit would fill at 100.25 here
    [100.1, 100.3, 99.95, 100.2], // small candle in the zone: no entry
  ];
  const watch = simulateSD({ interval: '15m', candles: series(rows), confirm: 'strong' });
  assert.equal(watch.trades.length, 0);
  const w = watch.pending.find((x) => x.top === BASE.top);
  assert.ok(w && w.watching);
  const c = series([...rows, [100.2, 101.2, 100.1, 101.1], [101.1, 104, 101, 103.9]]); // strong green close 101.1, then TP2
  const sim = simulateSD({ interval: '15m', candles: c, confirm: 'strong' });
  const tr = sim.trades.find((x) => x.zone.top === BASE.top);
  assert.ok(tr);
  assert.equal(tr.entry, 101.1);
  assert.ok(tr.sl < BASE.bot);
  assert.equal(tr.res, 'tp2');
  // A close through the far side first cancels the zone.
  const broken = simulateSD({ interval: '15m', candles: series([...rows.slice(0, 3), [100.1, 100.2, 99, 99.2], [99.2, 101.5, 99.1, 101.4]]), confirm: 'strong' });
  assert.equal(broken.zones.find((x) => x.top === BASE.top).state, 'broken');
  assert.equal(broken.trades.filter((x) => x.zone.top === BASE.top).length, 0);
});

test('live: a limit that fills and reaches TP2 inside one candle also sends its result', () => {
  const first = series([[102.5, 102.9, 102.3, 102.7]]);
  const m = new FakeMarket(first);
  const svc = new SignalService(m, { sd: { '15m': { trend: false } } });
  const seen = [];
  svc.on('event', (e) => seen.push(e));
  svc.check('15m');
  const shift = Date.now() - first[first.length - 1].t;
  const live = (rows) => series(rows).map((b) => ({ ...b, t: b.t + shift }));
  m.c = live([[102.5, 103.4, 102.3, 103], [103, 103.2, 102.6, 102.9]]);
  svc.check('15m');
  m.c = live([[102.5, 103.4, 102.3, 103], [103, 103.2, 102.6, 102.9], [102.9, 103, 100.2, 100.3], [100.3, 101.5, 100.25, 101.4]]);
  svc.check('15m');
  const types = seen.map((e) => e.type);
  assert.deepEqual(types.slice(0, 2), ['pending', 'new']);
  assert.ok(['tp1', 'tp2', 'be'].includes(types[2]), types.join(','));
});

test('the candle a limit fills on: a target its high/low reached before the fill does not count', () => {
  // Supply-like case mirrored for demand: the candle first rallies to 101.9, then drops to fill
  // the buy at 100.25 and closes at 100.4. The 101.9 came before the fill: no TP yet.
  const c = series([
    [102.5, 103.4, 102.3, 103],
    [103, 103.1, 101.5, 101.8],
    [101.8, 101.9, 100.2, 100.4],
  ]);
  const tr = simulateSD({ interval: '15m', candles: c }).trades.find((x) => x.zone.top === BASE.top);
  assert.ok(tr);
  assert.equal(tr.tp1Hit, false);
  assert.equal(tr.done, false);
});
