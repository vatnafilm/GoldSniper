import test from 'node:test';
import assert from 'node:assert/strict';
import { DCA, basketAvg, dirOf, ladder, ratings, runDca, tpPrice } from '../shared/dca.js';

const MIN = 60000;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('the ladder: each order further and bigger, and the total stop where the loss reaches the limit', () => {
  const opt = { ...DCA, first: 0.11, extra: 0.17, extras: 4, step: 16.74, stepMul: 1.3, amtMul: 1.5, maxLoss: 1340 };
  const lad = ladder(3572.4, 1, opt);
  assert.deepEqual(lad.lots, [0.11, 0.17, 0.26, 0.38, 0.57]);
  assert.ok(near(lad.levels[1], 3572.4 - 16.74));
  assert.ok(near(lad.levels[2], 3572.4 - 16.74 - 16.74 * 1.3));
  // Three orders fill before the stop; the fourth would be past it.
  assert.equal(lad.usable, 3);
  const { avg, oz } = basketAvg(lad.levels.slice(0, 3).map((price, k) => ({ price, lots: lad.lots[k] })));
  assert.ok(near((avg - lad.stop) * oz, 1340)); // the loss at the stop is the limit
  assert.ok(lad.stop > lad.levels[3]);
  // A sell basket is the mirror image.
  const sell = ladder(3572.4, -1, opt);
  assert.ok(near(sell.levels[1], 3572.4 + 16.74));
  assert.ok(sell.stop > 3572.4);
});

test('a big enough limit lets every order fill, with the stop past the last one', () => {
  const lad = ladder(100, 1, { ...DCA, first: 0.01, extra: 0.01, extras: 2, step: 1, stepMul: 1, amtMul: 1, maxLoss: 1000 });
  assert.equal(lad.usable, 3);
  assert.ok(lad.stop < lad.levels[2]);
});

test('take profit is a percentage beyond the average; the summary needs Strong unless set to Buy', () => {
  assert.ok(near(tpPrice(3000, 1, { tpPct: 0.1 }), 3003));
  assert.ok(near(tpPrice(3000, -1, { tpPct: 0.1 }), 2997));
  assert.equal(dirOf(0.3, { ...DCA, strength: 'strong' }), 0);
  assert.equal(dirOf(0.3, { ...DCA, strength: 'buy' }), 1);
  assert.equal(dirOf(-0.6, DCA), -1);
  assert.equal(dirOf(-0.6, { ...DCA, side: 'long' }), 0);
  assert.equal(dirOf(0.6, { ...DCA, side: 'short' }), 0);
});

test('the 26-indicator summary reads a steady rise as a buy and a steady fall as a sell', () => {
  const rise = Array.from({ length: 400 }, (_, i) => ({ t: i * MIN, o: 100 + i * 0.1, h: 100.3 + i * 0.1, l: 99.8 + i * 0.1, c: 100.1 + i * 0.1, v: 1 }));
  const fall = rise.map((x, i) => ({ ...x, o: 200 - i * 0.1, h: 200.2 - i * 0.1, l: 199.7 - i * 0.1, c: 199.9 - i * 0.1 }));
  const up = ratings(rise);
  const dn = ratings(fall);
  assert.ok(up.ma[399] > 0.8); // the averages sit under the price
  assert.ok(up.sum[399] > 0.1);
  assert.ok(dn.sum[399] < -0.1);
  assert.equal(up.votes[399].ma.buy + up.votes[399].ma.sell + up.votes[399].ma.neutral, 15);
  assert.equal(up.votes[399].osc.buy + up.votes[399].osc.sell + up.votes[399].osc.neutral, 11);
  assert.ok(Number.isNaN(up.sum[100])); // not enough history yet
});

test('a basket that keeps going against itself is closed at the total stop, never left open', () => {
  // A long rise (the summary on 15m says buy), then a long fall.
  const c = [];
  for (let i = 0; i < 5000; i++) {
    const p = i < 4000 ? 100 + i * 0.02 : 180 - (i - 4000) * 0.5;
    c.push({ t: i * MIN, o: p, h: p + 0.1, l: p - 0.1, c: p, v: 1 });
  }
  const opt = { ...DCA, tf: 15, strength: 'buy', first: 0.01, extra: 0.01, extras: 2, step: 5, stepMul: 1, amtMul: 1, tpPct: 50, trail: 0, maxLoss: 20, cost: 0 };
  const b = runDca(c, opt);
  const stopped = b.filter((x) => x.reason === 'sl');
  assert.ok(stopped.length >= 1);
  for (const x of stopped) assert.ok(x.usd >= -20.5 && x.usd <= -19.5); // the limit, not more
});
