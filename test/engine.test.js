import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, rsi, bollinger } from '../shared/indicators.js';
import { simulate, stats, RESULT_R, PARAMS } from '../shared/engine.js';

// Deterministic candles: a slow wave plus seeded noise.
function candles(n, stepMs, seed = 7) {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const out = [];
  let prev = 3600;
  for (let i = 0; i < n; i++) {
    const o = prev;
    const c = o + Math.sin(i / 25) * 1.2 + (rnd() - 0.5) * 4;
    out.push({ t: i * stepMs, o, h: Math.max(o, c) + rnd() * 2, l: Math.min(o, c) - rnd() * 2, c, v: 1000 + rnd() * 500 });
    prev = c;
  }
  return out;
}

test('ema of a constant series is that constant', () => {
  assert.deepEqual(ema([5, 5, 5, 5], 3), [5, 5, 5, 5]);
});

test('rsi is 100 for a series that only rises and stays within 0..100', () => {
  const up = Array.from({ length: 40 }, (_, i) => i);
  assert.equal(rsi(up)[39], 100);
  for (const v of rsi(candles(300, 60000).map((c) => c.c))) assert.ok(v >= 0 && v <= 100);
});

test('bollinger bands bracket the middle band', () => {
  const b = bollinger(candles(100, 60000).map((c) => c.c));
  for (let i = 0; i < 100; i++) assert.ok(b.lower[i] <= b.mid[i] && b.mid[i] <= b.upper[i]);
});

test('minRisk pushes small stops out and the targets follow', () => {
  const c15 = candles(900, 900000);
  const c1h = candles(300, 3600000, 11);
  const base = simulate({ interval: '15m', candles: c15, htfCandles: c1h }).trades;
  const min = Math.max(...base.map((t) => t.risk)) * 0.8; // wider than most ATR stops
  const { trades } = simulate({ interval: '15m', candles: c15, htfCandles: c1h, minRisk: min });
  assert.ok(trades.length > 0);
  for (const t of trades) {
    assert.ok(t.risk >= min - 1e-9);
    assert.ok(Math.abs(Math.abs(t.entry - t.sl) - t.risk) < 1e-9);
    assert.ok(Math.abs(Math.abs(t.tp1 - t.entry) - PARAMS.tp1R * t.risk) < 1e-9);
  }
  // Without minRisk nothing changes.
  assert.deepEqual(simulate({ interval: '15m', candles: c15, htfCandles: c1h, minRisk: 0 }).trades.map((t) => t.risk), base.map((t) => t.risk));
});

test('trades are well formed and never overlap', () => {
  const c15 = candles(900, 900000);
  const c1h = candles(300, 3600000, 11);
  const { trades } = simulate({ interval: '15m', candles: c15, htfCandles: c1h });
  assert.ok(trades.length > 0, 'expected some trades');
  let lastExit = -1;
  for (const t of trades) {
    assert.ok(t.k > lastExit, 'a trade opened before the previous one closed');
    assert.ok(Math.abs(Math.abs(t.entry - t.sl) - t.risk) < 1e-9);
    assert.ok(Math.abs(Math.abs(t.tp2 - t.entry) - PARAMS.tp2R * t.risk) < 1e-9);
    assert.equal(Math.sign(t.tp1 - t.entry), t.dir);
    assert.equal(Math.sign(t.sl - t.entry), -t.dir);
    if (t.done) {
      assert.ok(t.res in RESULT_R);
      lastExit = t.exitK;
    }
  }
  const st = stats(trades);
  assert.equal(st.wins + st.losses, st.total);
});

test('no entry is taken on a candle that is still forming', () => {
  const c15 = candles(900, 900000);
  const c1h = candles(300, 3600000, 11);
  const { trades } = simulate({ interval: '15m', candles: c15, htfCandles: c1h, closedCount: 899 });
  for (const t of trades) assert.ok(t.k < 899);
});

test('adding future candles does not change past entries', () => {
  const c15 = candles(900, 900000);
  const c1h = candles(300, 3600000, 11);
  const a = simulate({ interval: '15m', candles: c15.slice(0, 700), htfCandles: c1h });
  const b = simulate({ interval: '15m', candles: c15, htfCandles: c1h });
  const entries = (sim, upTo) => sim.trades.filter((t) => t.k < upTo).map((t) => `${t.id}:${t.side}`);
  assert.deepEqual(entries(a, 700), entries(b, 700));
});

test('a timeframe can have its own targets (gold 5m: TP1 1R, TP2 2R)', async () => {
  const { simulate, resultR, GOLD_TP } = await import('../shared/engine.js');
  const bars = [];
  let p = 3000;
  for (let i = 0; i < 400; i++) {
    const d = Math.sin(i / 9) * 4 + (i % 7) - 3;
    const o = p;
    p += d;
    bars.push({ t: i * 300000, o, h: Math.max(o, p) + 1, l: Math.min(o, p) - 1, c: p, v: 1 });
  }
  const htf = [];
  for (let i = 0; i < bars.length; i += 3) htf.push({ ...bars[i], t: bars[i].t, h: Math.max(...bars.slice(i, i + 3).map((b) => b.h)), l: Math.min(...bars.slice(i, i + 3).map((b) => b.l)), c: bars[Math.min(i + 2, bars.length - 1)].c });
  const sim = simulate({ interval: '5m', candles: bars, htfCandles: htf, tp: GOLD_TP['5m'] });
  for (const t of sim.trades) {
    assert.equal(+(Math.abs(t.tp1 - t.entry) / t.risk).toFixed(6), 1);
    assert.equal(+(Math.abs(t.tp2 - t.entry) / t.risk).toFixed(6), 2);
  }
  assert.equal(resultR({ res: 'tp2', tp1R: 1, tp2R: 2 }), 1.5);
  assert.equal(resultR({ res: 'be', tp1R: 1, tp2R: 2 }), 0.5);
  assert.equal(resultR({ res: 'tp2' }), 2.25); // old records: 1.5R / 3R
});
