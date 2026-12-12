import test from 'node:test';
import assert from 'node:assert/strict';
import { B5M, b5mNow, fiveMinutes, minutesToBreak, runB5m, trailB5m } from '../shared/breakout5m.js';

const MIN = 60000;

// A rising market with pauses: breakouts in an up-trend.
function minutes(count, start = Date.parse('2026-11-23T00:00:00Z')) {
  const out = [];
  let p = 3500;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 90) * 4;
    const o = p;
    p += 0.02 + Math.sin(i / 7) * 0.3 + wave * 0.01;
    out.push({ t: start + i * MIN, o, h: Math.max(o, p) + 0.2, l: Math.min(o, p) - 0.2, c: p });
  }
  return out;
}

test('5m candles: built from minutes, the unfinished one left out', () => {
  const c1 = minutes(23);
  const c5 = fiveMinutes(c1);
  assert.equal(c5.length, 4); // minutes 20–22 are not a whole candle yet
  assert.equal(c5[1].o, c1[5].o);
  assert.equal(c5[1].c, c1[9].c);
  assert.equal(c5[1].h, Math.max(...c1.slice(5, 10).map((x) => x.h)));
});

test('the daily break is 17:00 New York, summer and winter', () => {
  assert.equal(minutesToBreak(Date.parse('2026-11-25T21:58:00Z')), 2); // EST
  assert.equal(minutesToBreak(Date.parse('2026-07-15T20:57:00Z')), 3); // EDT
});

test('the trailing stop only moves forward, by at least 10 cents', () => {
  const n = { barHigh: 110, barLow: 105, atr: 2 };
  assert.equal(trailB5m(1, 100, n), 104);
  assert.equal(trailB5m(1, 104, n), null);
  assert.equal(trailB5m(1, 103.95, n), null);
  assert.equal(trailB5m(-1, 115, n), 111);
});

test('the rule reads closed candles only: cutting the data does not change earlier trades', () => {
  const c1 = minutes(12000);
  const full = runB5m(c1);
  const cut = runB5m(c1.slice(0, 9000));
  const before = full.filter((x) => x.exitTime <= c1[8999].t);
  assert.ok(full.length > 0);
  assert.deepEqual(cut.slice(0, before.length).map((x) => [x.time, x.exit]), before.map((x) => [x.time, x.exit]));
  const n = b5mNow(c1);
  assert.ok(n && Number.isFinite(n.atr) && n.high >= n.low);
  assert.equal(B5M.n, 12);
});
