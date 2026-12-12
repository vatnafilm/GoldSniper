import test from 'node:test';
import assert from 'node:assert/strict';
import { structure } from '../shared/smc.js';
import { S2, S2_V1, allAgree, emaTrend, findFvg, findOb, liquidityLevels, simulate2 } from '../shared/sweep.js';

const MIN = 60000;
const bar = (i, o, h, l, c) => ({ t: i * MIN, o, h, l, c, v: 1 });

test('a swing high becomes a liquidity level only once two later candles have closed', () => {
  const c = [bar(0, 5, 6, 4, 5), bar(1, 5, 7, 5, 6), bar(2, 6, 9, 6, 8), bar(3, 8, 8.5, 7, 7.5), bar(4, 7.5, 8, 6.5, 7), bar(5, 7, 7.2, 6.8, 7)];
  const levels = liquidityLevels(c, MIN, structure(c));
  const high = levels.find((l) => l.dir === -1);
  assert.equal(high.price, 9);
  assert.equal(high.pivotTime, 2 * MIN);
  assert.equal(high.knownAt, 5 * MIN); // the close of candle 4
});

test('a fair value gap is the space candle 2 left between candles 1 and 3', () => {
  const c = [bar(0, 104.5, 104.6, 103, 103.1), bar(1, 103.1, 103.2, 100.5, 100.6), bar(2, 100.6, 100.9, 99.2, 99.5)];
  assert.deepEqual(findFvg(c, 0, 2, -1), { index: 2, near: 100.9, far: 103 });
  assert.equal(findFvg(c, 0, 2, 1), null);
  const up = [bar(0, 10, 11, 9.5, 10.8), bar(1, 10.8, 14, 10.7, 13.8), bar(2, 13.8, 15, 12, 14.5)];
  assert.deepEqual(findFvg(up, 0, 2, 1), { index: 2, near: 12, far: 11 });
});

// A swing high at 105. Price runs up through it, drops back under the open of
// that run (CISD) leaving a gap, then comes back to the gap.
function scene({ sweepHigh = 105.5, retestHigh = 101, after = 'fall' } = {}) {
  const c = [];
  for (let i = 0; i < 5; i++) c.push(bar(i, 100, 100.2, 99.8, 100));
  c.push(bar(5, 100, 102.2, 99.9, 102)); // the up-run starts: open 100
  c.push(bar(6, 102, sweepHigh, 101.9, 104.5)); // trades through 105
  c.push(bar(7, 104.5, 104.6, 103, 103.1));
  c.push(bar(8, 103.1, 103.2, 100.5, 100.6));
  c.push(bar(9, 100.6, 100.9, 99.2, 99.5)); // closes under 100: CISD. Gap 100.9 to 103
  c.push(bar(10, 99.5, retestHigh, 99.4, 100.8)); // back up into the gap
  for (let k = 0; k < 12; k++) {
    const p = after === 'fall' ? 100.8 - k * 3 : 100.8 + k * 3;
    c.push(after === 'fall' ? bar(11 + k, p, p + 0.1, p - 3.1, p - 3) : bar(11 + k, p, p + 3.1, p - 0.1, p + 3));
  }
  return c;
}
const LEVEL = [{ dir: -1, price: 105, pivotTime: 0, knownAt: MIN, tf: '15m' }];
const run = (c, opt = {}) => simulate2(c, LEVEL, structure(c), { ...S2_V1, ...opt });

test('sweep, CISD, retest of the gap: sell at the gap with a $10 stop and $20 target', () => {
  const [t, ...rest] = run(scene());
  assert.equal(rest.length, 0);
  assert.equal(t.dir, -1);
  assert.equal(t.kind, 'fvg');
  assert.equal(t.entry, 100.9);
  assert.equal(t.index, 10);
  assert.ok(Math.abs(t.sl - 110.9) < 1e-9 && Math.abs(t.tp - 80.9) < 1e-9);
  assert.equal(t.res, 'tp');
  assert.equal(t.r, 2);
});

test('the stop is hit when price turns back up after the entry', () => {
  const [t] = run(scene({ after: 'rise' }));
  assert.equal(t.res, 'sl');
  assert.equal(t.r, -1);
});

test('no trade without a sweep, and none when price makes a new high before the retest', () => {
  assert.equal(run(scene({ sweepHigh: 104.9 })).length, 0);
  assert.equal(run(scene({ retestHigh: 106 })).length, 0);
});

test('the limit order expires if price never comes back', () => {
  const c = scene({ retestHigh: 100.5 }); // stops short of the gap at 100.9
  for (let i = 11; i < c.length; i++) c[i] = bar(i, 99.5, 99.8, 99.2, 99.5); // then drifts sideways
  assert.equal(run(c, { retestWindow: 5 * MIN }).length, 0);
});

test('the drawn version puts the stop over the sweep high and the target at the range low', () => {
  const c = scene();
  c[2] = bar(2, 100, 100.2, 90, 100); // the range between the swing high and the sweep reached down to 90
  const [t] = run(c, { stop: 'sweep', target: 'range' });
  assert.ok(Math.abs(t.sl - 107) < 1e-9); // 105.5 + 1.5
  assert.equal(t.tp, 90);
  assert.ok(Math.abs(t.rr - 10.9 / 6.1) < 1e-9);
  // If price is already past the target when the setup confirms, there is nothing to trade.
  assert.equal(run(scene(), { stop: 'sweep', target: 'range' }).length, 0);
});

test('entering at the confirmation needs no retest', () => {
  const [t] = run(scene({ retestHigh: 100.5 }), { entry: 'market' });
  assert.equal(t.entry, 99.5);
  assert.equal(t.kind, 'market');
});

// The current rule. A 1m swing low at 98, a sweep of the 105 high, a close
// under 98 (MSS) that leaves a gap from 99.5 to 102, then the retest candle.
// The order block is the up candle that made the high: 103.2 to 105.6.
function scene2(retest = [98.8, 100.8, 98.7, 100.5]) {
  const c = [
    bar(0, 100, 100.5, 99.5, 100),
    bar(1, 100, 100.4, 99, 99.6),
    bar(2, 99.6, 99.8, 98, 99), // swing low 98
    bar(3, 99, 100.5, 98.8, 100.3),
    bar(4, 100.3, 101.5, 100.1, 101.3),
    bar(5, 101.3, 103.5, 101.2, 103.3),
    bar(6, 103.3, 105.6, 103.2, 104.8), // trades through 105
    bar(7, 104.8, 104.9, 102, 102.2),
    bar(8, 102.2, 102.3, 99, 99.2),
    bar(9, 99.2, 99.5, 97, 97.5), // closes under 98: MSS
    bar(10, 97.5, 99, 97.3, 98.8), // not back in the gap yet
    bar(11, ...retest),
  ];
  let p = retest[3];
  for (let k = 12; k < 24; k++, p -= 3) c.push(bar(k, p, p + 0.1, p - 3.1, p - 3));
  return c;
}
const run2 = (c, opt = {}) => simulate2(c, LEVEL, structure(c), { ...S2, ...opt });

test('the order block is the last candle of the opposite colour before the move', () => {
  const c = scene2();
  assert.deepEqual(findOb(c, 6, -1), { index: 6, near: 103.2, far: 105.6 });
  assert.deepEqual(findOb(c, 9, 1), { index: 9, near: 99.5, far: 97 });
});

test('sweep, MSS, then a 1m candle closing inside the gap: sell at that close', () => {
  const [t, ...rest] = run2(scene2());
  assert.equal(rest.length, 0);
  assert.equal(t.dir, -1);
  assert.equal(t.trigger, 'mss');
  assert.equal(t.mssLevel, 98);
  assert.equal(t.confirmTime, 9 * MIN);
  assert.equal(t.kind, 'fvg');
  assert.deepEqual(t.zone, { near: 99.5, far: 102, time: 7 * MIN });
  assert.equal(t.index, 11);
  assert.equal(t.entry, 100.5);
  assert.ok(Math.abs(t.sl - 110.5) < 1e-9 && Math.abs(t.tp - 80.5) < 1e-9);
  assert.equal(t.res, 'tp');
});

test('a wick into the gap is not enough: the candle has to close inside', () => {
  assert.equal(run2(scene2([98.8, 100.8, 98.7, 99.2])).length, 0);
});

test('a candle closing inside the order block is an entry too', () => {
  const [t] = run2(scene2([98.8, 104, 98.7, 103.8]));
  assert.equal(t.kind, 'ob');
  assert.equal(t.entry, 103.8);
  assert.deepEqual(t.zone, { near: 103.2, far: 105.6, time: 6 * MIN });
});

test('no entry once price has made a new high, and none against the big trend', () => {
  assert.equal(run2(scene2([98.8, 106, 98.7, 103.8])).length, 0);
  assert.equal(run2(scene2(), { trend: () => 1 }).length, 0);
  assert.equal(run2(scene2(), { trend: () => 0 }).length, 0);
  assert.equal(run2(scene2(), { trend: () => -1 }).length, 1);
});

test('the MSS level is the swing low the sweep started from, not a small one formed after it', () => {
  const c = [
    bar(0, 100, 100.5, 99.5, 100),
    bar(1, 100, 100.4, 99, 99.6),
    bar(2, 99.6, 99.8, 98, 99), // swing low 98: the leg up to the sweep starts here
    bar(3, 99, 100.5, 98.8, 100.3),
    bar(4, 100.3, 101.5, 100.1, 101.3),
    bar(5, 101.3, 103.5, 101.2, 103.3),
    bar(6, 103.3, 105.6, 103.2, 104.8), // trades through 105
    bar(7, 104.8, 105, 103.6, 103.8),
    bar(8, 103.8, 104, 102.5, 103), // a small swing low after the sweep
    bar(9, 103, 104.2, 102.9, 104),
    bar(10, 104, 104.4, 103, 103.2),
    bar(11, 103.2, 103.3, 101.8, 102), // closes under 102.5 only
    bar(12, 102, 102.1, 99, 99.2),
    bar(13, 99.2, 99.5, 97, 97.5), // closes under 98
    bar(14, 97.5, 97.6, 96, 96.2),
    bar(15, 96.2, 96.3, 95, 95.2),
  ];
  const [t] = run2(c, { entry: 'market' });
  assert.equal(t.confirmTime, 13 * MIN);
  assert.equal(t.mssLevel, 98);
  assert.equal(t.mssTime, 2 * MIN);
  const [old] = run2(c, { entry: 'market', mssFrom: 'latest' });
  assert.equal(old.confirmTime, 11 * MIN);
  assert.equal(old.mssLevel, 102.5);
});

test('two trend readings give a direction only when they agree', () => {
  const up = () => 1;
  const down = () => -1;
  assert.equal(allAgree(up, up)(0), 1);
  assert.equal(allAgree(down, down)(0), -1);
  assert.equal(allAgree(up, down)(0), 0);
  assert.equal(allAgree(up, () => 0)(0), 0);
});

test('the big trend reads only candles that have closed', () => {
  const HOUR = 60 * MIN;
  const c = [];
  for (let i = 0; i < 80; i++) c.push({ t: i * HOUR, o: 100 + i, h: 101 + i, l: 99 + i, c: 100.5 + i, v: 1 });
  c.push({ t: 80 * HOUR, o: 180, h: 180, l: 10, c: 20, v: 1 }); // a crash, still forming
  const trend = emaTrend(c, HOUR, 50);
  assert.equal(trend(30 * HOUR), 0); // too little history
  assert.equal(trend(80 * HOUR + 30 * MIN), 1); // the crash candle has not closed
  assert.equal(trend(81 * HOUR), -1);
});
