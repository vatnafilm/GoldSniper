import test from 'node:test';
import assert from 'node:assert/strict';
import { FLOW, RULES, aggregate, flowFor, makeConfirm, sessionLevels, sessionOf } from '../shared/orderflow.js';
import { simulate } from '../shared/engine.js';

const MIN = 60000;
const DAY = 86400000;
const START = 22 * 3600000; // a session boundary (22:00 UTC)

// Minutes as columns. Each row: [minute offset, low, high, volume, buy volume].
function minutes(rows, t0 = START) {
  const m = { t: [], o: [], h: [], l: [], c: [], v: [], b: [] };
  for (const [i, l, h, v, b] of rows) {
    m.t.push(t0 + i * MIN); m.o.push(l); m.h.push(h); m.l.push(l); m.c.push(h); m.v.push(v); m.b.push(b);
  }
  return m;
}

test('POC is the price with the most volume, and it develops as volume arrives', () => {
  const m = minutes([
    [0, 100.0, 100.4, 10, 5], // bin 100.0
    [1, 101.0, 101.4, 30, 20], // bin 101.0 becomes the POC
    [2, 100.0, 100.4, 40, 10], // bin 100.0 now has 50: POC moves back
  ]);
  const lv = sessionLevels(m);
  assert.deepEqual([...lv.devPoc], [100.25, 101.25, 100.25]);
  assert.equal(lv.current.poc, 100.25);
  assert.ok(Number.isNaN(lv.prevPoc[2]), 'there is no earlier session yet');
});

test('value area holds at least 70% of the volume around the POC', () => {
  const m = minutes([
    [0, 99.0, 99.4, 5, 0], [1, 99.5, 99.9, 10, 0], [2, 100.0, 100.4, 50, 0],
    [3, 100.5, 100.9, 25, 0], [4, 101.0, 101.4, 10, 0],
  ]);
  const { current } = sessionLevels(m);
  assert.equal(current.poc, 100.25);
  // 50 (POC) + 25 (above) = 75 of 100, which reaches 70%.
  assert.equal(current.val, 100.0);
  assert.equal(current.vah, 101.0);
});

test('the previous session levels appear only after that session has ended', () => {
  const m = minutes([[0, 100.0, 100.4, 10, 5], [1, 100.0, 100.4, 10, 5]]);
  const next = minutes([[0, 200.0, 200.4, 10, 5]], START + DAY);
  for (const k of Object.keys(m)) m[k].push(...next[k]);
  assert.notEqual(sessionOf(m.t[1]), sessionOf(m.t[2]));
  const lv = sessionLevels(m);
  assert.ok(Number.isNaN(lv.prevPoc[1]));
  assert.equal(lv.prevPoc[2], 100.25);
  assert.equal(lv.devPoc[2], 200.25);
  assert.equal(lv.sessions.length, 1);
});

test('delta is buy minus sell volume, and CVD is its running sum', () => {
  const m = minutes([[0, 100, 101, 10, 8], [1, 100, 101, 10, 2], [5, 100, 101, 10, 10]]);
  const candles = aggregate(m, 5 * MIN);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].v, 20);
  const f = flowFor(candles, 5 * MIN, m, sessionLevels(m));
  assert.deepEqual([...f.delta], [0, 10]); // (8-2)+(2-8) = 0, then 10-0
  assert.deepEqual([...f.cvd], [0, 10]);
  assert.deepEqual([...f.covered], [1, 1]);
});

test('levels shift by the price gap when the candles come from another venue', () => {
  const m = minutes([[0, 100.0, 100.4, 10, 5], [1, 100.0, 100.4, 10, 5]]);
  const elsewhere = [{ t: START, o: 97, h: 98, l: 97, c: 97.4, v: 0 }]; // 3.00 below the minute close of 100.4
  const f = flowFor(elsewhere, 5 * MIN, m, sessionLevels(m), { shift: true });
  assert.ok(Math.abs(f.gap - -3) < 1e-9);
  assert.ok(Math.abs(f.devPoc[0] - 97.25) < 1e-9);
});

test('candles with no volume data are not confirmed', () => {
  const m = minutes([[0, 100, 101, 10, 8]]);
  const candles = [{ t: START + DAY * 3, o: 1, h: 1, l: 1, c: 1, v: 0 }];
  const f = flowFor(candles, 5 * MIN, m, sessionLevels(m));
  assert.equal(f.covered[0], 0);
  assert.equal(makeConfirm(['delta'], f, candles)(0, 1, { entry: 1, tp1: 2 }), false);
  assert.equal(makeConfirm([], f, candles), null);
});

test('each rule reads the right side of the market', () => {
  const c = [{ c: 105 }];
  const f = { delta: [5], devPoc: [100], prevPoc: [110], prevVah: [104], prevVal: [96] };
  assert.equal(RULES.delta(f, c, 0, 1), true);
  assert.equal(RULES.delta(f, c, 0, -1), false);
  assert.equal(RULES.poc(f, c, 0, 1), true); // above today's POC
  assert.equal(RULES.ppoc(f, c, 0, 1), false); // below yesterday's POC
  assert.equal(RULES.va(f, c, 0, 1), true); // above yesterday's value area
  assert.equal(RULES.va(f, c, 0, -1), false);
  // Buying at 105 with a target at 112: yesterday's POC (110) is in the way.
  assert.equal(RULES.room(f, c, 0, 1, { entry: 105, tp1: 112 }), false);
  assert.equal(RULES.room(f, c, 0, 1, { entry: 105, tp1: 108 }), true);
});

test('a confirmation rule can only remove or delay entries, never add them', () => {
  const series = (n, stepMs, seed) => {
    let s = seed;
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
  };
  const candles = series(900, 900000, 7);
  const htfCandles = series(300, 3600000, 11);
  const base = simulate({ interval: '15m', candles, htfCandles }).trades.length;
  const never = simulate({ interval: '15m', candles, htfCandles, confirm: () => false, confirmWindow: 2 }).trades.length;
  const always = simulate({ interval: '15m', candles, htfCandles, confirm: () => true, confirmWindow: 2 }).trades.length;
  assert.ok(base > 0);
  assert.equal(never, 0);
  assert.equal(always, base);
  assert.equal(FLOW.valueArea, 0.7);
});
