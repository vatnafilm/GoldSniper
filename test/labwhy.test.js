import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, labWhy } from '../server/labwhy.js';

const MIN = 60000;
// A steady uptrend of one-minute candles over 6 days.
function cols(days = 6) {
  const c = { t: [], o: [], h: [], l: [], c: [] };
  const t0 = Date.UTC(2026, 10, 2);
  for (let i = 0; i < days * 1440; i++) {
    const p = 3000 + i * 0.01;
    c.t.push(t0 + i * MIN); c.o.push(p); c.h.push(p + 0.5); c.l.push(p - 0.5); c.c.push(p);
  }
  return c;
}

test('aggregate builds 5m candles from minutes', () => {
  const b = aggregate(cols(1), 5);
  assert.equal(b.length, 288);
  assert.equal(b[0].o, 3000);
  assert.ok(Math.abs(b[0].c - 3000.04) < 1e-9);
});

test('labWhy: strategy R and the against-trend reason', () => {
  const c = cols();
  const t0 = c.t[0];
  const at = (h) => t0 + 5 * 86400000 + h * 3600000;
  // Uptrend: SELLs are against the 4H trend and lose; BUYs win.
  const list = [
    ...[1, 2, 3].map((h) => ({ id: `s${h}`, strategy: 'signal', interval: '15m', dir: -1, side: 'SELL', time: at(h), entry: 4000, risk: 10, usd: -10 })),
    ...[4, 5, 6].map((h) => ({ id: `b${h}`, strategy: 'signal', interval: '15m', dir: 1, side: 'BUY', time: at(h), entry: 4000, risk: 10, usd: 15 })),
  ];
  const r = labWhy(list, c, 60, at(8));
  assert.equal(r.strategies[0].id, '15m');
  assert.equal(r.strategies[0].avgR, 0.25);
  const against = r.reasons.find((x) => x.id === 'against4h');
  assert.equal(against.sl, 100);
  assert.equal(against.tp, 0);
  assert.equal(against.strength, 'strong');
});
