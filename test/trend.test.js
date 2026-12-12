import test from 'node:test';
import assert from 'node:assert/strict';
import { T1, group, runTrend, stats } from '../shared/trend.js';

const MIN = 60000;
const TF = 15 * MIN;

// A market that climbs (or falls) in waves: `drift` dollars per candle plus a
// swing, so new 12-hour highs keep coming with pullbacks between them.
function market(n, drift) {
  const c = [];
  let prev = 2000;
  for (let i = 0; i < n; i++) {
    const close = 2000 + drift * i + 6 * Math.sin(i / 9) + 2 * Math.sin(i / 2.3);
    const o = prev;
    c.push({ t: i * TF, o, h: Math.max(o, close) + 0.8, l: Math.min(o, close) - 0.8, c: close });
    prev = close;
  }
  return c;
}

test('bigger candles are built from 15m candles', () => {
  const c = market(8, 1);
  const h1 = group(c, 60 * MIN);
  assert.equal(h1.length, 2);
  assert.equal(h1[0].o, c[0].o);
  assert.equal(h1[0].c, c[3].c);
  assert.equal(h1[0].h, Math.max(c[0].h, c[1].h, c[2].h, c[3].h));
});

test('in a rising market it only buys, in a falling one it only sells', () => {
  const up = runTrend(market(3000, 0.25));
  assert.ok(up.trades.length > 5);
  assert.ok(up.trades.every((t) => t.dir === 1));
  const down = runTrend(market(3000, -0.25));
  assert.ok(down.trades.length > 5);
  assert.ok(down.trades.every((t) => t.dir === -1));
});

test('nothing is traded until the 1H and 4H trend can be read', () => {
  const r = runTrend(market(3000, 0.25));
  // 60 closed 4H candles are needed first: 960 candles of 15 minutes.
  assert.ok(r.trades[0].signalTime >= 960 * TF);
});

test('the stop starts 2.5 ATR away and only ever moves in favour of the trade', () => {
  const r = runTrend(market(3000, 0.25));
  for (const t of r.trades) {
    assert.ok(t.stop0 < t.entry);
    assert.ok(t.stop >= t.stop0);
    assert.ok(Math.abs(t.risk - (t.entry - t.stop0)) < 1e-9);
    // A trade leaves at its stop, or lower when the candle opened under it.
    assert.ok(t.exit <= t.stop + 1e-9);
    assert.ok(Math.abs(t.r - ((t.exit - t.entry) / t.risk - T1.cost / t.risk)) < 1e-9);
  }
});

test('adding later candles never changes earlier trades (no looking ahead)', () => {
  const all = market(3000, 0.25);
  const full = runTrend(all);
  const cut = runTrend(all.slice(0, 2200));
  const before = full.trades.filter((t) => t.exitTime < 2200 * TF);
  assert.ok(before.length > 3);
  assert.deepEqual(cut.trades, before);
});

test('a signal on the last candle waits for the next open', () => {
  const all = market(3000, 0.25);
  const full = runTrend(all);
  const t = full.trades[full.trades.length - 1];
  const at = all.findIndex((x) => x.t === t.signalTime);
  const r = runTrend(all.slice(0, at + 1));
  assert.equal(r.open, null);
  assert.equal(r.pending.dir, t.dir);
  assert.equal(r.pending.signalTime, t.signalTime);
  assert.equal(r.pending.stop, t.stop0);
  // One candle later it is an open trade, entered at that candle's open.
  const next = runTrend(all.slice(0, at + 2));
  assert.equal(next.pending, null);
  assert.equal(next.open.entry, all[at + 1].o);
});

test('results add up', () => {
  const s = stats([{ r: 2 }, { r: -1 }, { r: -1 }, { r: 3 }]);
  assert.equal(s.n, 4);
  assert.equal(s.wins, 2);
  assert.equal(s.net, 3);
  assert.equal(s.dd, 2);
});
