import test from 'node:test';
import assert from 'node:assert/strict';
import { T1M, runT1m, swingLevels, t1mNow, targetsT1m } from '../shared/trend1m.js';

const MIN = 60000;

// A zigzag: `up` candles rising by `a`, then `down` candles falling by `b`, again and again.
function zigzag(n, { up = 5, down = 3, a = 1, b = 0.8, start = 1000, sign = 1 } = {}) {
  const c = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    const rising = i % (up + down) < up;
    const o = p;
    p += sign * (rising ? a : -b);
    c.push({ t: i * MIN, o, h: Math.max(o, p) + 0.05, l: Math.min(o, p) - 0.05, c: p, v: 1 });
  }
  return c;
}

test('targets: one to three positions, each further out, all from the same entry', () => {
  assert.deepEqual(targetsT1m(1, 100, { ...T1M, legs: 2 }), [{ k: 1, tp: 101 }, { k: 2, tp: 102 }]);
  assert.deepEqual(targetsT1m(-1, 100, { ...T1M, legs: 3, tp1: 1.5, tp2: 2, tp3: 4 }).map((x) => x.tp), [98.5, 98, 96]);
  assert.equal(targetsT1m(1, 100, { ...T1M, legs: 1 }).length, 1);
});

test('swings are known only `swing` candles after they happen', () => {
  const c = zigzag(60, { up: 5, down: 3 });
  const sw = swingLevels(c, 2);
  // The first top is candle 4 (after five rises); with swing 2 it is known at candle 6.
  assert.ok(Number.isNaN(sw.h1[5]));
  assert.ok(Math.abs(sw.h1[6] - c[4].h) < 1e-9);
});

test('a rising market gives only buys, a falling one only sells, and "buys only" skips the sells', () => {
  const opt = { ...T1M, swing: 2, cost: 0 };
  const up = runT1m(zigzag(1500), opt);
  const down = runT1m(zigzag(1500, { sign: -1, start: 3000 }), opt);
  assert.ok(up.length > 10 && up.every((e) => e.dir === 1));
  assert.ok(down.length > 10 && down.every((e) => e.dir === -1));
  assert.equal(runT1m(zigzag(1500, { sign: -1, start: 3000 }), { ...opt, side: 'long' }).length, 0);
});

test('the live reading signals on exactly the candle the backtest entered after', () => {
  const c = zigzag(1500);
  const opt = { ...T1M, swing: 2 };
  const entries = runT1m(c, opt);
  for (const e of entries.slice(0, 20)) {
    const i = c.findIndex((x) => x.t === e.time); // entry at the open of the candle after the signal
    const now = t1mNow(c.slice(0, i), opt);
    assert.equal(now.signal, e.dir);
    assert.ok(now.close > now.high);
  }
  // And nothing on the candles in between.
  const quiet = t1mNow(c.slice(0, c.findIndex((x) => x.t === entries[0].time) + 2), opt);
  assert.equal(quiet.signal, 0);
});

test('backtest dollars: each position pays its own target or the stop, less the spread', () => {
  const opt = { ...T1M, swing: 2, legs: 2, tp1: 1, tp2: 2, sl: 3, cost: 0.22 };
  for (const e of runT1m(zigzag(1500), opt)) {
    for (const l of e.legs) {
      const won = Math.abs(l.exit - l.tp) < 1e-9;
      const expected = won ? (l.k === 1 ? 1 : 2) - 0.22 : e.dir * (l.exit - e.entry) - 0.22;
      assert.ok(Math.abs(l.usd - expected) < 1e-9);
    }
  }
});

test('break-even: after the first target the second position closes at the entry + 0.1 instead of the stop', () => {
  // A rising zigzag, then a long straight fall.
  const c = zigzag(400);
  let p = c[c.length - 1].c;
  for (let k = 0; k < 30; k++) {
    const o = p;
    p -= 1;
    c.push({ t: c.length * MIN, o, h: o + 0.05, l: p - 0.05, c: p, v: 1 });
  }
  const opt = { ...T1M, swing: 2, legs: 2, tp1: 1, tp2: 50, sl: 3, beLock: 0.1, cost: 0 };
  const withBe = runT1m(c, { ...opt, be: true });
  const last = withBe[withBe.length - 1];
  assert.equal(last.legs[0].exit, last.legs[0].tp); // the first target was reached
  assert.ok(Math.abs(last.legs[1].exit - (last.entry + 0.1)) < 1e-9);
  const without = runT1m(c, { ...opt, be: false });
  const plain = without[without.length - 1];
  assert.ok(plain.legs[1].exit <= plain.entry - 3 + 1e-9); // the full stop
});
