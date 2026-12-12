import test from 'node:test';
import assert from 'node:assert/strict';
import { SignalService } from '../server/signals.js';
import { simulate } from '../shared/engine.js';

function candles(n, stepMs, seed) {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const out = [];
  let prev = 3600;
  for (let i = 0; i < n; i++) {
    const o = prev;
    const c = o + Math.sin(i / 25) * 1.2 + (rnd() - 0.5) * 4;
    out.push({ t: i * stepMs, o, h: Math.max(o, c) + rnd() * 2, l: Math.min(o, c) - rnd() * 2, c, v: 1000 });
    prev = c;
  }
  return out;
}

// Replays history one closed candle at a time, the way the live stream delivers it.
test('each new trade raises exactly one "new" event, and old trades raise none', (t) => {
  const step = 900000;
  const all15 = candles(900, step, 7);
  const all1h = candles(300, 3600000, 11);
  let n = 600;
  const market = {
    connected: true,
    get: (i) => (i === '15m' ? all15.slice(0, n) : i === '1h' ? all1h : []),
    closedCount: (i) => (i === '15m' ? n : 300),
  };
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  Date.now = () => n * step; // "now" is the close of the newest candle

  const service = new SignalService(market);
  const events = [];
  service.on('event', (e) => events.push(e));

  service.check('15m'); // startup: existing trades are recorded silently
  assert.equal(events.length, 0);

  for (n = 601; n <= 900; n++) service.check('15m');

  const expected = simulate({ interval: '15m', candles: all15, htfCandles: all1h }).trades.filter((tr) => tr.k >= 600);
  const opened = events.filter((e) => e.type === 'new').map((e) => e.trade.id);
  assert.ok(expected.length > 0, 'the fixture should open trades in the replayed part');
  assert.deepEqual(opened, expected.map((tr) => tr.id));

  const closedIds = events.filter((e) => ['tp2', 'be', 'sl'].includes(e.type)).map((e) => e.trade.id);
  assert.equal(new Set(closedIds).size, closedIds.length, 'a trade closed more than once');
  for (const tr of expected.filter((x) => x.done)) assert.ok(closedIds.includes(tr.id), `no close event for ${tr.id}`);
});
