import test from 'node:test';
import assert from 'node:assert/strict';
import { OB1, breakEvenFor, conditions, obNow, runOb, setupOf, targetsFor, trend15Of, trend1hOf, trendOf } from '../shared/ob1m.js';

const MIN = 60000;
const bar = (i, o, h, l, c) => ({ t: i * MIN, o, h, l, c });
const near = (a, b) => Math.abs(a - b) < 1e-9;

test('bullish then bearish arms a sell under candle 2, with the stop over both candles', () => {
  const one = bar(0, 100, 101.2, 99.8, 101); // bullish
  const two = bar(1, 101, 101.1, 100.2, 100.4); // bearish: the order block
  const s = setupOf(one, two);
  assert.equal(s.dir, -1);
  assert.equal(s.level, 100.2);
  assert.ok(near(s.stop, 101.25)); // the higher high, plus the buffer
});

test('bearish then bullish arms a buy above candle 2; the same colour twice arms nothing', () => {
  const s = setupOf(bar(0, 101, 101.1, 99.9, 100), bar(1, 100, 100.9, 99.95, 100.8));
  assert.equal(s.dir, 1);
  assert.equal(s.level, 100.9);
  assert.ok(near(s.stop, 99.85));
  assert.equal(setupOf(bar(0, 100, 101, 99.9, 100.8), bar(1, 100.8, 101.5, 100.7, 101.4)), null);
  assert.equal(setupOf(bar(0, 100, 101, 99.9, 100.8), bar(1, 100.8, 101, 100.6, 100.8)), null); // a flat candle 2
});

test('the live trigger is good for one candle and carries the 3R target', () => {
  const c = [bar(0, 100, 100.5, 99.5, 100), bar(1, 100, 101.2, 99.8, 101), bar(2, 101, 101.1, 100.2, 100.4)];
  const { trigger, now } = obNow(c);
  assert.equal(trigger.dir, -1);
  assert.equal(trigger.level, 100.2);
  assert.equal(trigger.time, 2 * MIN);
  assert.equal(trigger.expires, 4 * MIN); // the end of candle 3
  assert.equal(trigger.rr, 3);
  assert.deepEqual({ one: now.one, two: now.two, level: now.level }, { one: 1, two: -1, level: 100.2 });
});

// Flat candles, then one order block, then a scripted candle 3 and what follows.
function scene(three, after) {
  const c = [];
  for (let i = 0; i < OB1.warmup; i++) c.push(bar(i, 100, 100, 100, 100)); // flat: arms nothing
  const k = OB1.warmup;
  c.push(bar(k, 100, 101.2, 99.8, 101)); // candle 1, bullish
  c.push(bar(k + 1, 101, 101.1, 100.2, 100.4)); // candle 2, bearish
  c.push(bar(k + 2, ...three));
  after.forEach((x, j) => c.push(bar(k + 3 + j, ...x)));
  c.push(bar(k + 3 + after.length, 100, 100, 100, 100));
  return c;
}

test('backtest: sold at the low of candle 2 when candle 3 breaks it, 3R target reached later', () => {
  // Entry 100.2, stop 101.25, risk 1.05, target 97.05.
  const [t, ...rest] = runOb(scene([100.4, 100.5, 99.6, 99.7], [[99.7, 99.8, 96.9, 97]]).concat());
  assert.equal(rest.length, 0);
  assert.equal(t.dir, -1);
  assert.equal(t.entry, 100.2);
  assert.ok(near(t.risk, 1.05));
  assert.ok(near(t.tp, 97.05));
  assert.ok(near(t.r, 3 - OB1.cost / 1.05));
});

test('backtest: no trade when candle 3 never breaks, and a loss when it breaks and comes back', () => {
  assert.equal(runOb(scene([100.4, 100.9, 100.25, 100.8], [[100.8, 100.9, 100.7, 100.8]])).filter((t) => t.signalTime === (OB1.warmup + 1) * MIN).length, 0);
  const lost = runOb(scene([100.4, 100.5, 100.1, 100.3], [[100.3, 101.4, 100.2, 101.3]])).find((t) => t.signalTime === (OB1.warmup + 1) * MIN);
  assert.ok(near(lost.exit, 101.25));
  assert.ok(near(lost.r, -1 - OB1.cost / 1.05));
});

test('backtest: a candle 3 that opens beyond the level is filled at its open', () => {
  const t = runOb(scene([100, 100.1, 99.6, 99.7], [[99.7, 99.8, 96, 96.1]])).find((x) => x.signalTime === (OB1.warmup + 1) * MIN);
  assert.equal(t.entry, 100);
  assert.ok(near(t.risk, 1.25));
  assert.ok(near(t.exit, 96.25)); // 3 x 1.25 under the entry
});

// A long climb (15m trend bullish), ending in the two candles given.
function climb(one, two) {
  const c = [];
  for (let i = 0; i < 1500; i++) c.push(bar(i, 100 + i * 0.01, 100 + i * 0.01 + 0.06, 100 + i * 0.01 - 0.02, 100 + i * 0.01 + 0.04));
  c.push(bar(1500, ...one), bar(1501, ...two));
  return c;
}

test('the 15m trend is read from closed 15m candles, and is unknown until there are enough of them', () => {
  const c = climb([115, 115.3, 114.9, 115.2], [115.2, 115.25, 114.8, 114.9]);
  const tr = trend15Of(c);
  assert.equal(tr[300], 0); // only 20 closed 15m candles so far
  assert.equal(tr[c.length - 1], 1);
});

test('with the 15m filter on, an order block against the trend arms nothing; with it off it does', () => {
  // Bullish then bearish: a SELL order block, while the 15m trend is bullish.
  const sell = climb([115, 115.3, 114.9, 115.2], [115.2, 115.25, 114.8, 114.9]);
  const on = obNow(sell, { ...OB1, trend15: true });
  assert.equal(on.trigger, null);
  assert.equal(on.now.blocked, 'trend15');
  assert.equal(on.now.m15, 1);
  assert.equal(obNow(sell, { ...OB1, trend15: false }).trigger.dir, -1);
  // Bearish then bullish: a BUY order block, with the trend.
  const buy = climb([115.2, 115.25, 114.8, 114.9], [114.9, 115.3, 114.85, 115.2]);
  const ok = obNow(buy, { ...OB1, trend15: true });
  assert.equal(ok.trigger.dir, 1);
  assert.equal(ok.now.blocked, null);
});

test('backtest with the 15m filter: only trades in the direction of the trend', () => {
  const c = [];
  let price = 100;
  for (let i = 0; i < 4000; i++) {
    const up = 0.012 + 0.5 * Math.sin(i / 3.1) + 0.3 * Math.sin(i / 1.7); // a climb with constant back-and-forth
    const o = price;
    price += up;
    c.push(bar(i, o, Math.max(o, price) + 0.1, Math.min(o, price) - 0.1, price));
  }
  const all = runOb(c, { ...OB1, trend15: false });
  const filtered = runOb(c, { ...OB1, trend15: true });
  assert.ok(all.some((t) => t.dir === -1) && all.some((t) => t.dir === 1));
  assert.ok(filtered.length > 10);
  assert.ok(filtered.every((t) => t.dir === trend15Of(c)[t.signalTime / MIN]));
});

// A climb of `n` minutes, then `tail` candles given as [o, h, l, c].
function climbThen(n, tail) {
  const c = [];
  for (let i = 0; i < n; i++) c.push(bar(i, 100 + i * 0.01, 100 + i * 0.01 + 0.06, 100 + i * 0.01 - 0.02, 100 + i * 0.01 + 0.04));
  tail.forEach((x, k) => c.push(bar(n + k, ...x)));
  return c;
}
const top = 100 + 4500 * 0.01; // where a 4500-minute climb ends: 145

test('the order block has a height, and small ones can be refused', () => {
  const s = setupOf(bar(0, 101, 101.1, 99.9, 100), bar(1, 100, 100.9, 99.95, 100.8));
  assert.ok(near(s.height, 1)); // entry level 100.9, far side 99.9
  const c = climbThen(4500, [[top + 0.2, top + 0.25, top - 0.8, top - 0.7], [top - 0.7, top + 0.3, top - 0.75, top + 0.2]]);
  const buy = obNow(c, { ...OB1, minSl: 0 });
  assert.ok(near(buy.now.height, 1.1));
  assert.equal(obNow(c, { ...OB1, minSl: 1 }).trigger.dir, 1);
  const refused = obNow(c, { ...OB1, minSl: 3 });
  assert.equal(refused.trigger, null);
  assert.equal(refused.now.blocked, 'small');
});

test('the 1H trend needs 60 closed hours, then has to agree', () => {
  const tail = [[top + 0.2, top + 0.25, top - 0.8, top - 0.7], [top - 0.7, top + 0.3, top - 0.75, top + 0.2]];
  const short = climbThen(1500, [[115.2, 115.25, 114.2, 114.3], [114.3, 115.3, 114.25, 115.2]]);
  assert.equal(trend1hOf(short)[short.length - 1], 0);
  assert.equal(obNow(short, { ...OB1, trend1h: true }).now.blocked, 'trend1h'); // not known is not agreement
  const long = climbThen(4500, tail);
  assert.equal(trend1hOf(long)[long.length - 1], 1);
  assert.equal(obNow(long, { ...OB1, trend15: true, trend1h: true }).trigger.dir, 1);
  // A sell order block in the same climb goes against both trends.
  const sell = climbThen(4500, [[top, top + 0.9, top - 0.1, top + 0.8], [top + 0.8, top + 0.85, top - 0.2, top - 0.1]]);
  assert.equal(obNow(sell, { ...OB1, trend1h: true }).now.blocked, 'trend1h');
});

test('Stochastic: a buy needs %K to have been under 20 and to be back above %D', () => {
  // Straight after a steady climb the Stochastic is high: no buy.
  const high = climbThen(4500, [[top + 0.2, top + 0.25, top - 0.8, top - 0.7], [top - 0.7, top + 0.3, top - 0.75, top + 0.2]]);
  const no = obNow(high, { ...OB1, stoch: true });
  assert.ok(no.now.k > 20);
  assert.equal(no.now.blocked, 'stoch');
  // After a sharp dip that pushed it under 20, the first green candle turns it up.
  const dip = [];
  let p = top;
  for (let k = 0; k < 8; k++, p -= 0.6) dip.push([p, p + 0.05, p - 0.65, p - 0.6]);
  dip.push([p, p + 1.3, p - 0.05, p + 1.2]); // candle 2: bullish, the order block
  const turned = climbThen(4500, dip);
  const yes = obNow(turned, { ...OB1, stoch: true });
  assert.ok(yes.now.k > yes.now.d);
  assert.equal(yes.now.blocked, null);
  assert.equal(yes.trigger.dir, 1);
  // The conditions object says the same about that candle.
  const cond = conditions(turned, { ...OB1, stoch: true });
  assert.equal(cond.blocked(turned.length - 1, { dir: 1, height: 1 }), null);
  assert.equal(cond.blocked(turned.length - 1, { dir: -1, height: 1 }), 'stoch');
});

test('break-even can wait for a profit measured in R instead of dollars', () => {
  // Bought at 100 with a 4-dollar stop.
  assert.equal(breakEvenFor(1, 100, 4, { ...OB1 }), null); // switched off
  assert.deepEqual(breakEvenFor(1, 100, 4, { ...OB1, beTrigger: 1, beLock: 0.5 }), { trigger: 1, stop: 100.5 });
  assert.deepEqual(breakEvenFor(1, 100, 4, { ...OB1, beTrigger: 1, beLock: 0.5, beTriggerR: 1 }), { trigger: 4, stop: 100.5 }); // R wins
  assert.deepEqual(breakEvenFor(-1, 100, 4, { ...OB1, beTriggerR: 1.5, beLock: 0.5 }), { trigger: 6, stop: 99.5 });
  // A locked profit that is not inside the triggering move falls back to the entry.
  assert.deepEqual(breakEvenFor(1, 100, 0.6, { ...OB1, beTriggerR: 0.5, beLock: 0.5 }), { trigger: 0.3, stop: 100 });
});

test('backtest: with break-even at 1R the stop stays put until the profit equals the risk', () => {
  // Sell at 100.2, stop 101.25 (risk 1.05), target 97.05. Price dips 0.9, then comes back up.
  const dipped = [[100.4, 100.5, 99.6, 99.7], [[99.7, 99.9, 99.3, 99.8], [99.8, 101.4, 99.7, 101.3]]];
  const early = runOb(scene(...dipped), { ...OB1, beTrigger: 0.5, beLock: 0.1 }).find((t) => t.signalTime === (OB1.warmup + 1) * MIN);
  assert.ok(near(early.exit, 100.1)); // locked ten cents
  const late = runOb(scene(...dipped), { ...OB1, beTriggerR: 1, beLock: 0.1 }).find((t) => t.signalTime === (OB1.warmup + 1) * MIN);
  assert.ok(near(late.exit, 101.25)); // never 1.05 in profit: the full stop
});

test('backtest with three positions: 1R and 2R taken, the third protected once 2R is reached', () => {
  // Sell at 100.2, stop 101.25: risk 1.05, targets 99.15, 98.10, 97.05.
  const c = scene([100.4, 100.5, 100.1, 100.15], [[100.15, 100.2, 99.1, 99.2], [99.2, 99.3, 98.05, 98.2], [98.2, 100.4, 98.1, 100.3]]);
  const t = runOb(c, { ...OB1, legs: 3, beTriggerR: 2, beLock: 0.5 }).filter((x) => x.signalTime === (OB1.warmup + 1) * MIN);
  assert.deepEqual(t.map((x) => x.leg), [1, 2, 3]);
  assert.ok(near(t[0].exit, 99.15) && near(t[1].exit, 98.1));
  assert.ok(near(t[2].exit, 99.7)); // entry 100.2 minus the locked 0.5
  // Without break-even the third position goes back to the full stop... it never gets there here, so it is still open: no third trade.
  const open = runOb(c, { ...OB1, legs: 3 }).filter((x) => x.signalTime === (OB1.warmup + 1) * MIN);
  assert.deepEqual(open.map((x) => x.leg), [1, 2]);
});

test('three positions with a target in dollars: whole numbers from the entry, whatever the stop is', () => {
  const sell = targetsFor(-1, 3536.76, 3.45, 3533.76, { ...OB1, legs: 3, tpUsd: 3 });
  assert.deepEqual(sell.map((t) => +t.tp.toFixed(3)), [3535.76, 3534.76, 3533.76]);
  const buy = targetsFor(1, 100, 4, 106, { ...OB1, legs: 3, tpUsd: 6 });
  assert.deepEqual(buy.map((t) => t.tp), [102, 104, 106]);
  // No dollar target: still 1R, 2R, 3R.
  assert.deepEqual(targetsFor(1, 100, 4, 112, { ...OB1, legs: 3 }).map((t) => t.tp), [104, 108, 112]);
});

test('a tall order block is skipped when a largest SL is set', () => {
  const one = { t: 0, o: 100, h: 106, l: 99.9, c: 105.8 }; // bullish, tall
  const two = { t: 60000, o: 105.8, h: 106, l: 104.5, c: 104.6 }; // bearish: sell under 104.5, stop above 106
  const s = setupOf(one, two);
  assert.equal(s.dir, -1);
  assert.ok(Math.abs(s.height - 1.5) < 1e-9);
  const c = [one, two];
  assert.equal(conditions(c, { ...OB1, maxSl: 1 }).blocked(1, s), 'big');
  assert.equal(conditions(c, { ...OB1, maxSl: 2 }).blocked(1, s), null);
  assert.equal(conditions(c, { ...OB1, maxSl: 0 }).blocked(1, s), null);
});

test('hours to stay out of: read on the Cambodia clock, at the candle the entry would come in', () => {
  // Candle 2 opens 18:58 Cambodia time (11:58 UTC), so candle 3 is 18:59: still allowed. One minute later it is not.
  const at = (hh, mm) => Date.UTC(2026, 10, 25, hh, mm);
  const pair = (t2) => [{ t: t2 - 60000, o: 100, h: 101, l: 99.9, c: 100.9 }, { t: t2, o: 100.9, h: 101, l: 100.2, c: 100.3 }];
  const out = { ...OB1, skipFrom: 19, skipTo: 24 };
  let c = pair(at(11, 58));
  assert.equal(conditions(c, out).blocked(1, setupOf(c[0], c[1])), null);
  c = pair(at(11, 59));
  assert.equal(conditions(c, out).blocked(1, setupOf(c[0], c[1])), 'hours');
  c = pair(at(16, 58)); // candle 3 at 23:59
  assert.equal(conditions(c, out).blocked(1, setupOf(c[0], c[1])), 'hours');
  c = pair(at(16, 59)); // candle 3 at 00:00
  assert.equal(conditions(c, out).blocked(1, setupOf(c[0], c[1])), null);
  // Across midnight: 22 to 2.
  const night = { ...OB1, skipFrom: 22, skipTo: 2 };
  c = pair(at(18, 30)); // 01:31
  assert.equal(conditions(c, night).blocked(1, setupOf(c[0], c[1])), 'hours');
  c = pair(at(20, 0)); // 03:01
  assert.equal(conditions(c, night).blocked(1, setupOf(c[0], c[1])), null);
  // Equal hours: off.
  c = pair(at(13, 0));
  assert.equal(conditions(c, { ...OB1, skipFrom: 0, skipTo: 0 }).blocked(1, setupOf(c[0], c[1])), null);
});

test('an order block at a new 20-candle high is skipped for a sell when that switch is on', () => {
  const flat = (i, top) => ({ t: i * 60000, o: 100, h: top, l: 99.5, c: 100 });
  const base = Array.from({ length: 25 }, (_, i) => flat(i, 101));
  const one = { t: 25 * 60000, o: 100, h: 101.5, l: 99.9, c: 101.2 }; // new high
  const two = { t: 26 * 60000, o: 101.2, h: 101.3, l: 100.4, c: 100.5 };
  let c = [...base, one, two];
  let s = setupOf(one, two);
  assert.equal(s.dir, -1);
  assert.equal(conditions(c, { ...OB1, noSweep: true }).blocked(c.length - 1, s), 'sweep');
  assert.equal(conditions(c, OB1).blocked(c.length - 1, s), null);
  // The same order block under an older, higher high: inside the range, allowed.
  c = [...base.slice(0, 20), flat(20, 102), ...base.slice(21), one, two];
  s = setupOf(one, two);
  assert.equal(conditions(c, { ...OB1, noSweep: true }).blocked(c.length - 1, s), null);
});

test('a third trend on a chosen timeframe blocks an order block against it, and is off by default', () => {
  // Rising prices for long enough that the 30m trend is trusted: bullish.
  const c = [];
  for (let i = 0; i < 30 * 70; i++) {
    const p = 100 + i * 0.01;
    c.push({ t: i * MIN, o: p, h: p + 0.05, l: p - 0.05, c: p + 0.01 });
  }
  const n = c.length;
  c[n - 2] = { ...c[n - 2], o: c[n - 2].c - 0.5, c: c[n - 2].c }; // candle 1 bullish
  c[n - 1] = { ...c[n - 1], o: c[n - 1].o + 0.4, c: c[n - 1].o - 0.4, l: c[n - 1].o - 0.5 }; // candle 2 bearish: a sell
  const s = setupOf(c[n - 2], c[n - 1]);
  assert.equal(s.dir, -1);
  assert.equal(trendOf(c, 30).at(-1), 1);
  assert.equal(conditions(c, { ...OB1, trendX: true, trendXTf: 30 }).blocked(n - 1, s), 'trendX');
  assert.equal(conditions(c, OB1).blocked(n - 1, s), null);
  assert.equal(conditions(c, OB1).tx, null); // not worked out unless switched on
});

test('support / resistance: a buy OB needs its low within $1 of an older 1m swing low', () => {
  const flat = (i) => ({ t: i * MIN, o: 100, h: 100.5, l: 99.5, c: 100 });
  const series = (swingAt, oneLow, twoLow) => {
    const c = Array.from({ length: 60 }, (_, i) => flat(i));
    c[swingAt] = { t: swingAt * MIN, o: 100, h: 100.5, l: 98, c: 99.8 }; // the swing low: support at 98
    c.push({ t: 60 * MIN, o: 100, h: 100.1, l: oneLow, c: 99.6 }); // candle 1, bearish
    c.push({ t: 61 * MIN, o: 99.6, h: 100.3, l: twoLow, c: 100.2 }); // candle 2, bullish: a buy OB
    return c;
  };
  const opt = { ...OB1, sr: true, srHours: 4 };
  let c = series(30, 98.4, 99);
  const s = setupOf(c[60], c[61]);
  assert.equal(s.dir, 1);
  const cond = conditions(c, opt);
  assert.equal(cond.blocked(61, s), null);
  assert.equal(cond.srLevel(61, 1).level, 98);
  assert.equal(obNow(c, opt).now.sr.level, 98);
  // An OB $1.30 above the support is in the middle of nowhere: skipped.
  c = series(30, 99.4, 99.3);
  assert.equal(conditions(c, opt).blocked(61, setupOf(c[60], c[61])), 'sr');
  assert.equal(conditions(c, OB1).blocked(61, setupOf(c[60], c[61])), null); // off by default
  // A swing low from the last 15 minutes is not an older support.
  c = series(55, 98.4, 99);
  assert.equal(conditions(c, opt).blocked(61, setupOf(c[60], c[61])), 'sr');
  // Too long ago for a 2-hour look back, fine for 4 hours.
  c = [...Array.from({ length: 200 }, (_, i) => flat(i - 200)), ...series(30, 98.4, 99)].map((x, i) => ({ ...x, t: i * MIN }));
  c[30] = { ...c[30], l: 98 };
  c[230] = { ...c[230], l: 99.5 };
  assert.equal(conditions(c, { ...opt, srHours: 2 }).blocked(261, setupOf(c[260], c[261])), 'sr');
  assert.equal(conditions(c, opt).blocked(261, setupOf(c[260], c[261])), null);
});
